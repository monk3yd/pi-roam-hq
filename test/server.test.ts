// Server integration tests for monk3yd.hq: config persistence, pinning/unpinning,
// routine sidecar reading (including path traversal rejection), and viewer vs participant permissions.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { type HqActionResult, type HqConfig, HqHubKind, type RoutineSidecarSummary } from "../contract.ts";
import { hqPlugin } from "../plugin.ts";
import hqServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof HqHubKind>;
beforeEach(async () => {
	k = await kindServer({ name: hqPlugin.name, root: ROOT, server: hqServer }, HqHubKind, context);
});
afterEach(() => k.close());

it("saves config and pins/unpins things for a Participant", async () => {
	const ann = await k.person("Ann");
	const hub = await k.thingIn(k.pi);
	await k.role(k.pi, hub, { kind: "person", person: ann.person }, "participant");

	await k.holding(ann, k.pi, hub, async (ref, ctx) => {
		const saveRes = (await ref.saveConfig!(
			{ feedMode: "saved", calendarDays: 14, autoOpenSessionOnDelegate: true },
			ctx,
		)) as HqActionResult<HqConfig>;
		assert.equal(saveRes.ok, true);
		assert.equal(saveRes.data?.feedMode, "saved");
		assert.equal(saveRes.data?.calendarDays, 14);
		assert.equal(saveRes.data?.autoOpenSessionOnDelegate, true);

		const pinRes = (await ref.pinThing!(
			{ workspace: "ws-root", thing: "th-notes", label: "Project Notes" },
			ctx,
		)) as HqActionResult<HqConfig>;
		assert.equal(pinRes.ok, true);
		assert.equal(pinRes.data?.pinnedThings.length, 1);

		await until(
			ref.config!,
			(raw) => (raw as HqConfig)?.pinnedThings?.length === 1 && (raw as HqConfig)?.feedMode === "saved",
			within("updated HQ config", ctx),
		);

		const unpinRes = (await ref.unpinThing!({ thing: "th-notes" }, ctx)) as HqActionResult<HqConfig>;
		assert.equal(unpinRes.ok, true);
		assert.equal(unpinRes.data?.pinnedThings.length, 0);
	});
});

it("reads valid report.v1 routine sidecars and ignores unsafe slugs", async () => {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-hq-sidecar-"));
	try {
		await fs.writeFile(
			path.join(tmpDir, "2026-12-24.report.json"),
			JSON.stringify({
				schema: "report.v1",
				job: "techlead-daily",
				slug: "2026-12-24",
				title: "Techlead Daily",
				severity: "warn",
				kpis: [{ label: "Open PRs", value: "4", tone: "warn" }],
				sections: [{ id: "pr-1", title: "Review PR #42", severity: "warn" }],
			}),
		);

		const ann = await k.person("Ann");
		const hub = await k.thingIn(k.pi);
		await k.role(k.pi, hub, { kind: "person", person: ann.person }, "viewer");

		await k.holding(ann, k.pi, hub, async (ref, ctx) => {
			assert.equal(ref.saveConfig, undefined);
			const res = (await ref.readRoutineSidecars!(
				{
					vaults: [
						{ routineId: "techlead-daily", dir: tmpDir, slug: "2026-12-24" },
						{ routineId: "evil", dir: tmpDir, slug: "../etc/passwd" },
					],
				},
				ctx,
			)) as HqActionResult<Record<string, RoutineSidecarSummary>>;

			assert.equal(res.ok, true);
			assert.equal(res.data?.["techlead-daily"]?.severity, "warn");
			assert.equal(res.data?.["techlead-daily"]?.sections[0]?.title, "Review PR #42");
			assert.equal(res.data?.evil, undefined);
		});
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});
