// The HQ hub kind (`monk3yd.hq.hub`): singleton command center configuration, pinned things,
// and server-side routine sidecar reader. Data only: every facet imports it.

import { type IdOf, method, obj, participant, str, unknown, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { hqPlugin } from "./plugin.ts";

export type HqModuleId = "tasks" | "routines" | "feed" | "calendar" | "plugins";

export type HqFeedMode = "signal" | "saved" | "all";

export interface HqModuleConfig {
	id: HqModuleId;
	enabled: boolean;
}

export interface PinnedThing {
	workspace: string;
	thing: string;
	label?: string;
}

export interface HqConfig {
	modules: HqModuleConfig[];
	/** Preferred `monk3yd.tasks.list` ThingId for cross-plugin "Send to Tasks" loops. */
	defaultTaskListId?: string;
	/** Navigate directly to the newly created agent session when starting/delegating a task from HQ. */
	autoOpenSessionOnDelegate: boolean;
	/** Default feed filter inside HQ. */
	feedMode: HqFeedMode;
	/** Number of upcoming days to show in HQ's Calendar module (1..30). */
	calendarDays: number;
	/** User-pinned Pi Roam things shown in HQ's quick-access strip. */
	pinnedThings: PinnedThing[];
}

export interface HqActionResult<T = undefined> {
	ok: boolean;
	message: string;
	data?: T;
}

export interface RoutineSidecarKpi {
	label: string;
	value: string;
	tone?: "crit" | "warn" | "ok" | "info" | "unknown";
	hint?: string;
}

export interface RoutineSidecarSection {
	id: string;
	title: string;
	group?: string;
	severity?: "crit" | "warn" | "ok" | "info" | "unknown";
	url?: string;
	meta?: string;
}

export interface RoutineSidecarSummary {
	routineId: string;
	slug: string;
	title: string;
	subtitle?: string;
	severity: "crit" | "warn" | "ok" | "info" | "unknown";
	kpis: RoutineSidecarKpi[];
	sections: RoutineSidecarSection[];
	generatedAt?: string;
}

export const HqHubView = hqPlugin.view("hub");

export const HqHubKind = hqPlugin.thing("hub", {
	version: 1,
	state: {
		config: unknown(),
	},
	methods: {
		/** Saves the normalized HQ configuration. */
		saveConfig: method(unknown(), unknown()),
		/** Pins a Pi Roam thing to HQ's quick-launch bar. */
		pinThing: method(obj({ workspace: str(), thing: str(), label: str() }), unknown()),
		/** Removes a pinned thing from HQ's quick-launch bar. */
		unpinThing: method(obj({ thing: str() }), unknown()),
		/** Reads latest report.v1 JSON sidecars for routine vaults (KPIs, severity, sections). */
		readRoutineSidecars: method(unknown(), unknown()),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["config", "readRoutineSidecars"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "saveConfig", "pinThing", "unpinThing"],
			atLeast: participant,
		},
	},
	input: obj({}),
	seed: { name: "HQ", input: {} },
});

export type HqHubId = IdOf<typeof HqHubKind>;

export const HqHubId = str<HqHubId>();
