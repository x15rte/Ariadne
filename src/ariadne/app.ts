import { createCampaign } from "./campaign";
import { resolveConfiguration } from "./config";
import type { AriadneHost } from "./host";
import { registerMode } from "./mode";
import { createModelReuseNoticer } from "./models";
import { resolveDirectorToolPolicy } from "./tool-policy";
import { registerTools } from "./tools";

export async function createAriadne(host: AriadneHost): Promise<void> {
	const initial = resolveConfiguration({
		plugin: await host.getPluginSettings(),
		env: host.getConfig(),
		warn: message => host.warn(message),
	});
	for (const warning of resolveDirectorToolPolicy(initial.config).warnings) host.warn(warning);
	const campaign = createCampaign(host, initial);
	const modelReuse = createModelReuseNoticer(host);
	const tools = registerTools(host, campaign, modelReuse);
	registerMode(host, campaign, tools, modelReuse);
}
