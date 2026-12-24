// Web facet for monk3yd.hq: registers the HQ Hub view, the "HQ" button at the top of the Coding sidebar,
// hides the duplicate root row, and enables @HQ mentions.

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { AppsIcon, thingPage, useLinks, useMessages, useThings } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { HqHubKind, HqHubView } from "./contract.ts";
import styles from "./hq.module.css";
import { HqScreen } from "./hq-view.tsx";
import { messages } from "./messages.ts";
import { hqPlugin } from "./plugin.ts";

const HUB_QUERY = { kind: HqHubKind } as const;
const CONFIG_READ = ["config"] as const;

export default defineFacet((_host, self) => {
	thingPage(self, HqHubKind, {
		title: messages.message("kindTitle"),
		icon: AppsIcon,
		views: [
			{
				id: HqHubView,
				title: messages.message("view"),
				area: "main",
				component: HqScreen,
				read: CONFIG_READ,
			},
		],
	});

	// Placed at the top of the Coding rail header (order 1, above Search at order 2).
	self.contribute(CodingRailSections, [
		{
			slot: "header",
			part: hqPlugin.id("rail-button"),
			order: 1,
			component: HqRailButton,
		},
	]);

	// Hide the seeded HqHub thing row from the root list so "HQ" is not duplicated.
	self.contribute(CodingRailRows, [
		{
			kind: HqHubKind.name,
			icon: () => <span data-hq-dup-row="" />,
		},
	]);

	thingMention(self, HqHubKind, { title: messages.message("kindTitle"), icon: AppsIcon });
	self.contribute(Translations, messages.translations);
});

function HqRailButton({ root }: { readonly root: WorkspaceId }) {
	const hubs = useThings(root, HUB_QUERY);
	const links = useLinks();
	const { t } = useMessages(messages);
	const hub = hubs.kind === "ready" ? hubs.rows[0] : undefined;

	return (
		<Button
			className={styles.railBtn}
			data-hq-rail-button=""
			disabled={hub === undefined}
			hierarchy="tertiary"
			iconStart={<AppsIcon />}
			onClick={() => {
				if (hub === undefined) return;
				links.open({ kind: "thing", workspace: root, thing: hub.thing }, { kind: "app", app: CodingApp });
			}}
		>
			<span className={styles.railLabel}>{t("railButton")}</span>
		</Button>
	);
}
