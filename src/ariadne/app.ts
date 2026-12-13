import { createCampaign } from "./campaign";
import { resolveConfiguration } from "./config";
import type { AriadneHost } from "./host";
import { registerMode } from "./mode";
import { registerTools } from "./tools";

export async function createAriadne(host: AriadneHost): Promise<void> {
	const initial = resolveConfiguration({
		plugin: await host.getPluginSettings(),
		env: host.getConfig(),
		warn: message => host.warn(message),
	});
	const campaign = createCampaign(host, initial);
	const tools = registerTools(host, campaign);
	registerMode(host, campaign, tools);
}
