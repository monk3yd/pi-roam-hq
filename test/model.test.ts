import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import {
	ALL_MODULE_IDS,
	buildCalendarTaskPayload,
	buildFeedTaskPayload,
	buildRoutineTaskPayload,
	defaultHqConfig,
	expandUpcomingCalendarEvents,
	findExistingTaskByMarker,
	normalizeHqConfig,
	selectFeedItems,
	summarizeFeed,
	summarizeRoutines,
	summarizeTasks,
} from "../model.ts";
import type { PeerCalendarData, PeerFeedData, PeerRoutinesData, PeerTask } from "../peers.ts";

describe("HQ config normalization", () => {
	it("returns defaults for empty or invalid input", () => {
		const cfg = normalizeHqConfig(undefined);
		assert.deepEqual(cfg, defaultHqConfig());
		assert.equal(cfg.modules.length, ALL_MODULE_IDS.length);
		assert.equal(cfg.calendarDays, 7);
		assert.equal(cfg.feedMode, "signal");
	});

	it("preserves custom module order, clamps calendarDays, and deduplicates pins", () => {
		const cfg = normalizeHqConfig({
			modules: [
				{ id: "routines", enabled: true },
				{ id: "tasks", enabled: false },
				{ id: "routines", enabled: false },
			],
			defaultTaskListId: "  list-123  ",
			autoOpenSessionOnDelegate: true,
			feedMode: "saved",
			calendarDays: 99,
			pinnedThings: [
				{ workspace: "ws-1", thing: "th-1", label: "Notes" },
				{ workspace: "ws-1", thing: "th-1", label: "Duplicate" },
				{ workspace: "", thing: "th-bad" },
			],
		});

		assert.equal(cfg.modules[0]?.id, "routines");
		assert.equal(cfg.modules[0]?.enabled, true);
		assert.equal(cfg.modules[1]?.id, "tasks");
		assert.equal(cfg.modules[1]?.enabled, false);
		assert.equal(cfg.modules.length, ALL_MODULE_IDS.length);
		assert.equal(cfg.defaultTaskListId, "list-123");
		assert.equal(cfg.autoOpenSessionOnDelegate, true);
		assert.equal(cfg.feedMode, "saved");
		assert.equal(cfg.calendarDays, 30);
		assert.deepEqual(cfg.pinnedThings, [{ workspace: "ws-1", thing: "th-1", label: "Notes" }]);
	});
});

describe("Cross-plugin task loop payloads & idempotency", () => {
	it("builds deterministic routine, feed, and calendar markers and deduplicates against tasks", () => {
		const rPayload = buildRoutineTaskPayload({
			routineId: "techlead-daily",
			routineTitle: "Techlead Daily",
			slug: "2026-12-24",
			sourceKey: "disk-alert",
			title: "Investigate disk usage",
			severity: "crit",
			detail: "Root volume at 94%",
		});
		assert.equal(rPayload.marker, "[ref: routine:techlead-daily:2026-12-24:disk-alert]");
		assert.ok(rPayload.notes.includes(rPayload.marker));

		const fPayload = buildFeedTaskPayload({
			id: "hn-42",
			title: "Interesting Systems Paper",
			url: "https://example.com/paper",
			source: "HN",
			origin: "watchlist_ranking",
			kind: "paper",
			verdict: "signal",
			jevScore: 8.7,
			belowCut: false,
		});
		assert.equal(fPayload.marker, "[ref: feed:hn-42]");

		const cPayload = buildCalendarTaskPayload({
			eventId: "ev-99",
			title: "Design Review",
			start: "Today · 14:00–15:00",
			location: "Room A",
		});
		assert.equal(cPayload.marker, "[ref: cal:ev-99]");
		assert.equal(cPayload.title, "Prep: Design Review");

		const tasks: PeerTask[] = [
			{
				id: "t-1",
				title: rPayload.title,
				notes: rPayload.notes,
				status: "todo",
				createdAt: 1 as EpochMs,
				updatedAt: 1 as EpochMs,
			},
		];
		assert.equal(findExistingTaskByMarker(tasks, rPayload.marker)?.id, "t-1");
		assert.equal(findExistingTaskByMarker(tasks, fPayload.marker), undefined);
	});
});

describe("Summaries and calendar expansion", () => {
	it("summarizes tasks, routines, and feed accurately", () => {
		const tSum = summarizeTasks([
			{ id: "1", title: "A", status: "todo", createdAt: 1 as EpochMs, updatedAt: 1 as EpochMs },
			{ id: "2", title: "B", status: "in_progress", createdAt: 1 as EpochMs, updatedAt: 1 as EpochMs },
			{ id: "3", title: "C", status: "done", createdAt: 1 as EpochMs, updatedAt: 1 as EpochMs },
		]);
		assert.deepEqual(tSum, { total: 3, todo: 1, inProgress: 1, done: 1, delegated: 0 });

		const rData: PeerRoutinesData = {
			routines: [
				{ id: "r1", title: "R1", enabled: true, schedule: { kind: "daily", time: "08:00" }, cwd: "/tmp" },
				{ id: "r2", title: "R2", enabled: false, schedule: { kind: "manual" }, cwd: "/tmp" },
			],
			runs: [
				{ id: "run1", routineId: "r1", trigger: "manual", status: "error", startedAt: "2026-12-24T08:00:00Z" },
				{ id: "run2", routineId: "r2", trigger: "manual", status: "ok", startedAt: "2026-12-24T07:00:00Z" },
			],
			vaults: {},
		};
		assert.deepEqual(summarizeRoutines(rData), { total: 2, enabled: 1, running: 0, errors: 1 });

		const fData: PeerFeedData = {
			states: {
				i1: { vote: 1, saved: true, hidden: false, updatedAt: "2026-12-24T00:00:00Z" },
				i2: { vote: 0, saved: false, hidden: true, updatedAt: "2026-12-24T00:00:00Z" },
			},
			classifications: {},
			snapshot: {
				refreshing: false,
				health: [
					{ name: "RSS A", ok: true, itemCount: 1 },
					{ name: "RSS B", ok: false, itemCount: 0, errorMessage: "timeout" },
				],
				items: [
					{ id: "i1", title: "Signal 1", url: "", source: "A", origin: "external_rss", kind: "post", verdict: "signal", belowCut: false },
					{ id: "i2", title: "Hidden", url: "", source: "A", origin: "external_rss", kind: "post", verdict: "signal", belowCut: false },
					{ id: "i3", title: "Noise", url: "", source: "A", origin: "external_rss", kind: "post", verdict: "noise", belowCut: false },
				],
			},
		};
		assert.deepEqual(summarizeFeed(fData), { totalVisible: 2, signal: 1, saved: 1, unhealthySources: 1 });
		assert.equal(selectFeedItems(fData, "signal").length, 1);
		assert.equal(selectFeedItems(fData, "saved").length, 1);
		assert.equal(selectFeedItems(fData, "all").length, 2);
	});

	it("expands upcoming single and daily recurring calendar events within the horizon", () => {
		const now = new Date("2026-12-24T10:00:00Z").getTime();
		const calData: PeerCalendarData = {
			sources: [{ id: "local", name: "Personal", kind: "local", color: "#3b82f6", enabled: true, readOnly: false }],
			events: [
				{
					id: "standup",
					sourceId: "local",
					title: "Standup",
					allDay: false,
					start: "2026-12-24T14:00:00Z",
					end: "2026-12-24T14:30:00Z",
					recurrence: { freq: "daily", count: 5 },
				},
			],
		};
		const occ = expandUpcomingCalendarEvents(calData, now, 3);
		assert.equal(occ.length, 3);
		assert.equal(occ[0]?.title, "Standup");
	});
});
