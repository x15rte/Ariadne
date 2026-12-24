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

export interface DirectorToolSurfaceInput {
	policy: DirectorToolPolicy;
	knownTools: readonly string[];
	campaignTools: readonly string[];
	activeTools: readonly string[];
}

export interface DirectorToolSurface {
	/** The Director surface to activate. */
	activeTools: string[];
	/** Currently active tools the policy removes. */
	removedTools: string[];
	/** Desired tools not currently active. */
	addedTools: string[];
}

function unique(names: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const name of names) {
		if (seen.has(name)) continue;
		seen.add(name);
		result.push(name);
	}
	return result;
}

export function computeDirectorToolSurface(input: DirectorToolSurfaceInput): DirectorToolSurface {
	const active = unique(input.activeTools);
	const known = new Set(input.knownTools);
	const campaign = unique(input.campaignTools);
	const campaignSet = new Set(campaign);
	const desired: string[] = [];
	const desiredSet = new Set<string>();
	const add = (name: string): void => {
		if (desiredSet.has(name)) return;
		desiredSet.add(name);
		desired.push(name);
	};

	if (input.policy.mode === "block") {
		for (const name of active) {
			if (isDirectorToolAllowed(input.policy, name, campaign)) add(name);
		}
		for (const name of campaign) add(name);
	} else {
		for (const name of input.policy.allowedTools) {
			if (campaignSet.has(name) || !known.has(name)) continue;
			add(name);
		}
		for (const name of campaign) add(name);
	}

	const activeSet = new Set(active);
	return {
		activeTools: desired,
		removedTools: active.filter(name => !desiredSet.has(name)),
		addedTools: desired.filter(name => !activeSet.has(name)),
	};
}
