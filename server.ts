// Server facet for monk3yd.hq: persists HQ dashboard configuration & pinned things,
// and reads routine report.v1 JSON sidecars for live KPI/severity/finding badges.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
	type Ctx,
	defineFacet,
	type JsonValue,
	type PiRoamPrincipal,
	type Schema,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	type HqActionResult,
	type HqConfig,
	HqHubKind,
	type RoutineSidecarKpi,
	type RoutineSidecarSection,
	type RoutineSidecarSummary,
} from "./contract.ts";
import { defaultHqConfig, normalizeHqConfig } from "./model.ts";
import { hqPlugin } from "./plugin.ts";

const MAX_SIDECAR_BYTES = 256 * 1024;
const MAX_SIDECAR_QUERIES = 32;
const SAFE_SLUG_RE = /^[a-zA-Z0-9._-]+$/;

const HqStore = hqPlugin.thingValue(HqHubKind, "config", {
	version: 1,
	schema: unknown() as unknown as Schema<JsonValue>,
	empty: defaultHqConfig() as unknown as JsonValue,
});

function expandHome(inputPath: string): string {
	if (inputPath === "~") return os.homedir();
	if (inputPath.startsWith("~/")) return path.join(os.homedir(), inputPath.slice(2));
	return inputPath;
}

interface SidecarQueryItem {
	routineId?: string;
	dir?: string;
	slug?: string;
}

function asSeverity(value: unknown): RoutineSidecarSummary["severity"] {
	if (value === "crit" || value === "warn" || value === "ok" || value === "info" || value === "unknown") {
		return value;
	}
	return "unknown";
}

async function readOneSidecar(item: SidecarQueryItem): Promise<RoutineSidecarSummary | null> {
	const routineId = typeof item.routineId === "string" ? item.routineId.trim() : "";
	const rawDir = typeof item.dir === "string" ? item.dir.trim() : "";
	const slug = typeof item.slug === "string" ? item.slug.trim() : "";
	if (!routineId || !rawDir || !slug) return null;
	if (!SAFE_SLUG_RE.test(slug) || slug.includes("..")) return null;

	const resolvedDir = path.resolve(expandHome(rawDir));
	const candidate = path.resolve(resolvedDir, `${slug}.report.json`);
	if (!candidate.startsWith(`${resolvedDir}${path.sep}`)) return null;

	try {
		const stat = await fs.stat(candidate);
		if (!stat.isFile() || stat.size > MAX_SIDECAR_BYTES) return null;
		const text = await fs.readFile(candidate, "utf8");
		const parsed = JSON.parse(text) as Record<string, unknown>;
		if (parsed.schema !== "report.v1") return null;

		const kpis: RoutineSidecarKpi[] = Array.isArray(parsed.kpis)
			? parsed.kpis
					.filter((k): k is Record<string, unknown> => Boolean(k && typeof k === "object"))
					.slice(0, 8)
					.map((k) => ({
						label: String(k.label ?? ""),
						value: String(k.value ?? ""),
						tone: asSeverity(k.tone),
						...(typeof k.hint === "string" ? { hint: k.hint } : {}),
					}))
			: [];

		const sections: RoutineSidecarSection[] = Array.isArray(parsed.sections)
			? parsed.sections
					.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
					.slice(0, 24)
					.map((s, idx) => ({
						id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : `sec-${idx}`,
						title: String(s.title ?? "").slice(0, 240),
						...(typeof s.group === "string" ? { group: s.group } : {}),
						...(s.severity !== undefined ? { severity: asSeverity(s.severity) } : {}),
						...(typeof s.url === "string" ? { url: s.url } : {}),
						...(typeof s.meta === "string" ? { meta: s.meta } : {}),
					}))
					.filter((s) => s.title.length > 0)
			: [];

		return {
			routineId,
			slug,
			title: typeof parsed.title === "string" ? parsed.title : slug,
			...(typeof parsed.subtitle === "string" ? { subtitle: parsed.subtitle } : {}),
			severity: asSeverity(parsed.severity),
			kpis,
			sections,
			...(typeof parsed.generated_at === "string" ? { generatedAt: parsed.generated_at } : {}),
		};
	} catch {
		return null;
	}
}

export default defineFacet((host) => {
	thingServer(host, HqHubKind, {
		values: [HqStore],
		implement: ({ thing, self }) => {
			const store = HqStore.at(self, thing);
			const configWatch = self.derive(
				[store.value],
				([raw]) => normalizeHqConfig(raw as Partial<HqConfig>) as unknown as JsonValue,
			);

			return {
				config: () => configWatch,

				saveConfig: async (input: unknown, ctx: Ctx<PiRoamPrincipal>): Promise<HqActionResult<HqConfig>> => {
					const next = normalizeHqConfig(input as Partial<HqConfig>);
					await store.update(() => next as unknown as JsonValue, ctx);
					return { ok: true, message: "HQ configuration saved", data: next };
				},

				pinThing: async (
					args: { workspace: string; thing: string; label: string },
					ctx: Ctx<PiRoamPrincipal>,
				): Promise<HqActionResult<HqConfig>> => {
					const workspace = args.workspace.trim();
					const targetThing = args.thing.trim();
					const label = args.label.trim().slice(0, 120);
					if (!workspace || !targetThing) {
						return { ok: false, message: "workspace and thing are required" };
					}
					let updated = defaultHqConfig();
					await store.update((raw) => {
						const cur = normalizeHqConfig(raw as Partial<HqConfig>);
						const existing = cur.pinnedThings.filter((p) => p.thing !== targetThing);
						updated = normalizeHqConfig({
							...cur,
							pinnedThings: [...existing, { workspace, thing: targetThing, ...(label ? { label } : {}) }],
						});
						return updated as unknown as JsonValue;
					}, ctx);
					return { ok: true, message: label ? `Pinned ${label}` : "Pinned thing", data: updated };
				},

				unpinThing: async (
					args: { thing: string },
					ctx: Ctx<PiRoamPrincipal>,
				): Promise<HqActionResult<HqConfig>> => {
					const targetThing = args.thing.trim();
					let updated = defaultHqConfig();
					await store.update((raw) => {
						const cur = normalizeHqConfig(raw as Partial<HqConfig>);
						updated = normalizeHqConfig({
							...cur,
							pinnedThings: cur.pinnedThings.filter((p) => p.thing !== targetThing),
						});
						return updated as unknown as JsonValue;
					}, ctx);
					return { ok: true, message: "Unpinned thing", data: updated };
				},

				readRoutineSidecars: async (
					input: unknown,
					_ctx: Ctx<PiRoamPrincipal>,
				): Promise<HqActionResult<Record<string, RoutineSidecarSummary>>> => {
					const rawVaults =
						input && typeof input === "object" && Array.isArray((input as { vaults?: unknown }).vaults)
							? ((input as { vaults: SidecarQueryItem[] }).vaults).slice(0, MAX_SIDECAR_QUERIES)
							: [];
					const settled = await Promise.all(rawVaults.map((v) => readOneSidecar(v)));
					const byRoutine: Record<string, RoutineSidecarSummary> = {};
					for (const item of settled) {
						if (item) byRoutine[item.routineId] = item;
					}
					return { ok: true, message: "Loaded routine sidecars", data: byRoutine };
				},
			};
		},
	});
});
