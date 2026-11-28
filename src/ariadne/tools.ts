import { BOARD_DESCRIPTION, EMPTY_COVERAGE, EMPTY_STATUS } from "./brief";
import type { Campaign } from "./campaign";
import type { AriadneHost, ToolCallContext, ToolResult } from "./host";

export interface RegisteredTools {
	names: string[];
}

export function registerTools(host: AriadneHost, campaign: Campaign): RegisteredTools {
	host.registerTool({
		name: "board",
		description: BOARD_DESCRIPTION,
		parameters: host.schema.object({ detail: host.schema.optional(host.schema.string()) }),
		defaultInactive: true,
		approval: "read",
		async execute(_params: Record<string, unknown>, call: ToolCallContext): Promise<ToolResult> {
			if (call.agent.kind !== "main") {
				return { content: "DIRECTOR_ONLY: only the director may use board.", isError: true };
			}
			if (!campaign.state().mode) {
				return { content: "Ariadne mode is not active.", isError: true };
			}
			return {
				content: `${EMPTY_STATUS}\n${EMPTY_COVERAGE}`,
				details: { contract: null, covered: 0, total: 0, active: 0 },
			};
		},
	});
	return { names: ["board"] };
}
