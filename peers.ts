// Decoupled client-side peer contracts for Pi Roam plugins that HQ visualizes, controls, and loops across.
// Because Chord matches contracts by kind name + version, HQ holds live reactive references to these peers
// without importing their source files or failing if any peer plugin is disabled or uninstalled.

import {
	arr,
	bool,
	EpochMs,
	editor,
	method,
	nul,
	obj,
	oneOf,
	opt,
	participant,
	plugin,
	SessionId,
	type Static,
	str,
	union,
	unknown,
	viewer,
} from "@earendil-works/pi-roam/v1";

// --- Tasks (`monk3yd.tasks.list`) ---

const peerTasksPlugin = plugin("monk3yd.tasks");

export const PeerTaskStatus = oneOf("todo", "in_progress", "done");
export type PeerTaskStatus = Static<typeof PeerTaskStatus>;

export const PeerTask = obj({
	id: str({ min: 1, max: 120 }),
	title: str({ min: 1, max: 200 }),
	notes: opt(str({ max: 4_000 })),
	status: PeerTaskStatus,
	assignee: opt(str({ max: 120 })),
	sessionId: opt(SessionId),
	createdAt: EpochMs,
	updatedAt: EpochMs,
});
export type PeerTask = Static<typeof PeerTask>;

const PeerTaskInput = obj({
	title: str({ min: 1, max: 200 }),
	notes: opt(str({ max: 4_000 })),
	assignee: opt(str({ max: 120 })),
});

const PeerTaskUpdate = obj({
	id: str({ min: 1, max: 120 }),
	title: opt(str({ min: 1, max: 200 })),
	notes: opt(union([str({ max: 4_000 }), nul()])),
	status: opt(PeerTaskStatus),
	assignee: opt(union([str({ max: 120 }), nul()])),
	sessionId: opt(union([SessionId, nul()])),
});

const PeerDelegateArgs = obj({
	id: str({ min: 1, max: 120 }),
	prompt: opt(str({ max: 2_000 })),
	requestId: str({ min: 1, max: 200 }),
});

const peerTasksMessages = peerTasksPlugin.messages({
	en: { read: "Read tasks", write: "Edit tasks" },
});

export const PeerTaskListKind = peerTasksPlugin.thing("list", {
	version: 1,
	make: { atLeast: editor },
	seed: { name: "Tasks", input: {} },
	input: obj({ tasks: opt(arr(PeerTaskInput, { max: 100 })) }),
	state: { tasks: arr(PeerTask) },
	methods: {
		add: method(PeerTaskInput, obj({ task: PeerTask })),
		update: method(PeerTaskUpdate, obj({ task: PeerTask })),
		remove: method(obj({ id: str({ min: 1, max: 120 }) }), obj({ removed: bool() })),
		delegate: method(PeerDelegateArgs, obj({ task: PeerTask, session: SessionId })),
	},
	ticks: {
		read: { label: peerTasksMessages.message("read"), gives: ["tasks"], atLeast: viewer },
		write: {
			label: peerTasksMessages.message("write"),
			gives: ["read", "add", "update", "remove", "delegate"],
			atLeast: participant,
		},
	},
});

// --- Routines (`raftel.routines.hub`) ---

const peerRoutinesPlugin = plugin("raftel.routines");
const peerRoutinesMessages = peerRoutinesPlugin.messages({
	en: { read: "Read routines", edit: "Control routines" },
});

export interface PeerRoutineSchedule {
	kind: "manual" | "interval" | "daily" | "weekly";
	minutes?: number;
	time?: string;
	days?: string[];
}

export interface PeerRoutine {
	id: string;
	title: string;
	description?: string;
	enabled: boolean;
	schedule: PeerRoutineSchedule;
	cwd: string;
	vaultDir?: string;
}

export interface PeerRoutineRun {
	id: string;
	routineId: string;
	trigger: "manual" | "schedule";
	status: "running" | "ok" | "skipped" | "error" | "stopped";
	startedAt: string;
	finishedAt?: string;
	durationMs?: number;
	summary?: string;
	error?: string;
}

export interface PeerVaultReportPair {
	slug: string;
	mdName?: string;
	htmlName?: string;
	mtimeMs: number;
}

export interface PeerVaultInfo {
	dir: string;
	exists: boolean;
	reports: PeerVaultReportPair[];
}

export interface PeerRoutinesData {
	routines: PeerRoutine[];
	runs: PeerRoutineRun[];
	vaults: Record<string, PeerVaultInfo>;
}

export const PeerRoutinesHubKind = peerRoutinesPlugin.thing("hub", {
	version: 1,
	state: { data: unknown() },
	methods: {
		saveRoutine: method(unknown(), unknown()),
		deleteRoutine: method(obj({ id: str() }), unknown()),
		setEnabled: method(obj({ id: str(), enabled: bool() }), unknown()),
		runNow: method(obj({ id: str() }), unknown()),
		stopRun: method(obj({ runId: str() }), unknown()),
		refreshVaults: method(obj({}), unknown()),
		readVaultFile: method(obj({ routineId: str(), filename: str() }), unknown()),
		openReport: method(obj({ routineId: str(), slug: str(), filename: str() }), unknown()),
	},
	ticks: {
		read: { label: peerRoutinesMessages.message("read"), gives: ["data", "readVaultFile"], atLeast: viewer },
		edit: {
			label: peerRoutinesMessages.message("edit"),
			gives: ["read", "saveRoutine", "deleteRoutine", "setEnabled", "runNow", "stopRun", "refreshVaults", "openReport"],
			atLeast: editor,
		},
	},
	input: obj({}),
	seed: { name: "Routines", input: {} },
});

// --- Feed (`raftel.feed.hub`) ---

const peerFeedPlugin = plugin("raftel.feed");
const peerFeedMessages = peerFeedPlugin.messages({
	en: { read: "Read feed", edit: "Triage feed" },
});

export interface PeerFeedItem {
	id: string;
	title: string;
	url: string;
	source: string;
	origin: "watchlist_digest" | "watchlist_ranking" | "external_rss";
	kind: string;
	publishedAt?: string;
	summary?: string;
	category?: string;
	verdict?: string;
	jevScore?: number;
	rank?: number;
	belowCut: boolean;
	job?: string;
	runId?: string;
}

export interface PeerFeedItemState {
	vote: -1 | 0 | 1;
	saved: boolean;
	hidden: boolean;
	updatedAt: string;
}

export interface PeerFeedSourceHealth {
	name: string;
	ok: boolean;
	itemCount: number;
	errorMessage?: string;
}

export interface PeerFeedData {
	states: Record<string, PeerFeedItemState>;
	classifications: Record<string, { verdict?: string; score?: number }>;
	snapshot: {
		items: PeerFeedItem[];
		health: PeerFeedSourceHealth[];
		lastRefreshed?: string;
		lastError?: string;
		refreshing: boolean;
	};
}

export const PeerFeedHubKind = peerFeedPlugin.thing("hub", {
	version: 1,
	state: { data: unknown() },
	methods: {
		refresh: method(obj({}), unknown()),
		applyAction: method(obj({ itemId: str(), action: str() }), unknown()),
		calibrateItem: method(
			obj({ runId: str(), url: str(), signal: str(), reason: str(), eventId: str() }),
			unknown(),
		),
		saveConfig: method(unknown(), unknown()),
	},
	ticks: {
		read: { label: peerFeedMessages.message("read"), gives: ["data"], atLeast: viewer },
		edit: {
			label: peerFeedMessages.message("edit"),
			gives: ["read", "refresh", "applyAction", "calibrateItem", "saveConfig"],
			atLeast: editor,
		},
	},
	input: obj({}),
	seed: { name: "Feed", input: {} },
});

// --- Calendar (`monk3yd.calendar.hub`) ---

const peerCalendarPlugin = plugin("monk3yd.calendar");
const peerCalendarMessages = peerCalendarPlugin.messages({
	en: { read: "Read calendar", edit: "Edit calendar" },
});

export interface PeerCalendarSource {
	id: string;
	name: string;
	kind: string;
	color: string;
	enabled: boolean;
	readOnly: boolean;
	lastSyncedAt?: string;
	lastError?: string;
}

export interface PeerCalendarRecurrence {
	freq: "daily" | "weekly" | "monthly" | "yearly";
	interval?: number;
	until?: string;
	count?: number;
	byDay?: string[];
}

export interface PeerCalendarEvent {
	id: string;
	sourceId: string;
	title: string;
	description?: string;
	location?: string;
	allDay: boolean;
	start: string;
	end: string;
	color?: string;
	recurrence?: PeerCalendarRecurrence;
	status?: "confirmed" | "tentative" | "cancelled";
}

export interface PeerCalendarData {
	sources: PeerCalendarSource[];
	events: PeerCalendarEvent[];
}

export const PeerCalendarHubKind = peerCalendarPlugin.thing("hub", {
	version: 1,
	state: { data: unknown() },
	methods: {
		addEvent: method(unknown(), unknown()),
		updateEvent: method(unknown(), unknown()),
		removeEvent: method(obj({ id: str() }), unknown()),
		addSource: method(unknown(), unknown()),
		updateSource: method(unknown(), unknown()),
		removeSource: method(obj({ id: str() }), unknown()),
		syncSources: method(unknown(), unknown()),
		importIcs: method(unknown(), unknown()),
		exportIcs: method(unknown(), unknown()),
		saveSettings: method(unknown(), unknown()),
	},
	ticks: {
		read: { label: peerCalendarMessages.message("read"), gives: ["data", "exportIcs"], atLeast: viewer },
		edit: {
			label: peerCalendarMessages.message("edit"),
			gives: [
				"read",
				"addEvent",
				"updateEvent",
				"removeEvent",
				"addSource",
				"updateSource",
				"removeSource",
				"syncSources",
				"importIcs",
				"saveSettings",
			],
			atLeast: participant,
		},
	},
	input: obj({}),
	seed: { name: "Calendar", input: {} },
});
