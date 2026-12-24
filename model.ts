// Pure domain logic for monk3yd.hq: config normalization, idempotent cross-plugin task payload builders,
// calendar upcoming occurrence expansion, and KPI summarizers.

import type { HqConfig, HqFeedMode, HqModuleConfig, HqModuleId, PinnedThing } from "./contract.ts";
import type {
	PeerCalendarData,
	PeerCalendarEvent,
	PeerFeedData,
	PeerFeedItem,
	PeerRoutinesData,
	PeerTask,
} from "./peers.ts";

export const ALL_MODULE_IDS: readonly HqModuleId[] = ["tasks", "routines", "feed", "calendar", "plugins"];

const VALID_MODULE_SET = new Set<string>(ALL_MODULE_IDS);
const VALID_FEED_MODES = new Set<string>(["signal", "saved", "all"]);

export function defaultHqConfig(): HqConfig {
	return {
		modules: ALL_MODULE_IDS.map((id) => ({ id, enabled: true })),
		autoOpenSessionOnDelegate: false,
		feedMode: "signal",
		calendarDays: 7,
		pinnedThings: [],
	};
}

export function normalizeHqConfig(raw: Partial<HqConfig> | null | undefined): HqConfig {
	const defaults = defaultHqConfig();
	if (!raw || typeof raw !== "object") return defaults;

	const seen = new Set<HqModuleId>();
	const modules: HqModuleConfig[] = [];
	if (Array.isArray(raw.modules)) {
		for (const item of raw.modules) {
			if (!item || typeof item !== "object") continue;
			const id = typeof item.id === "string" && VALID_MODULE_SET.has(item.id) ? (item.id as HqModuleId) : undefined;
			if (!id || seen.has(id)) continue;
			seen.add(id);
			modules.push({ id, enabled: item.enabled !== false });
		}
	}
	for (const id of ALL_MODULE_IDS) {
		if (!seen.has(id)) modules.push({ id, enabled: true });
	}

	const defaultTaskListId =
		typeof raw.defaultTaskListId === "string" && raw.defaultTaskListId.trim().length > 0
			? raw.defaultTaskListId.trim().slice(0, 120)
			: undefined;

	const feedMode: HqFeedMode =
		typeof raw.feedMode === "string" && VALID_FEED_MODES.has(raw.feedMode)
			? (raw.feedMode as HqFeedMode)
			: defaults.feedMode;

	const rawDays = typeof raw.calendarDays === "number" && Number.isFinite(raw.calendarDays) ? raw.calendarDays : 7;
	const calendarDays = Math.min(30, Math.max(1, Math.round(rawDays)));

	const pinnedSeen = new Set<string>();
	const pinnedThings: PinnedThing[] = [];
	if (Array.isArray(raw.pinnedThings)) {
		for (const item of raw.pinnedThings) {
			if (!item || typeof item !== "object") continue;
			const workspace = typeof item.workspace === "string" ? item.workspace.trim() : "";
			const thing = typeof item.thing === "string" ? item.thing.trim() : "";
			if (!workspace || !thing || pinnedSeen.has(thing)) continue;
			pinnedSeen.add(thing);
			const label = typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 120) : undefined;
			pinnedThings.push({ workspace, thing, ...(label ? { label } : {}) });
			if (pinnedThings.length >= 24) break;
		}
	}

	return {
		modules,
		...(defaultTaskListId ? { defaultTaskListId } : {}),
		autoOpenSessionOnDelegate: raw.autoOpenSessionOnDelegate === true,
		feedMode,
		calendarDays,
		pinnedThings,
	};
}

// --- Cross-plugin loop helpers (idempotent task markers) ---

export interface TaskLoopPayload {
	title: string;
	notes: string;
	marker: string;
}

function sanitizeKey(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80);
}

/**
 * Builds an idempotent task payload from a Routine run or vault report finding.
 * Uses the same `[ref: routine:<routineId>:<slug>:<key>]` marker format as `raftel.routines`
 * so tasks created from either plugin are deduplicated cleanly.
 */
export function buildRoutineTaskPayload(input: {
	routineId: string;
	routineTitle: string;
	slug: string;
	sourceKey: string;
	title: string;
	severity?: string;
	detail?: string;
	url?: string;
}): TaskLoopPayload {
	const key = sanitizeKey(input.sourceKey || input.title) || "item";
	const marker = `[ref: routine:${sanitizeKey(input.routineId)}:${sanitizeKey(input.slug)}:${key}]`;
	const cleanTitle = input.title.trim().slice(0, 200) || `Follow up: ${input.routineTitle}`.slice(0, 200);
	const lines: string[] = [
		`Source: Routine "${input.routineTitle}" (${input.slug})`,
		...(input.severity ? [`Severity: ${input.severity.toUpperCase()}`] : []),
		...(input.url ? [`Link: ${input.url}`] : []),
		...(input.detail?.trim() ? ["", input.detail.trim()] : []),
		"",
		marker,
	];
	return {
		title: cleanTitle,
		notes: lines.join("\n").slice(0, 4_000),
		marker,
	};
}

/** Builds an idempotent task payload from a Feed item. */
export function buildFeedTaskPayload(item: PeerFeedItem): TaskLoopPayload {
	const marker = `[ref: feed:${sanitizeKey(item.id || item.url || item.title) || "item"}]`;
	const cleanTitle = item.title.trim().slice(0, 200) || "Review feed item";
	const lines: string[] = [
		`Source: Feed (${item.source})`,
		...(item.verdict ? [`Verdict: ${item.verdict}${item.jevScore !== undefined ? ` (${item.jevScore})` : ""}`] : []),
		...(item.url ? [`Link: ${item.url}`] : []),
		...(item.summary?.trim() ? ["", item.summary.trim()] : []),
		"",
		marker,
	];
	return {
		title: cleanTitle,
		notes: lines.join("\n").slice(0, 4_000),
		marker,
	};
}

/** Builds an idempotent task payload from a Calendar event. */
export function buildCalendarTaskPayload(event: {
	eventId: string;
	title: string;
	start: string;
	location?: string;
	description?: string;
}): TaskLoopPayload {
	const marker = `[ref: cal:${sanitizeKey(event.eventId) || "event"}]`;
	const cleanTitle = `Prep: ${event.title.trim()}`.slice(0, 200);
	const lines: string[] = [
		`Source: Calendar (${event.start})`,
		...(event.location?.trim() ? [`Location: ${event.location.trim()}`] : []),
		...(event.description?.trim() ? ["", event.description.trim()] : []),
		"",
		marker,
	];
	return {
		title: cleanTitle,
		notes: lines.join("\n").slice(0, 4_000),
		marker,
	};
}

/** Finds an existing task in a list matching a deterministic loop marker. */
export function findExistingTaskByMarker(tasks: readonly PeerTask[], marker: string): PeerTask | undefined {
	if (!marker) return undefined;
	return tasks.find((task) => (task.notes ?? "").includes(marker));
}

// --- Summaries & selectors ---

export interface TaskSummary {
	total: number;
	todo: number;
	inProgress: number;
	done: number;
	delegated: number;
}

export function summarizeTasks(tasks: readonly PeerTask[]): TaskSummary {
	let todo = 0;
	let inProgress = 0;
	let done = 0;
	let delegated = 0;
	for (const task of tasks) {
		if (task.status === "todo") todo += 1;
		else if (task.status === "in_progress") inProgress += 1;
		else if (task.status === "done") done += 1;
		if (task.sessionId) delegated += 1;
	}
	return { total: tasks.length, todo, inProgress, done, delegated };
}

export interface RoutineSummary {
	total: number;
	enabled: number;
	running: number;
	errors: number;
}

export function summarizeRoutines(data: PeerRoutinesData | undefined): RoutineSummary {
	if (!data) return { total: 0, enabled: 0, running: 0, errors: 0 };
	const routines = Array.isArray(data.routines) ? data.routines : [];
	const runs = Array.isArray(data.runs) ? data.runs : [];

	const latestByRoutine = new Map<string, (typeof runs)[number]>();
	for (const run of runs) {
		const prev = latestByRoutine.get(run.routineId);
		if (!prev || run.startedAt > prev.startedAt) {
			latestByRoutine.set(run.routineId, run);
		}
	}

	let enabled = 0;
	let running = 0;
	let errors = 0;
	for (const routine of routines) {
		if (routine.enabled) enabled += 1;
		const latest = latestByRoutine.get(routine.id);
		if (latest?.status === "running") running += 1;
		else if (latest?.status === "error") errors += 1;
	}
	return { total: routines.length, enabled, running, errors };
}

export interface FeedSummary {
	totalVisible: number;
	signal: number;
	saved: number;
	unhealthySources: number;
}

export function selectFeedItems(data: PeerFeedData | undefined, mode: HqFeedMode): PeerFeedItem[] {
	if (!data?.snapshot?.items) return [];
	const states = data.states ?? {};
	const classifications = data.classifications ?? {};
	const out: PeerFeedItem[] = [];
	for (const item of data.snapshot.items) {
		const st = states[item.id];
		if (st?.hidden) continue;
		const cls = classifications[item.id];
		const verdict = (cls?.verdict ?? item.verdict ?? "").toLowerCase();
		if (mode === "saved" && !st?.saved) continue;
		if (mode === "signal" && verdict !== "signal" && verdict !== "fact" && !st?.saved) continue;
		out.push(item);
	}
	return out;
}

export function summarizeFeed(data: PeerFeedData | undefined): FeedSummary {
	if (!data?.snapshot?.items) return { totalVisible: 0, signal: 0, saved: 0, unhealthySources: 0 };
	const states = data.states ?? {};
	const classifications = data.classifications ?? {};
	let totalVisible = 0;
	let signal = 0;
	let saved = 0;
	for (const item of data.snapshot.items) {
		const st = states[item.id];
		if (st?.hidden) continue;
		totalVisible += 1;
		if (st?.saved) saved += 1;
		const verdict = (classifications[item.id]?.verdict ?? item.verdict ?? "").toLowerCase();
		if (verdict === "signal" || verdict === "fact") signal += 1;
	}
	const unhealthySources = (data.snapshot.health ?? []).filter((h) => !h.ok).length;
	return { totalVisible, signal, saved, unhealthySources };
}

// --- Calendar upcoming expansion ---

export interface UpcomingCalendarItem {
	occurrenceId: string;
	eventId: string;
	title: string;
	sourceName: string;
	color: string;
	allDay: boolean;
	start: string;
	end: string;
	startMs: number;
	isToday: boolean;
	location?: string;
	description?: string;
}

const WEEKDAY_MAP: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function parseEventStartMs(event: PeerCalendarEvent): number {
	if (event.allDay && /^\d{4}-\d{2}-\d{2}$/.test(event.start)) {
		const [y, m, d] = event.start.split("-").map(Number);
		return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0).getTime();
	}
	const ms = Date.parse(event.start);
	return Number.isFinite(ms) ? ms : Number.NaN;
}

function parseEventEndMs(event: PeerCalendarEvent, startMs: number): number {
	if (event.allDay && /^\d{4}-\d{2}-\d{2}$/.test(event.end)) {
		const [y, m, d] = event.end.split("-").map(Number);
		return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0).getTime();
	}
	const ms = Date.parse(event.end);
	return Number.isFinite(ms) ? ms : startMs + 3_600_000;
}

function toLocalDateKey(ms: number): string {
	const d = new Date(ms);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

export function expandUpcomingCalendarEvents(
	data: PeerCalendarData | undefined,
	nowMs: number,
	horizonDays: number,
): UpcomingCalendarItem[] {
	if (!data) return [];
	const sources = new Map((data.sources ?? []).map((s) => [s.id, s]));
	const todayStart = new Date(nowMs);
	todayStart.setHours(0, 0, 0, 0);
	const windowStartMs = todayStart.getTime();
	const windowEndMs = windowStartMs + Math.max(1, horizonDays) * 86_400_000;
	const todayKey = toLocalDateKey(nowMs);

	const results: UpcomingCalendarItem[] = [];

	for (const event of data.events ?? []) {
		if (event.status === "cancelled") continue;
		const source = sources.get(event.sourceId);
		if (source && !source.enabled) continue;
		const baseStartMs = parseEventStartMs(event);
		if (!Number.isFinite(baseStartMs)) continue;
		const baseEndMs = parseEventEndMs(event, baseStartMs);
		const durationMs = Math.max(60_000, baseEndMs - baseStartMs);
		const color = event.color ?? source?.color ?? "#3b82f6";
		const sourceName = source?.name ?? "Calendar";

		const pushOccurrence = (occStartMs: number, idx: number) => {
			const occEndMs = occStartMs + durationMs;
			if (occEndMs <= windowStartMs || occStartMs >= windowEndMs) return;
			const startIso = event.allDay ? toLocalDateKey(occStartMs) : new Date(occStartMs).toISOString();
			const endIso = event.allDay ? toLocalDateKey(occEndMs) : new Date(occEndMs).toISOString();
			results.push({
				occurrenceId: `${event.id}:${idx}`,
				eventId: event.id,
				title: event.title,
				sourceName,
				color,
				allDay: event.allDay,
				start: startIso,
				end: endIso,
				startMs: occStartMs,
				isToday: toLocalDateKey(occStartMs) === todayKey,
				...(event.location ? { location: event.location } : {}),
				...(event.description ? { description: event.description } : {}),
			});
		};

		const rec = event.recurrence;
		if (!rec) {
			pushOccurrence(baseStartMs, 0);
			continue;
		}

		const interval = Math.max(1, rec.interval ?? 1);
		const maxCount = rec.count ?? 400;
		const untilMs = rec.until ? Date.parse(rec.until.length === 10 ? `${rec.until}T23:59:59.999Z` : rec.until) : Infinity;
		const allowedDays =
			rec.byDay && rec.byDay.length > 0
				? new Set(rec.byDay.map((d) => WEEKDAY_MAP[d]).filter((n): n is number => n !== undefined))
				: null;

		let emitted = 0;
		let cursor = new Date(baseStartMs);
		for (let step = 0; step < 500 && emitted < maxCount; step += 1) {
			const ms = cursor.getTime();
			if (ms > windowEndMs || ms > untilMs) break;
			if (!allowedDays || allowedDays.has(cursor.getDay())) {
				emitted += 1;
				pushOccurrence(ms, step);
			}
			const next = new Date(cursor.getTime());
			if (rec.freq === "daily") {
				next.setDate(next.getDate() + interval);
			} else if (rec.freq === "weekly") {
				if (allowedDays) {
					next.setDate(next.getDate() + 1);
				} else {
					next.setDate(next.getDate() + 7 * interval);
				}
			} else if (rec.freq === "monthly") {
				next.setMonth(next.getMonth() + interval);
			} else {
				next.setFullYear(next.getFullYear() + interval);
			}
			cursor = next;
		}
	}

	results.sort((a, b) => a.startMs - b.startMs || a.title.localeCompare(b.title));
	return results;
}
