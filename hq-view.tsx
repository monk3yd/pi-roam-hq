// HQ Command Center screen: visualizes, controls, configures, and loops across
// Tasks, Routines, Feed, Calendar, and all Root Things from one native Elanor dashboard.

import { type IdOf, type SessionId, type ThingId, uuidv7, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	AddIcon,
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CalendarMonthIcon,
	CheckIcon,
	CloseIcon,
	ErrorLine,
	KeepIcon,
	KeepOffIcon,
	NotAvailable,
	OpenInNewIcon,
	RefreshIcon,
	SettingsIcon,
	SmartToyIcon,
	StopCircleIcon,
	TaskAltIcon,
	type ThingViewProps,
	useAction,
	useLinks,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type {
	HqActionResult,
	HqConfig,
	HqFeedMode,
	HqHubKind,
	HqModuleId,
	RoutineSidecarSummary,
} from "./contract.ts";
import styles from "./hq.module.css";
import {
	buildCalendarTaskPayload,
	buildFeedTaskPayload,
	buildRoutineTaskPayload,
	expandUpcomingCalendarEvents,
	findExistingTaskByMarker,
	normalizeHqConfig,
	selectFeedItems,
	summarizeFeed,
	summarizeRoutines,
	summarizeTasks,
	type TaskLoopPayload,
} from "./model.ts";
import {
	type PeerCalendarData,
	PeerCalendarHubKind,
	type PeerFeedData,
	PeerFeedHubKind,
	type PeerRoutinesData,
	PeerRoutinesHubKind,
	type PeerTask,
	PeerTaskListKind,
	type PeerTaskStatus,
} from "./peers.ts";

const ALL_THINGS_QUERY = {} as const;
const TASKS_READ = ["tasks"] as const;
const DATA_READ = ["data"] as const;

const MODULE_LABELS: Record<HqModuleId, string> = {
	tasks: "Tasks Backlog",
	routines: "Routines & Findings",
	feed: "Feed Triage",
	calendar: "Calendar",
	plugins: "Plugins & Things",
};

interface ToastState {
	text: string;
	tone: "info" | "error";
	actionLabel?: string;
	onAction?: () => void;
}

interface RootThingRow {
	readonly thing: ThingId;
	readonly kind: string;
	readonly name: string;
}

function severityBadgeClass(severity?: string): string {
	switch (severity) {
		case "crit":
		case "error":
			return styles.badgeCrit;
		case "warn":
		case "in_progress":
			return styles.badgeWarn;
		case "ok":
		case "done":
			return styles.badgeOk;
		case "running":
		case "info":
			return styles.badgeInfo;
		default:
			return "";
	}
}

function formatSchedule(schedule?: { kind: string; minutes?: number; time?: string; days?: string[] }): string {
	if (!schedule) return "manual";
	if (schedule.kind === "interval") return `every ${schedule.minutes ?? 60}m`;
	if (schedule.kind === "daily") return `daily ${schedule.time ?? ""}`.trim();
	if (schedule.kind === "weekly") return `weekly ${(schedule.days ?? []).join(",")} ${schedule.time ?? ""}`.trim();
	return "manual";
}

function formatEventTime(item: { allDay: boolean; start: string; end: string; isToday: boolean }): string {
	if (item.allDay) return item.isToday ? "Today · All day" : `${item.start} · All day`;
	const start = new Date(item.start);
	const end = new Date(item.end);
	if (Number.isNaN(start.getTime())) return item.start;
	const timeOpts: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
	const dayLabel = item.isToday
		? "Today"
		: start.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
	const range = `${start.toLocaleTimeString(undefined, timeOpts)}–${end.toLocaleTimeString(undefined, timeOpts)}`;
	return `${dayLabel} · ${range}`;
}

export function HqScreen({ workspace, thing, held }: ThingViewProps<typeof HqHubKind, readonly ["config"]>) {
	const links = useLinks();
	const hqAction = useAction(held);
	const rootThingsHold = useThings(workspace, ALL_THINGS_QUERY);

	const config = useMemo(() => normalizeHqConfig(held.data.config as Partial<HqConfig>), [held.data.config]);

	const [showConfig, setShowConfig] = useState(false);
	const [toast, setToast] = useState<ToastState | null>(null);
	const [sidecars, setSidecars] = useState<Record<string, RoutineSidecarSummary>>({});
	const sidecarSigRef = useRef<string>("");

	const rootRows: readonly RootThingRow[] = useMemo(() => {
		if (rootThingsHold.kind !== "ready") return [];
		return rootThingsHold.rows.map((row) => ({
			thing: row.thing,
			kind: row.kind,
			name: row.name,
		}));
	}, [rootThingsHold]);

	const taskListRows = useMemo(() => rootRows.filter((r) => r.kind === PeerTaskListKind.name), [rootRows]);
	const routinesRow = useMemo(() => rootRows.find((r) => r.kind === PeerRoutinesHubKind.name), [rootRows]);
	const feedRow = useMemo(() => rootRows.find((r) => r.kind === PeerFeedHubKind.name), [rootRows]);
	const calendarRow = useMemo(() => rootRows.find((r) => r.kind === PeerCalendarHubKind.name), [rootRows]);

	// Resolve active target task list (configured defaultTaskListId or first Tasks list in Root).
	const activeTaskListRow = useMemo(() => {
		if (config.defaultTaskListId) {
			const match = taskListRows.find((r) => r.thing === config.defaultTaskListId);
			if (match) return match;
		}
		return taskListRows[0];
	}, [config.defaultTaskListId, taskListRows]);

	// Live Chord holds for each active peer plugin.
	const tasksHold = useThing(
		PeerTaskListKind,
		workspace,
		activeTaskListRow ? (activeTaskListRow.thing as IdOf<typeof PeerTaskListKind>) : undefined,
		TASKS_READ,
	);
	const routinesHold = useThing(
		PeerRoutinesHubKind,
		workspace,
		routinesRow ? (routinesRow.thing as IdOf<typeof PeerRoutinesHubKind>) : undefined,
		DATA_READ,
	);
	const feedHold = useThing(
		PeerFeedHubKind,
		workspace,
		feedRow ? (feedRow.thing as IdOf<typeof PeerFeedHubKind>) : undefined,
		DATA_READ,
	);
	const calendarHold = useThing(
		PeerCalendarHubKind,
		workspace,
		calendarRow ? (calendarRow.thing as IdOf<typeof PeerCalendarHubKind>) : undefined,
		DATA_READ,
	);

	const tasksHeld = tasksHold.kind === "ready" ? tasksHold.held : undefined;
	const routinesHeld = routinesHold.kind === "ready" ? routinesHold.held : undefined;
	const feedHeld = feedHold.kind === "ready" ? feedHold.held : undefined;
	const calendarHeld = calendarHold.kind === "ready" ? calendarHold.held : undefined;

	const tasksAction = useAction(tasksHeld);
	const routinesAction = useAction(routinesHeld);
	const feedAction = useAction(feedHeld);
	const calendarAction = useAction(calendarHeld);

	const tasks: readonly PeerTask[] = tasksHeld ? tasksHeld.data.tasks : [];
	const routinesData = routinesHeld ? (routinesHeld.data.data as PeerRoutinesData | undefined) : undefined;
	const feedData = feedHeld ? (feedHeld.data.data as PeerFeedData | undefined) : undefined;
	const calendarData = calendarHeld ? (calendarHeld.data.data as PeerCalendarData | undefined) : undefined;

	// Fetch report.v1 JSON sidecars for routines whenever vaults change.
	const sidecarQuery = useMemo(() => {
		if (!routinesData?.routines || !routinesData.vaults) return [];
		const list: { routineId: string; dir: string; slug: string }[] = [];
		for (const routine of routinesData.routines) {
			const vault = routinesData.vaults[routine.id];
			const latest = vault?.reports?.[0];
			if (vault?.exists && latest?.slug) {
				list.push({ routineId: routine.id, dir: vault.dir, slug: latest.slug });
			}
		}
		return list;
	}, [routinesData]);

	const sidecarSig = useMemo(
		() => sidecarQuery.map((q) => `${q.routineId}:${q.slug}`).join("|"),
		[sidecarQuery],
	);

	const readSidecarsFn = held.can.read?.readRoutineSidecars;
	const loadSidecarsRef = useRef(hqAction.overlap);
	loadSidecarsRef.current = hqAction.overlap;

	useEffect(() => {
		if (!readSidecarsFn || sidecarQuery.length === 0) return;
		if (sidecarSigRef.current === sidecarSig) return;
		sidecarSigRef.current = sidecarSig;
		void loadSidecarsRef.current(async (ctx) => {
			const res = (await readSidecarsFn({ vaults: sidecarQuery }, ctx)) as HqActionResult<
				Record<string, RoutineSidecarSummary>
			>;
			if (res?.ok && res.data) {
				setSidecars(res.data);
			}
		});
	}, [readSidecarsFn, sidecarQuery, sidecarSig]);

	const openThing = (targetWorkspace: WorkspaceId, targetThing: ThingId) => {
		links.open({ kind: "thing", workspace: targetWorkspace, thing: targetThing }, { kind: "app", app: CodingApp });
	};

	const openSession = (sessionId: SessionId) => {
		links.open({ kind: "workspace", workspace: sessionId as unknown as WorkspaceId }, { kind: "app", app: CodingApp });
	};

	// --- Cross-plugin loop: Send any item (Routine / Feed / Calendar) -> Tasks Backlog (idempotent) ---
	const sendToTasks = async (payload: TaskLoopPayload): Promise<PeerTask | undefined> => {
		if (!tasksHeld?.can.write || !activeTaskListRow) {
			setToast({ text: "Tasks plugin is not writable or not active.", tone: "error" });
			return undefined;
		}
		const existing = findExistingTaskByMarker(tasks, payload.marker);
		if (existing) {
			setToast({
				text: `Already in ${activeTaskListRow.name}: "${existing.title}"`,
				tone: "info",
				actionLabel: "Open Tasks",
				onAction: () => openThing(workspace, activeTaskListRow.thing),
			});
			return existing;
		}
		const write = tasksHeld.can.write;
		let created: PeerTask | undefined;
		const res = await tasksAction.run(async (ctx) => {
			const out = await write.add({ title: payload.title, notes: payload.notes }, ctx);
			created = out.task;
		});
		if (res.kind === "done" && created) {
			setToast({
				text: `Sent to ${activeTaskListRow.name}: "${created.title}"`,
				tone: "info",
				actionLabel: "Open Tasks",
				onAction: () => openThing(workspace, activeTaskListRow.thing),
			});
		} else if (res.kind === "failed") {
			setToast({ text: `Failed to add task: ${res.error}`, tone: "error" });
		}
		return created;
	};

	// --- Cross-plugin loop: Start/Delegate any backlog task -> Agent Session ---
	const delegateTask = async (task: PeerTask) => {
		if (!tasksHeld?.can.write) {
			setToast({ text: "Cannot delegate task: Tasks list is read-only.", tone: "error" });
			return;
		}
		const write = tasksHeld.can.write;
		let sessionId: SessionId | undefined;
		const res = await tasksAction.run(async (ctx) => {
			const out = await write.delegate({ id: task.id, requestId: uuidv7() }, ctx);
			sessionId = out.session;
		});
		if (res.kind === "done" && sessionId) {
			const sid = sessionId;
			if (config.autoOpenSessionOnDelegate) {
				openSession(sid);
			} else {
				setToast({
					text: `Started agent session for "${task.title}"`,
					tone: "info",
					actionLabel: "Open session",
					onAction: () => openSession(sid),
				});
			}
		} else if (res.kind === "failed") {
			setToast({ text: `Failed to start task: ${res.error}`, tone: "error" });
		}
	};

	// --- Cross-plugin loop: Schedule a Task onto Calendar (next whole hour, 1h block) ---
	const scheduleTaskOnCalendar = async (task: PeerTask) => {
		if (!calendarHeld?.can.edit || !calendarRow) {
			setToast({ text: "Calendar plugin is not writable or not active.", tone: "error" });
			return;
		}
		const edit = calendarHeld.can.edit;
		const start = new Date();
		start.setMinutes(0, 0, 0);
		start.setHours(start.getHours() + 1);
		const end = new Date(start.getTime() + 3_600_000);
		const res = await calendarAction.run(async (ctx) => {
			await edit.addEvent(
				{
					title: task.title,
					description: task.notes ? `${task.notes}\n\nScheduled from HQ Tasks` : "Scheduled from HQ Tasks",
					allDay: false,
					start: start.toISOString(),
					end: end.toISOString(),
				},
				ctx,
			);
		});
		if (res.kind === "done") {
			setToast({
				text: `Scheduled "${task.title}" on Calendar (${start.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })})`,
				tone: "info",
				actionLabel: "Open Calendar",
				onAction: () => openThing(workspace, calendarRow.thing),
			});
		} else if (res.kind === "failed") {
			setToast({ text: `Failed to schedule on Calendar: ${res.error}`, tone: "error" });
		}
	};

	// --- Refresh All across active peers ---
	const handleRefreshAll = () => {
		if (routinesHeld?.can.edit) {
			const edit = routinesHeld.can.edit;
			void routinesAction.overlap((ctx) => edit.refreshVaults({}, ctx));
		}
		if (feedHeld?.can.edit) {
			const edit = feedHeld.can.edit;
			void feedAction.overlap((ctx) => edit.refresh({}, ctx));
		}
		if (calendarHeld?.can.edit) {
			const edit = calendarHeld.can.edit;
			void calendarAction.overlap((ctx) => edit.syncSources({}, ctx));
		}
		sidecarSigRef.current = "";
		setToast({ text: "Triggered refresh across Routines, Feed, and Calendar.", tone: "info" });
	};

	const saveConfig = async (next: HqConfig) => {
		if (!held.can.edit) return;
		const edit = held.can.edit;
		const res = await hqAction.run((ctx) => edit.saveConfig(next, ctx));
		if (res.kind === "done") {
			setToast({ text: "HQ configuration saved.", tone: "info" });
		} else if (res.kind === "failed") {
			setToast({ text: `Failed to save config: ${res.error}`, tone: "error" });
		}
	};

	const togglePinThing = async (target: RootThingRow) => {
		if (!held.can.edit) return;
		const edit = held.can.edit;
		const isPinned = config.pinnedThings.some((p) => p.thing === target.thing);
		const res = await hqAction.run((ctx) =>
			isPinned
				? edit.unpinThing({ thing: target.thing }, ctx)
				: edit.pinThing({ workspace, thing: target.thing, label: target.name }, ctx),
		);
		if (res.kind === "done") {
			setToast({ text: isPinned ? `Unpinned ${target.name}` : `Pinned ${target.name} to HQ`, tone: "info" });
		}
	};

	// KPI summaries
	const taskSummary = useMemo(() => summarizeTasks(tasks), [tasks]);
	const routineSummary = useMemo(() => summarizeRoutines(routinesData), [routinesData]);
	const feedSummary = useMemo(() => summarizeFeed(feedData), [feedData]);
	const upcomingEvents = useMemo(
		() => expandUpcomingCalendarEvents(calendarData, Date.now(), config.calendarDays),
		[calendarData, config.calendarDays],
	);
	const todayEventsCount = useMemo(() => upcomingEvents.filter((e) => e.isToday).length, [upcomingEvents]);

	const enabledModules = config.modules.filter((m) => m.enabled);
	const scrollToModule = (id: HqModuleId) => {
		document.getElementById(`hq-module-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
	};

	return (
		<div className={styles.screen} data-hq-screen="">
			<header className={styles.header}>
				<div className={styles.headerLeft}>
					<div className={styles.titleGroup}>
						<h1 className={styles.title}>HQ</h1>
						<span className={styles.subtitle}>Command Center</span>
					</div>
				</div>
				<div className={styles.headerRight}>
					<button
						className={styles.btn}
						onClick={handleRefreshAll}
						title="Refresh Routines vaults, Feed, and Calendar sources"
						type="button"
					>
						<RefreshIcon size={15} />
						Refresh all
					</button>
					{held.can.edit ? (
						<button
							className={`${styles.btn} ${showConfig ? styles.btnActive : ""}`}
							onClick={() => setShowConfig((v) => !v)}
							type="button"
						>
							<SettingsIcon size={15} />
							Configure
						</button>
					) : null}
				</div>
			</header>

			{toast ? (
				<div className={`${styles.toast} ${toast.tone === "error" ? styles.toastError : ""}`} role="status">
					<span>{toast.text}</span>
					<div className={styles.toastActions}>
						{toast.actionLabel && toast.onAction ? (
							<button className={styles.btn} onClick={toast.onAction} type="button">
								{toast.actionLabel}
							</button>
						) : null}
						<button
							aria-label="Dismiss"
							className={`${styles.btn} ${styles.btnGhost}`}
							onClick={() => setToast(null)}
							type="button"
						>
							<CloseIcon size={14} />
						</button>
					</div>
				</div>
			) : null}

			{hqAction.error ? <ErrorLine text={hqAction.error} /> : null}

			<div className={styles.body}>
				{/* Top KPI Command Strip */}
				<section aria-label="Overview" className={styles.kpiStrip}>
					<button className={styles.kpiCard} onClick={() => scrollToModule("tasks")} type="button">
						<div className={styles.kpiTop}>
							<span>Tasks Backlog</span>
							<TaskAltIcon size={15} />
						</div>
						<div className={styles.kpiValue}>{activeTaskListRow ? taskSummary.todo : "—"}</div>
						<div className={styles.kpiMeta}>
							<span>{taskSummary.inProgress} active</span>
							<span>·</span>
							<span>{taskSummary.done} done</span>
						</div>
					</button>

					<button className={styles.kpiCard} onClick={() => scrollToModule("routines")} type="button">
						<div className={styles.kpiTop}>
							<span>Routines</span>
							{routineSummary.errors > 0 ? (
								<span className={`${styles.badge} ${styles.badgeCrit}`}>{routineSummary.errors} err</span>
							) : routineSummary.running > 0 ? (
								<span className={`${styles.badge} ${styles.badgeInfo}`}>{routineSummary.running} running</span>
							) : null}
						</div>
						<div className={styles.kpiValue}>
							{routinesRow ? `${routineSummary.enabled}/${routineSummary.total}` : "—"}
						</div>
						<div className={styles.kpiMeta}>
							<span>enabled</span>
							<span>·</span>
							<span>{Object.keys(sidecars).length} reports</span>
						</div>
					</button>

					<button className={styles.kpiCard} onClick={() => scrollToModule("feed")} type="button">
						<div className={styles.kpiTop}>
							<span>Feed Signal</span>
							{feedSummary.unhealthySources > 0 ? (
								<span className={`${styles.badge} ${styles.badgeWarn}`}>{feedSummary.unhealthySources} warn</span>
							) : null}
						</div>
						<div className={styles.kpiValue}>{feedRow ? feedSummary.signal : "—"}</div>
						<div className={styles.kpiMeta}>
							<span>{feedSummary.saved} saved</span>
							<span>·</span>
							<span>{feedSummary.totalVisible} total</span>
						</div>
					</button>

					<button className={styles.kpiCard} onClick={() => scrollToModule("calendar")} type="button">
						<div className={styles.kpiTop}>
							<span>Calendar</span>
							<CalendarMonthIcon size={15} />
						</div>
						<div className={styles.kpiValue}>{calendarRow ? todayEventsCount : "—"}</div>
						<div className={styles.kpiMeta}>
							<span>today</span>
							<span>·</span>
							<span>
								{upcomingEvents.length} next {config.calendarDays}d
							</span>
						</div>
					</button>
				</section>

				{/* Pinned Things Quick-Launch Bar */}
				{config.pinnedThings.length > 0 ? (
					<section aria-label="Pinned things" className={styles.pinnedBar}>
						<span className={styles.pinnedLabel}>Pinned</span>
						{config.pinnedThings.map((pin) => {
							const live = rootRows.find((r) => r.thing === pin.thing);
							const label = live?.name ?? pin.label ?? pin.thing.slice(0, 8);
							return (
								<button
									className={styles.btn}
									key={pin.thing}
									onClick={() => openThing(pin.workspace as WorkspaceId, pin.thing as ThingId)}
									type="button"
								>
									<KeepIcon size={13} />
									{label}
								</button>
							);
						})}
					</section>
				) : null}

				{/* Inline Configuration Drawer */}
				{showConfig && held.can.edit ? (
					<ConfigPanel
						config={config}
						onClose={() => setShowConfig(false)}
						onSave={saveConfig}
						pending={hqAction.pending}
						taskListRows={taskListRows}
					/>
				) : null}

				{/* Main 2-Column Command Grid */}
				<div className={styles.grid}>
					{enabledModules.map((mod) => {
						switch (mod.id) {
							case "tasks":
								return (
									<TasksModule
										activeList={activeTaskListRow}
										canScheduleCalendar={Boolean(calendarHeld?.can.edit)}
										hold={tasksHold}
										key="tasks"
										onDelegate={delegateTask}
										onOpenList={() => activeTaskListRow && openThing(workspace, activeTaskListRow.thing)}
										onOpenSession={openSession}
										onScheduleCalendar={scheduleTaskOnCalendar}
										onSelectList={(id) => void saveConfig({ ...config, defaultTaskListId: id })}
										onToast={setToast}
										taskListRows={taskListRows}
										tasksAction={tasksAction}
									/>
								);
							case "routines":
								return (
									<RoutinesModule
										canSendToTasks={Boolean(tasksHeld?.can.write)}
										hold={routinesHold}
										key="routines"
										onDelegateTask={delegateTask}
										onOpenHub={() => routinesRow && openThing(workspace, routinesRow.thing)}
										onOpenThing={openThing}
										onSendToTasks={sendToTasks}
										onToast={setToast}
										routinesAction={routinesAction}
										sidecars={sidecars}
										tasks={tasks}
									/>
								);
							case "feed":
								return (
									<FeedModule
										canSendToTasks={Boolean(tasksHeld?.can.write)}
										defaultMode={config.feedMode}
										feedAction={feedAction}
										hold={feedHold}
										key="feed"
										onDelegateTask={delegateTask}
										onOpenHub={() => feedRow && openThing(workspace, feedRow.thing)}
										onSendToTasks={sendToTasks}
										onToast={setToast}
										tasks={tasks}
									/>
								);
							case "calendar":
								return (
									<CalendarModule
										calendarAction={calendarAction}
										canSendToTasks={Boolean(tasksHeld?.can.write)}
										hold={calendarHold}
										horizonDays={config.calendarDays}
										key="calendar"
										onDelegateTask={delegateTask}
										onOpenHub={() => calendarRow && openThing(workspace, calendarRow.thing)}
										onSendToTasks={sendToTasks}
										onToast={setToast}
										tasks={tasks}
										upcomingEvents={upcomingEvents}
									/>
								);
							case "plugins":
								return (
									<PluginsModule
										canEdit={Boolean(held.can.edit)}
										hqThingId={thing}
										key="plugins"
										onOpenThing={(t) => openThing(workspace, t)}
										onTogglePin={togglePinThing}
										pinnedIds={new Set(config.pinnedThings.map((p) => p.thing))}
										rootThingsHold={rootThingsHold}
									/>
								);
							default:
								return null;
						}
					})}
				</div>
			</div>
		</div>
	);
}

// --- Configuration Panel ---

function ConfigPanel({
	config,
	taskListRows,
	pending,
	onSave,
	onClose,
}: {
	readonly config: HqConfig;
	readonly taskListRows: readonly RootThingRow[];
	readonly pending: boolean;
	readonly onSave: (next: HqConfig) => Promise<void>;
	readonly onClose: () => void;
}) {
	const [draft, setDraft] = useState<HqConfig>(config);

	useEffect(() => {
		setDraft(config);
	}, [config]);

	const moveModule = (idx: number, dir: -1 | 1) => {
		const target = idx + dir;
		if (target < 0 || target >= draft.modules.length) return;
		const next = [...draft.modules];
		const [item] = next.splice(idx, 1);
		if (!item) return;
		next.splice(target, 0, item);
		setDraft({ ...draft, modules: next });
	};

	const toggleModule = (id: HqModuleId) => {
		setDraft({
			...draft,
			modules: draft.modules.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
		});
	};

	return (
		<section aria-label="HQ configuration" className={styles.configPanel}>
			<div className={styles.configHeader}>
				<h2 className={styles.configTitle}>Configure HQ</h2>
				<div className={styles.headerRight}>
					<button
						className={`${styles.btn} ${styles.btnPrimary}`}
						disabled={pending}
						onClick={() => void onSave(draft)}
						type="button"
					>
						<CheckIcon size={14} />
						Save
					</button>
					<button className={styles.btn} onClick={onClose} type="button">
						Close
					</button>
				</div>
			</div>

			<div className={styles.configGrid}>
				<div className={styles.configSection}>
					<span className={styles.configSectionTitle}>Modules & order</span>
					{draft.modules.map((mod, idx) => (
						<div className={styles.moduleRow} key={mod.id}>
							<label className={styles.moduleRowLeft}>
								<input checked={mod.enabled} onChange={() => toggleModule(mod.id)} type="checkbox" />
								<span>{MODULE_LABELS[mod.id]}</span>
							</label>
							<div className={styles.itemActions}>
								<button
									aria-label={`Move ${MODULE_LABELS[mod.id]} up`}
									className={`${styles.btn} ${styles.btnGhost}`}
									disabled={idx === 0}
									onClick={() => moveModule(idx, -1)}
									type="button"
								>
									<ArrowUpwardIcon size={13} />
								</button>
								<button
									aria-label={`Move ${MODULE_LABELS[mod.id]} down`}
									className={`${styles.btn} ${styles.btnGhost}`}
									disabled={idx === draft.modules.length - 1}
									onClick={() => moveModule(idx, 1)}
									type="button"
								>
									<ArrowDownwardIcon size={13} />
								</button>
							</div>
						</div>
					))}
				</div>

				<div className={styles.configSection}>
					<span className={styles.configSectionTitle}>Loops & preferences</span>

					<label className={styles.fieldRow}>
						<span className={styles.fieldLabel}>Target Tasks list (for "Send to Tasks")</span>
						<select
							className={styles.select}
							onChange={(e) =>
								setDraft({
									...draft,
									...(e.target.value ? { defaultTaskListId: e.target.value } : { defaultTaskListId: undefined }),
								})
							}
							value={draft.defaultTaskListId ?? ""}
						>
							<option value="">Auto (first Tasks list in Root)</option>
							{taskListRows.map((row) => (
								<option key={row.thing} value={row.thing}>
									{row.name}
								</option>
							))}
						</select>
					</label>

					<label className={styles.fieldRow}>
						<span className={styles.fieldLabel}>Default Feed filter</span>
						<select
							className={styles.select}
							onChange={(e) => setDraft({ ...draft, feedMode: e.target.value as HqFeedMode })}
							value={draft.feedMode}
						>
							<option value="signal">Signal &amp; Saved</option>
							<option value="saved">Saved only</option>
							<option value="all">All visible</option>
						</select>
					</label>

					<label className={styles.fieldRow}>
						<span className={styles.fieldLabel}>Calendar lookahead (days)</span>
						<input
							className={styles.input}
							max={30}
							min={1}
							onChange={(e) =>
								setDraft({ ...draft, calendarDays: Math.min(30, Math.max(1, Number(e.target.value) || 7)) })
							}
							type="number"
							value={draft.calendarDays}
						/>
					</label>

					<label className={styles.checkboxRow}>
						<input
							checked={draft.autoOpenSessionOnDelegate}
							onChange={(e) => setDraft({ ...draft, autoOpenSessionOnDelegate: e.target.checked })}
							type="checkbox"
						/>
						<span>Auto-open agent session when starting a task</span>
					</label>
				</div>
			</div>
		</section>
	);
}

// --- Tasks Module ---

function TasksModule({
	hold,
	activeList,
	taskListRows,
	tasksAction,
	canScheduleCalendar,
	onSelectList,
	onOpenList,
	onOpenSession,
	onDelegate,
	onScheduleCalendar,
	onToast,
}: {
	readonly hold: ReturnType<typeof useThing<typeof PeerTaskListKind, typeof TASKS_READ>>;
	readonly activeList: RootThingRow | undefined;
	readonly taskListRows: readonly RootThingRow[];
	readonly tasksAction: ReturnType<typeof useAction>;
	readonly canScheduleCalendar: boolean;
	readonly onSelectList: (id: string) => void;
	readonly onOpenList: () => void;
	readonly onOpenSession: (sessionId: SessionId) => void;
	readonly onDelegate: (task: PeerTask) => Promise<void>;
	readonly onScheduleCalendar: (task: PeerTask) => Promise<void>;
	readonly onToast: (toast: ToastState) => void;
}) {
	const [filter, setFilter] = useState<PeerTaskStatus | "all">("todo");
	const [newTitle, setNewTitle] = useState("");

	const renderBody = () => {
		if (!activeList) return <div className={styles.empty}>Tasks plugin not found in Root.</div>;
		switch (hold.kind) {
			case "loading":
				return <div className={styles.empty}>Loading tasks…</div>;
			case "unavailable":
				return <NotAvailable />;
			case "failed":
				return <ErrorLine text={hold.error} />;
			case "ready": {
				const { held } = hold;
				const tasks = held.data.tasks;
				const write = held.can.write;
				const visible = filter === "all" ? tasks : tasks.filter((t) => t.status === filter);

				const handleQuickAdd = async (e: FormEvent) => {
					e.preventDefault();
					const trimmed = newTitle.trim();
					if (!trimmed || !write) return;
					const res = await tasksAction.run((ctx) => write.add({ title: trimmed }, ctx));
					if (res.kind === "done") {
						setNewTitle("");
						onToast({ text: `Added "${trimmed}" to Backlog`, tone: "info" });
					}
				};

				const cycleStatus = async (task: PeerTask) => {
					if (!write) return;
					const nextStatus: PeerTaskStatus =
						task.status === "todo" ? "in_progress" : task.status === "in_progress" ? "done" : "todo";
					await tasksAction.run((ctx) => write.update({ id: task.id, status: nextStatus }, ctx));
				};

				return (
					<>
						{write ? (
							<form className={styles.quickForm} onSubmit={(e) => void handleQuickAdd(e)}>
								<input
									className={`${styles.input} ${styles.quickInput}`}
									onChange={(e) => setNewTitle(e.target.value)}
									placeholder="Quick add backlog task…"
									value={newTitle}
								/>
								<button
									className={`${styles.btn} ${styles.btnPrimary}`}
									disabled={tasksAction.pending || !newTitle.trim()}
									type="submit"
								>
									<AddIcon size={14} />
									Add
								</button>
							</form>
						) : null}

						<div className={styles.filterRow}>
							<div className={styles.filterTabs}>
								{(
									[
										["todo", "Backlog"],
										["in_progress", "Active"],
										["done", "Done"],
										["all", "All"],
									] as const
								).map(([key, label]) => (
									<button
										className={`${styles.btn} ${filter === key ? styles.btnActive : ""}`}
										key={key}
										onClick={() => setFilter(key)}
										type="button"
									>
										{label}
									</button>
								))}
							</div>
							{taskListRows.length > 1 ? (
								<select
									aria-label="Task list"
									className={styles.select}
									onChange={(e) => onSelectList(e.target.value)}
									value={activeList.thing}
								>
									{taskListRows.map((row) => (
										<option key={row.thing} value={row.thing}>
											{row.name}
										</option>
									))}
								</select>
							) : null}
						</div>

						{tasksAction.error ? <ErrorLine text={tasksAction.error} /> : null}

						{visible.length === 0 ? (
							<div className={styles.empty}>No tasks in this view.</div>
						) : (
							<div className={styles.itemList}>
								{visible.map((task) => (
									<div className={styles.itemRow} key={task.id}>
										<div className={styles.itemTop}>
											<div className={styles.itemMain}>
												<span className={styles.itemTitle}>{task.title}</span>
												<div className={styles.itemMeta}>
													<span className={`${styles.badge} ${severityBadgeClass(task.status)}`}>
														{task.status === "todo"
															? "Backlog"
															: task.status === "in_progress"
																? "In progress"
																: "Done"}
													</span>
													{task.assignee ? <span>@{task.assignee}</span> : null}
													{task.sessionId ? (
														<button
															className={`${styles.btn} ${styles.btnGhost}`}
															onClick={() => onOpenSession(task.sessionId as SessionId)}
															type="button"
														>
															<SmartToyIcon size={13} />
															Open session
														</button>
													) : null}
												</div>
											</div>
											<div className={styles.itemActions}>
												{write && task.status !== "done" ? (
													<button
														className={`${styles.btn} ${styles.btnPrimary}`}
														disabled={tasksAction.pending}
														onClick={() => void onDelegate(task)}
														title="Start / delegate this task to an agent session"
														type="button"
													>
														<SmartToyIcon size={13} />
														Start
													</button>
												) : null}
												{canScheduleCalendar && task.status !== "done" ? (
													<button
														className={styles.btn}
														onClick={() => void onScheduleCalendar(task)}
														title="Schedule 1h focus block on Calendar"
														type="button"
													>
														+ Cal
													</button>
												) : null}
												{write ? (
													<button
														className={styles.btn}
														disabled={tasksAction.pending}
														onClick={() => void cycleStatus(task)}
														title="Advance status"
														type="button"
													>
														{task.status === "todo" ? "Active" : task.status === "in_progress" ? "Done" : "Reopen"}
													</button>
												) : null}
											</div>
										</div>
									</div>
								))}
							</div>
						)}
					</>
				);
			}
		}
	};

	return (
		<section className={styles.card} id="hq-module-tasks">
			<div className={styles.cardHeader}>
				<div className={styles.cardTitleGroup}>
					<TaskAltIcon size={16} />
					<h2 className={styles.cardTitle}>{activeList?.name ?? "Tasks Backlog"}</h2>
				</div>
				<div className={styles.cardActions}>
					{activeList ? (
						<button className={styles.btn} onClick={onOpenList} type="button">
							<OpenInNewIcon size={13} />
							Open
						</button>
					) : null}
				</div>
			</div>
			<div className={styles.cardBody}>{renderBody()}</div>
		</section>
	);
}

// --- Routines & Findings Module ---

function RoutinesModule({
	hold,
	routinesAction,
	sidecars,
	tasks,
	canSendToTasks,
	onOpenHub,
	onOpenThing,
	onSendToTasks,
	onDelegateTask,
	onToast,
}: {
	readonly hold: ReturnType<typeof useThing<typeof PeerRoutinesHubKind, typeof DATA_READ>>;
	readonly routinesAction: ReturnType<typeof useAction>;
	readonly sidecars: Record<string, RoutineSidecarSummary>;
	readonly tasks: readonly PeerTask[];
	readonly canSendToTasks: boolean;
	readonly onOpenHub: () => void;
	readonly onOpenThing: (workspace: WorkspaceId, thing: ThingId) => void;
	readonly onSendToTasks: (payload: TaskLoopPayload) => Promise<PeerTask | undefined>;
	readonly onDelegateTask: (task: PeerTask) => Promise<void>;
	readonly onToast: (toast: ToastState) => void;
}) {
	const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

	const toggleExpand = (id: string) => {
		setExpandedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const renderBody = () => {
		switch (hold.kind) {
			case "loading":
				return <div className={styles.empty}>Loading routines…</div>;
			case "unavailable":
				return <NotAvailable />;
			case "failed":
				return <ErrorLine text={hold.error} />;
			case "ready": {
				const { held } = hold;
				const data = held.data.data as PeerRoutinesData | undefined;
				const edit = held.can.edit;
				const routines = data?.routines ?? [];
				const runs = data?.runs ?? [];
				const vaults = data?.vaults ?? {};

				const latestByRoutine = new Map<string, (typeof runs)[number]>();
				for (const run of runs) {
					const prev = latestByRoutine.get(run.routineId);
					if (!prev || run.startedAt > prev.startedAt) latestByRoutine.set(run.routineId, run);
				}

				if (routines.length === 0) return <div className={styles.empty}>No routines configured.</div>;

				return (
					<div className={styles.itemList}>
						{routinesAction.error ? <ErrorLine text={routinesAction.error} /> : null}
						{routines.map((routine) => {
							const latestRun = latestByRoutine.get(routine.id);
							const vault = vaults[routine.id];
							const latestReport = vault?.reports?.[0];
							const sidecar = sidecars[routine.id];
							const isExpanded = expandedIds.has(routine.id);
							const isRunning = latestRun?.status === "running";

							const runErrPayload =
								latestRun?.status === "error"
									? buildRoutineTaskPayload({
											routineId: routine.id,
											routineTitle: routine.title,
											slug: latestRun.id,
											sourceKey: "run-error",
											title: `Fix routine error: ${routine.title}`,
											severity: "crit",
											detail: latestRun.error ?? latestRun.summary,
										})
									: null;
							const existingRunTask = runErrPayload ? findExistingTaskByMarker(tasks, runErrPayload.marker) : undefined;

							return (
								<div className={styles.itemRow} key={routine.id}>
									<div className={styles.itemTop}>
										<div className={styles.itemMain}>
											<span className={styles.itemTitle}>{routine.title}</span>
											<div className={styles.itemMeta}>
												<span className={styles.badge}>{formatSchedule(routine.schedule)}</span>
												{latestRun ? (
													<span className={`${styles.badge} ${severityBadgeClass(latestRun.status)}`}>
														{latestRun.status}
													</span>
												) : null}
												{sidecar ? (
													<span className={`${styles.badge} ${severityBadgeClass(sidecar.severity)}`}>
														{sidecar.severity.toUpperCase()}
													</span>
												) : null}
												{sidecar?.kpis.slice(0, 2).map((kpi) => (
													<span className={styles.badge} key={kpi.label}>
														{kpi.label}: {kpi.value}
													</span>
												))}
											</div>
										</div>
										<div className={styles.itemActions}>
											{edit ? (
												<button
													className={styles.btn}
													disabled={routinesAction.pending}
													onClick={() =>
														void routinesAction.run((ctx) =>
															edit.setEnabled({ id: routine.id, enabled: !routine.enabled }, ctx),
														)
													}
													title={routine.enabled ? "Pause routine" : "Enable routine"}
													type="button"
												>
													{routine.enabled ? "On" : "Off"}
												</button>
											) : null}
											{edit && isRunning && latestRun ? (
												<button
													className={styles.btn}
													disabled={routinesAction.pending}
													onClick={() =>
														void routinesAction.run((ctx) => edit.stopRun({ runId: latestRun.id }, ctx))
													}
													type="button"
												>
													<StopCircleIcon size={13} />
													Stop
												</button>
											) : edit ? (
												<button
													className={styles.btn}
													disabled={routinesAction.pending}
													onClick={() =>
														void routinesAction.run(async (ctx) => {
															await edit.runNow({ id: routine.id }, ctx);
															onToast({ text: `Triggered routine "${routine.title}"`, tone: "info" });
														})
													}
													type="button"
												>
													Run
												</button>
											) : null}
											{edit && latestReport ? (
												<button
													className={styles.btn}
													disabled={routinesAction.pending}
													onClick={() =>
														void routinesAction.run(async (ctx) => {
															const filename = latestReport.mdName ?? latestReport.htmlName ?? `${latestReport.slug}.md`;
															const out = (await edit.openReport(
																{ routineId: routine.id, slug: latestReport.slug, filename },
																ctx,
															)) as { ok?: boolean; workspace?: string; thing?: string; error?: string };
															if (out?.ok && out.workspace && out.thing) {
																onOpenThing(out.workspace as WorkspaceId, out.thing as ThingId);
															} else if (out?.error) {
																onToast({ text: out.error, tone: "error" });
															}
														})
													}
													type="button"
												>
													Report
												</button>
											) : null}
											{sidecar && sidecar.sections.length > 0 ? (
												<button
													className={styles.btn}
													onClick={() => toggleExpand(routine.id)}
													type="button"
												>
													Findings ({sidecar.sections.length})
												</button>
											) : null}
										</div>
									</div>

									{/* Failed run -> Send to Tasks loop */}
									{runErrPayload && canSendToTasks ? (
										<div className={styles.findingsBox}>
											<div className={styles.findingRow}>
												<span className={styles.findingTitle}>
													Run error: {latestRun?.error ?? latestRun?.summary ?? "Routine failed"}
												</span>
												{existingRunTask ? (
													<div className={styles.itemActions}>
														<span className={`${styles.badge} ${styles.badgeOk}`}>In Tasks</span>
														{existingRunTask.status !== "done" ? (
															<button
																className={`${styles.btn} ${styles.btnPrimary}`}
																onClick={() => void onDelegateTask(existingRunTask)}
																type="button"
															>
																Start
															</button>
														) : null}
													</div>
												) : (
													<button
														className={styles.btn}
														onClick={() => void onSendToTasks(runErrPayload)}
														type="button"
													>
														+ Task
													</button>
												)}
											</div>
										</div>
									) : null}

									{/* Expandable report.v1 findings -> Send to Tasks loop */}
									{isExpanded && sidecar && sidecar.sections.length > 0 ? (
										<div className={styles.findingsBox}>
											{sidecar.sections.slice(0, 8).map((sec) => {
												const payload = buildRoutineTaskPayload({
													routineId: routine.id,
													routineTitle: routine.title,
													slug: sidecar.slug,
													sourceKey: sec.id,
													title: sec.title,
													severity: sec.severity,
													detail: sec.meta,
													url: sec.url,
												});
												const existing = findExistingTaskByMarker(tasks, payload.marker);
												return (
													<div className={styles.findingRow} key={sec.id}>
														{sec.severity ? (
															<span className={`${styles.badge} ${severityBadgeClass(sec.severity)}`}>
																{sec.severity}
															</span>
														) : null}
														<span className={styles.findingTitle} title={sec.title}>
															{sec.title}
														</span>
														{canSendToTasks ? (
															existing ? (
																<div className={styles.itemActions}>
																	<span className={`${styles.badge} ${styles.badgeOk}`}>In Tasks</span>
																	{existing.status !== "done" ? (
																		<button
																			className={`${styles.btn} ${styles.btnPrimary}`}
																			onClick={() => void onDelegateTask(existing)}
																			type="button"
																		>
																			Start
																		</button>
																	) : null}
																</div>
															) : (
																<button
																	className={styles.btn}
																	onClick={() => void onSendToTasks(payload)}
																	type="button"
																>
																	+ Task
																</button>
															)
														) : null}
													</div>
												);
											})}
										</div>
									) : null}
								</div>
							);
						})}
					</div>
				);
			}
		}
	};

	const edit = hold.kind === "ready" ? hold.held.can.edit : undefined;

	return (
		<section className={styles.card} id="hq-module-routines">
			<div className={styles.cardHeader}>
				<div className={styles.cardTitleGroup}>
					<h2 className={styles.cardTitle}>Routines &amp; Findings</h2>
				</div>
				<div className={styles.cardActions}>
					{edit ? (
						<button
							className={styles.btn}
							disabled={routinesAction.pending}
							onClick={() => void routinesAction.run((ctx) => edit.refreshVaults({}, ctx))}
							type="button"
						>
							<RefreshIcon size={13} />
							Vaults
						</button>
					) : null}
					{hold.kind === "ready" ? (
						<button className={styles.btn} onClick={onOpenHub} type="button">
							<OpenInNewIcon size={13} />
							Open
						</button>
					) : null}
				</div>
			</div>
			<div className={styles.cardBody}>{renderBody()}</div>
		</section>
	);
}

// --- Feed Triage Module ---

function FeedModule({
	hold,
	feedAction,
	defaultMode,
	tasks,
	canSendToTasks,
	onOpenHub,
	onSendToTasks,
	onDelegateTask,
	onToast,
}: {
	readonly hold: ReturnType<typeof useThing<typeof PeerFeedHubKind, typeof DATA_READ>>;
	readonly feedAction: ReturnType<typeof useAction>;
	readonly defaultMode: HqFeedMode;
	readonly tasks: readonly PeerTask[];
	readonly canSendToTasks: boolean;
	readonly onOpenHub: () => void;
	readonly onSendToTasks: (payload: TaskLoopPayload) => Promise<PeerTask | undefined>;
	readonly onDelegateTask: (task: PeerTask) => Promise<void>;
	readonly onToast: (toast: ToastState) => void;
}) {
	const [mode, setMode] = useState<HqFeedMode>(defaultMode);

	useEffect(() => {
		setMode(defaultMode);
	}, [defaultMode]);

	const renderBody = () => {
		switch (hold.kind) {
			case "loading":
				return <div className={styles.empty}>Loading feed…</div>;
			case "unavailable":
				return <NotAvailable />;
			case "failed":
				return <ErrorLine text={hold.error} />;
			case "ready": {
				const { held } = hold;
				const data = held.data.data as PeerFeedData | undefined;
				const edit = held.can.edit;
				const items = selectFeedItems(data, mode).slice(0, 12);
				const states = data?.states ?? {};

				return (
					<>
						<div className={styles.filterRow}>
							<div className={styles.filterTabs}>
								{(
									[
										["signal", "Signal"],
										["saved", "Saved"],
										["all", "All"],
									] as const
								).map(([key, label]) => (
									<button
										className={`${styles.btn} ${mode === key ? styles.btnActive : ""}`}
										key={key}
										onClick={() => setMode(key)}
										type="button"
									>
										{label}
									</button>
								))}
							</div>
							{data?.snapshot?.refreshing ? <span className={styles.badge}>Refreshing…</span> : null}
						</div>

						{feedAction.error ? <ErrorLine text={feedAction.error} /> : null}

						{items.length === 0 ? (
							<div className={styles.empty}>No feed items in this view.</div>
						) : (
							<div className={styles.itemList}>
								{items.map((item) => {
									const st = states[item.id];
									const payload = buildFeedTaskPayload(item);
									const existing = findExistingTaskByMarker(tasks, payload.marker);
									return (
										<div className={styles.itemRow} key={item.id}>
											<div className={styles.itemTop}>
												<div className={styles.itemMain}>
													{item.url ? (
														<a
															className={styles.itemTitleLink}
															href={item.url}
															rel="noreferrer"
															target="_blank"
														>
															{item.title}
														</a>
													) : (
														<span className={styles.itemTitle}>{item.title}</span>
													)}
													<div className={styles.itemMeta}>
														<span>{item.source}</span>
														{item.verdict ? <span className={styles.badge}>{item.verdict}</span> : null}
														{item.jevScore !== undefined ? (
															<span className={styles.badge}>{item.jevScore.toFixed(1)}</span>
														) : null}
													</div>
												</div>
												<div className={styles.itemActions}>
													{edit ? (
														<button
															className={`${styles.btn} ${st?.saved ? styles.btnActive : ""}`}
															disabled={feedAction.pending}
															onClick={() =>
																void feedAction.run((ctx) =>
																	edit.applyAction({ itemId: item.id, action: "toggle_save" }, ctx),
																)
															}
															type="button"
														>
															{st?.saved ? "Saved" : "Save"}
														</button>
													) : null}
													{canSendToTasks ? (
														existing ? (
															<button
																className={`${styles.btn} ${styles.btnPrimary}`}
																onClick={() => void onDelegateTask(existing)}
																title="Already in Tasks — click to Start"
																type="button"
															>
																Start
															</button>
														) : (
															<button
																className={styles.btn}
																onClick={() => void onSendToTasks(payload)}
																title="Send to Tasks backlog"
																type="button"
															>
																+ Task
															</button>
														)
													) : null}
													{edit ? (
														<button
															aria-label="Hide item"
															className={`${styles.btn} ${styles.btnGhost}`}
															disabled={feedAction.pending}
															onClick={() =>
																void feedAction.run(async (ctx) => {
																	await edit.applyAction({ itemId: item.id, action: "hide" }, ctx);
																	onToast({ text: "Hidden feed item", tone: "info" });
																})
															}
															type="button"
														>
															<CloseIcon size={13} />
														</button>
													) : null}
												</div>
											</div>
										</div>
									);
								})}
							</div>
						)}
					</>
				);
			}
		}
	};

	const edit = hold.kind === "ready" ? hold.held.can.edit : undefined;

	return (
		<section className={styles.card} id="hq-module-feed">
			<div className={styles.cardHeader}>
				<div className={styles.cardTitleGroup}>
					<h2 className={styles.cardTitle}>Feed Triage</h2>
				</div>
				<div className={styles.cardActions}>
					{edit ? (
						<button
							className={styles.btn}
							disabled={feedAction.pending}
							onClick={() => void feedAction.run((ctx) => edit.refresh({}, ctx))}
							type="button"
						>
							<RefreshIcon size={13} />
							Refresh
						</button>
					) : null}
					{hold.kind === "ready" ? (
						<button className={styles.btn} onClick={onOpenHub} type="button">
							<OpenInNewIcon size={13} />
							Open
						</button>
					) : null}
				</div>
			</div>
			<div className={styles.cardBody}>{renderBody()}</div>
		</section>
	);
}

// --- Calendar Module ---

function CalendarModule({
	hold,
	calendarAction,
	horizonDays,
	upcomingEvents,
	tasks,
	canSendToTasks,
	onOpenHub,
	onSendToTasks,
	onDelegateTask,
	onToast,
}: {
	readonly hold: ReturnType<typeof useThing<typeof PeerCalendarHubKind, typeof DATA_READ>>;
	readonly calendarAction: ReturnType<typeof useAction>;
	readonly horizonDays: number;
	readonly upcomingEvents: ReturnType<typeof expandUpcomingCalendarEvents>;
	readonly tasks: readonly PeerTask[];
	readonly canSendToTasks: boolean;
	readonly onOpenHub: () => void;
	readonly onSendToTasks: (payload: TaskLoopPayload) => Promise<PeerTask | undefined>;
	readonly onDelegateTask: (task: PeerTask) => Promise<void>;
	readonly onToast: (toast: ToastState) => void;
}) {
	const [quickTitle, setQuickTitle] = useState("");

	const renderBody = () => {
		switch (hold.kind) {
			case "loading":
				return <div className={styles.empty}>Loading calendar…</div>;
			case "unavailable":
				return <NotAvailable />;
			case "failed":
				return <ErrorLine text={hold.error} />;
			case "ready": {
				const edit = hold.held.can.edit;
				const handleQuickAdd = async (e: FormEvent) => {
					e.preventDefault();
					const trimmed = quickTitle.trim();
					if (!trimmed || !edit) return;
					const start = new Date();
					start.setMinutes(0, 0, 0);
					start.setHours(start.getHours() + 1);
					const end = new Date(start.getTime() + 3_600_000);
					const res = await calendarAction.run((ctx) =>
						edit.addEvent(
							{
								title: trimmed,
								allDay: false,
								start: start.toISOString(),
								end: end.toISOString(),
							},
							ctx,
						),
					);
					if (res.kind === "done") {
						setQuickTitle("");
						onToast({ text: `Added "${trimmed}" to Calendar`, tone: "info" });
					}
				};

				return (
					<>
						{edit ? (
							<form className={styles.quickForm} onSubmit={(e) => void handleQuickAdd(e)}>
								<input
									className={`${styles.input} ${styles.quickInput}`}
									onChange={(e) => setQuickTitle(e.target.value)}
									placeholder="Quick add 1h event today…"
									value={quickTitle}
								/>
								<button
									className={`${styles.btn} ${styles.btnPrimary}`}
									disabled={calendarAction.pending || !quickTitle.trim()}
									type="submit"
								>
									<AddIcon size={14} />
									Add
								</button>
							</form>
						) : null}

						{calendarAction.error ? <ErrorLine text={calendarAction.error} /> : null}

						{upcomingEvents.length === 0 ? (
							<div className={styles.empty}>No events in the next {horizonDays} days.</div>
						) : (
							<div className={styles.itemList}>
								{upcomingEvents.slice(0, 12).map((ev) => {
									const payload = buildCalendarTaskPayload({
										eventId: ev.eventId,
										title: ev.title,
										start: formatEventTime(ev),
										location: ev.location,
										description: ev.description,
									});
									const existing = findExistingTaskByMarker(tasks, payload.marker);
									return (
										<div className={styles.itemRow} key={ev.occurrenceId}>
											<div className={styles.itemTop}>
												<div className={styles.itemMain}>
													<div className={styles.itemMeta}>
														<span className={styles.colorDot} style={{ background: ev.color }} />
														<span className={styles.itemTitle}>{ev.title}</span>
													</div>
													<div className={styles.itemMeta}>
														<span>{formatEventTime(ev)}</span>
														{ev.location ? <span>· {ev.location}</span> : null}
													</div>
												</div>
												<div className={styles.itemActions}>
													{canSendToTasks ? (
														existing ? (
															<button
																className={`${styles.btn} ${styles.btnPrimary}`}
																onClick={() => void onDelegateTask(existing)}
																type="button"
															>
																Start
															</button>
														) : (
															<button
																className={styles.btn}
																onClick={() => void onSendToTasks(payload)}
																title="Create prep task in Tasks backlog"
																type="button"
															>
																+ Task
															</button>
														)
													) : null}
												</div>
											</div>
										</div>
									);
								})}
							</div>
						)}
					</>
				);
			}
		}
	};

	const edit = hold.kind === "ready" ? hold.held.can.edit : undefined;

	return (
		<section className={styles.card} id="hq-module-calendar">
			<div className={styles.cardHeader}>
				<div className={styles.cardTitleGroup}>
					<CalendarMonthIcon size={16} />
					<h2 className={styles.cardTitle}>Calendar (next {horizonDays}d)</h2>
				</div>
				<div className={styles.cardActions}>
					{edit ? (
						<button
							className={styles.btn}
							disabled={calendarAction.pending}
							onClick={() => void calendarAction.run((ctx) => edit.syncSources({}, ctx))}
							type="button"
						>
							<RefreshIcon size={13} />
							Sync
						</button>
					) : null}
					{hold.kind === "ready" ? (
						<button className={styles.btn} onClick={onOpenHub} type="button">
							<OpenInNewIcon size={13} />
							Open
						</button>
					) : null}
				</div>
			</div>
			<div className={styles.cardBody}>{renderBody()}</div>
		</section>
	);
}

// --- Plugins & Things Directory Module ---

function PluginsModule({
	rootThingsHold,
	hqThingId,
	pinnedIds,
	canEdit,
	onOpenThing,
	onTogglePin,
}: {
	readonly rootThingsHold: ReturnType<typeof useThings>;
	readonly hqThingId: ThingId;
	readonly pinnedIds: ReadonlySet<string>;
	readonly canEdit: boolean;
	readonly onOpenThing: (thing: ThingId) => void;
	readonly onTogglePin: (row: RootThingRow) => Promise<void>;
}) {
	const [query, setQuery] = useState("");

	const renderBody = () => {
		switch (rootThingsHold.kind) {
			case "loading":
				return <div className={styles.empty}>Discovering Root things…</div>;
			case "unavailable":
				return <NotAvailable />;
			case "failed":
				return <ErrorLine text={rootThingsHold.error} />;
			case "ready": {
				const q = query.trim().toLowerCase();
				const rows = rootThingsHold.rows
					.filter((r) => r.thing !== hqThingId)
					.filter((r) => !q || r.name.toLowerCase().includes(q) || r.kind.toLowerCase().includes(q));

				return (
					<>
						<input
							className={styles.input}
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Filter plugins & things in Root…"
							value={query}
						/>
						{rows.length === 0 ? (
							<div className={styles.empty}>No matching things.</div>
						) : (
							<div className={styles.pluginGrid}>
								{rows.map((row) => {
									const pinned = pinnedIds.has(row.thing);
									return (
										<div className={styles.pluginChip} key={row.thing}>
											<button
												className={`${styles.btn} ${styles.btnGhost} ${styles.pluginChipName}`}
												onClick={() => onOpenThing(row.thing)}
												title={`${row.name} (${row.kind})`}
												type="button"
											>
												{row.name}
											</button>
											{canEdit ? (
												<button
													aria-label={pinned ? `Unpin ${row.name}` : `Pin ${row.name}`}
													className={`${styles.btn} ${styles.btnGhost}`}
													onClick={() =>
														void onTogglePin({ thing: row.thing, kind: row.kind, name: row.name })
													}
													title={pinned ? "Unpin from HQ" : "Pin to HQ quick bar"}
													type="button"
												>
													{pinned ? <KeepOffIcon size={13} /> : <KeepIcon size={13} />}
												</button>
											) : null}
										</div>
									);
								})}
							</div>
						)}
					</>
				);
			}
		}
	};

	return (
		<section className={styles.card} id="hq-module-plugins">
			<div className={styles.cardHeader}>
				<div className={styles.cardTitleGroup}>
					<h2 className={styles.cardTitle}>Plugins &amp; Things</h2>
				</div>
			</div>
			<div className={styles.cardBody}>{renderBody()}</div>
		</section>
	);
}
