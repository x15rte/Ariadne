import { createCampaign } from "./campaign";
import { resolveConfig } from "./config";
import type { AriadneHost } from "./host";
import { registerMode } from "./mode";
import { registerTools } from "./tools";

export function createAriadne(host: AriadneHost): void {
	const config = resolveConfig(host.getConfig());
	const campaign = createCampaign(host, config);
	const tools = registerTools(host, campaign);
	registerMode(host, campaign, tools.names);
}
