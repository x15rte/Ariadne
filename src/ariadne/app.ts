import { createCampaign } from "./campaign";
import { resolveConfig } from "./config";
import type { AriadneHost } from "./host";
import { registerMode } from "./mode";
import { registerTools } from "./tools";

export async function createAriadne(host: AriadneHost): Promise<void> {
	const pluginSettings = await host.getPluginSettings();
	const config = resolveConfig(
		{ ...pluginSettings, ...host.getConfig() },
		message => host.warn(message),
	);
	const campaign = createCampaign(host, config);
	const tools = registerTools(host, campaign);
	registerMode(host, campaign, tools);
}
