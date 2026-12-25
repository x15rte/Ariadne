import type { AriadneConfig } from "./config";

export type DirectorToolPolicy =
	| { mode: "block"; blockedTools: readonly string[] }
	| { mode: "allow"; allowedTools: readonly string[] };

export interface ResolvedDirectorToolPolicy {
	policy: DirectorToolPolicy;
	warnings: string[];
	fallback?: "allow-without-allowed-tools";
}

export type DirectorToolPolicyConfig = Pick<
	AriadneConfig,
	"directorToolMode" | "directorBlockedTools" | "directorAllowedTools"
>;

/** Whether the Director tool policy allows a single tool name; Campaign tools are immune. */
export function isDirectorToolAllowed(
	policy: DirectorToolPolicy,
	toolName: string,
	campaignTools: readonly string[],
): boolean {
	if (campaignTools.includes(toolName)) return true;
	return policy.mode === "block"
		? !policy.blockedTools.includes(toolName)
		: policy.allowedTools.includes(toolName);
}

export function resolveDirectorToolPolicy(config: DirectorToolPolicyConfig): ResolvedDirectorToolPolicy {
	if (config.directorToolMode === "allow") {
		if (config.directorAllowedTools === undefined) {
			return {
				policy: { mode: "block", blockedTools: [...config.directorBlockedTools] },
				warnings: [
					"Ariadne: directorToolMode is allow but directorAllowedTools is unset; using block mode.",
				],
				fallback: "allow-without-allowed-tools",
			};
		}
		return {
			policy: { mode: "allow", allowedTools: [...config.directorAllowedTools] },
			warnings: [],
		};
	}
	return {
		policy: { mode: "block", blockedTools: [...config.directorBlockedTools] },
		warnings: [],
	};
}

export function effectiveDirectorToolPolicy(config: DirectorToolPolicyConfig): DirectorToolPolicy {
	return resolveDirectorToolPolicy(config).policy;
}
