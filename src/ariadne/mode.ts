import { emptyCampaignWidget, EMPTY_STATUS, renderDirectorPrompt } from "./brief";
import type { Campaign } from "./campaign";
import type { AriadneHost } from "./host";

export function registerMode(host: AriadneHost, campaign: Campaign, toolNames: readonly string[]): void {
	campaign.subscribe(state => {
		const active = state.mode;
		host.ui.setStatus("ariadne", active ? EMPTY_STATUS : undefined);
		host.ui.setWidget("ariadne", active ? emptyCampaignWidget() : undefined);
	});

	const enter = async (): Promise<void> => {
		if (campaign.state().mode) {
			host.ui.notify("Ariadne is already active.", "info");
			return;
		}
		const current = host.getActiveTools();
		const known = new Set(host.getAllTools());
		const additions = toolNames.filter(name => known.has(name) && !current.includes(name));
		await host.setActiveTools([...current, ...additions]);
		campaign.append({ type: "mode", mode: true, autonomy: campaign.config().autonomy });
		host.ui.notify("Ariadne active.", "info");
	};

	const leave = async (): Promise<void> => {
		if (!campaign.state().mode) {
			host.ui.notify("Ariadne is not active.", "info");
			return;
		}
		const removed = new Set(toolNames);
		await host.setActiveTools(host.getActiveTools().filter(name => !removed.has(name)));
		campaign.append({ type: "mode", mode: false, autonomy: campaign.config().autonomy });
		host.ui.notify("Ariadne off.", "info");
	};

	host.registerCommand("ariadne", "Enter or leave the Ariadne campaign mode.", async args => {
		const arg = args.trim();
		if (arg === "") {
			await enter();
			return;
		}
		if (arg === "off") {
			await leave();
			return;
		}
		host.ui.notify("Usage: /ariadne [off]", "warning");
	});

	host.on("before_agent_start", event => {
		if (event.agent.kind !== "main" || event.reason !== "prompt") {
			return undefined;
		}
		if (!campaign.state().mode) {
			return undefined;
		}
		return { systemPrompt: [...event.systemPrompt, renderDirectorPrompt(toolNames)] };
	});
}
