// Worker facet for monk3yd.hq: agent tools to inspect and configure HQ, manage pinned things,
// and expand @HQ mentions.

import {
	agentTool,
	arr,
	bool,
	type Ctx,
	defineFacet,
	type JsonValue,
	num,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	type Reference,
	str,
	until,
	unknown,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { type Budget, thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import { type HqConfig, HqHubId, HqHubKind } from "./contract.ts";
import { normalizeHqConfig } from "./model.ts";

const HQ_FROM = `\`hq\` from ${agentTool(Workspace.name, "things")}({ kind: "monk3yd__hq__hub" })`;
const ENCODER = new TextEncoder();

const ModuleIdParam = oneOf("tasks", "routines", "feed", "calendar", "plugins");
const FeedModeParam = oneOf("signal", "saved", "all");

function asJson(value: unknown): JsonValue {
	return value as JsonValue;
}

export default defineFacet((_host, self) => {
	thingTools(self, HqHubKind, {
		description:
			"HQ command center: inspect and configure dashboard modules, default target task list, and pinned things.",
		instructions: [
			`Find the singleton HQ hub id with ${agentTool(Workspace.name, "things")}({ kind: "monk3yd__hq__hub" }).`,
			"Use `read` to view enabled modules, ordering, default task list, and pinned things.",
			"Use `configure` to toggle or reorder modules, set `defaultTaskListId`, or update display preferences.",
			"Use `pin` and `unpin` to manage quick-launch pinned things in HQ.",
		].join("\n"),
		tools: () => [readTool(), configureTool(), pinTool(), unpinTool()],
	});
	thingMention(self, HqHubKind, { expand: expandHq });
});

async function expandHq(
	hq: Reference<typeof HqHubKind.contract>,
	budget: Budget,
	ctx: Ctx<PiRoamPrincipal>,
) {
	const readable = withTicks(hq, "read");
	if (readable === undefined) return { kind: "unavailable" } as const;
	const raw = await until(readable.config, () => true, ctx);
	const cfg = normalizeHqConfig(raw as Partial<HqConfig>);
	const enabled = cfg.modules.filter((m) => m.enabled).map((m) => m.id);
	const lines = [
		`HQ enabled modules (${enabled.length}): ${enabled.join(", ") || "none"}`,
		`Feed filter: ${cfg.feedMode} | Calendar lookahead: ${cfg.calendarDays}d | Auto-open delegated session: ${cfg.autoOpenSessionOnDelegate ? "yes" : "no"}`,
		`Pinned things (${cfg.pinnedThings.length}): ${cfg.pinnedThings.map((p) => p.label ?? p.thing).join(", ") || "none"}`,
	];
	const text = lines.join("\n");
	if (ENCODER.encode(text).length <= budget.bytes) {
		return { kind: "expanded", content: [{ type: "text" as const, text }] } as const;
	}
	return {
		kind: "expanded",
		content: [{ type: "text" as const, text: text.slice(0, Math.max(0, budget.bytes - 32)) }],
		cut: `read full config with ${agentTool(HqHubKind.name, "read")}`,
	} as const;
}

function readTool() {
	return defineTool({
		name: "read",
		description: `Reads the current HQ dashboard configuration (${HQ_FROM}).`,
		parameters: obj({
			hq: HqHubId,
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ hq }, _api, context) => {
			const res = await chord(async (ctx) => {
				const ref = await getThingWith(HqHubKind, hq, "read", ctx);
				const raw = await until(ref.config, () => true, ctx);
				return { config: asJson(normalizeHqConfig(raw as Partial<HqConfig>)) };
			}, context);
			return answered(asJson(res));
		},
	});
}

function configureTool() {
	return defineTool({
		name: "configure",
		description: `Updates HQ dashboard configuration (${HQ_FROM}). Unspecified fields keep their current values.`,
		parameters: obj({
			hq: HqHubId,
			modules: opt(arr(obj({ id: ModuleIdParam, enabled: bool() }))),
			defaultTaskListId: opt(str()),
			autoOpenSessionOnDelegate: opt(bool()),
			feedMode: opt(FeedModeParam),
			calendarDays: opt(num()),
		}),
		structuredOutputSchema: unknown(),
		execute: async (args, _api, context) => {
			const res = await chord(async (ctx) => {
				const ref = await getThingWith(HqHubKind, args.hq, "edit", ctx);
				const raw = await until(ref.config, () => true, ctx);
				const current = normalizeHqConfig(raw as Partial<HqConfig>);
				const next = normalizeHqConfig({
					...current,
					...(args.modules !== undefined ? { modules: args.modules } : {}),
					...(args.defaultTaskListId !== undefined ? { defaultTaskListId: args.defaultTaskListId } : {}),
					...(args.autoOpenSessionOnDelegate !== undefined
						? { autoOpenSessionOnDelegate: args.autoOpenSessionOnDelegate }
						: {}),
					...(args.feedMode !== undefined ? { feedMode: args.feedMode } : {}),
					...(args.calendarDays !== undefined ? { calendarDays: args.calendarDays } : {}),
				});
				const saved = (await ref.saveConfig(asJson(next), ctx)) as {
					ok: boolean;
					message: string;
					data?: HqConfig;
				};
				return {
					ok: saved.ok,
					message: saved.message,
					config: asJson(saved.data ?? next),
				};
			}, context);
			return answered(asJson(res));
		},
	});
}

function pinTool() {
	return defineTool({
		name: "pin",
		description: `Pins a Pi Roam thing to HQ's quick-launch bar (${HQ_FROM}).`,
		parameters: obj({
			hq: HqHubId,
			workspace: str({ min: 1 }),
			thing: str({ min: 1 }),
			label: opt(str()),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ hq, workspace, thing, label }, _api, context) => {
			const res = await chord(async (ctx) => {
				const ref = await getThingWith(HqHubKind, hq, "edit", ctx);
				const out = (await ref.pinThing({ workspace, thing, label: label ?? "" }, ctx)) as {
					ok: boolean;
					message: string;
				};
				return { ok: out.ok, message: out.message };
			}, context);
			return answered(asJson(res));
		},
	});
}

function unpinTool() {
	return defineTool({
		name: "unpin",
		description: `Removes a pinned thing from HQ's quick-launch bar (${HQ_FROM}).`,
		parameters: obj({
			hq: HqHubId,
			thing: str({ min: 1 }),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ hq, thing }, _api, context) => {
			const res = await chord(async (ctx) => {
				const ref = await getThingWith(HqHubKind, hq, "edit", ctx);
				const out = (await ref.unpinThing({ thing }, ctx)) as { ok: boolean; message: string };
				return { ok: out.ok, message: out.message };
			}, context);
			return answered(asJson(res));
		},
	});
}
