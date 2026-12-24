import { ARIADNE_TOOL_NAMES, TOOL_CATALOG } from "./catalog";
import type { Autonomy } from "./config";
import { isLive, type Branch } from "./ledger";
import { isDirectorToolAllowed, type DirectorToolPolicy } from "./tool-policy";
import type { AgentIdentity } from "./types";

const OBSERVER_BLOCKED_TOOLS: Record<string, true> = { task: true };
for (const name of ARIADNE_TOOL_NAMES) {
	if (TOOL_CATALOG[name].observerBlocked) OBSERVER_BLOCKED_TOOLS[name] = true;
}
const ARIADNE_TOOL_SET: ReadonlySet<string> = new Set(ARIADNE_TOOL_NAMES);

function writeTarget(input: Record<string, unknown>): string {
	const value = input["path"];
	return typeof value === "string" ? value : "";
}

function taskIsIsolated(input: Record<string, unknown>): boolean {
	if (input["isolated"] === true) return true;
	const tasks = input["tasks"];
	return Array.isArray(tasks) && tasks.some(item => typeof item === "object" && item !== null && (item as Record<string, unknown>)["isolated"] === true);
}

function taskNames(input: Record<string, unknown>): string[] {
	const names: string[] = [];
	if (typeof input["name"] === "string" && input["name"].trim() !== "") names.push(input["name"]);
	const tasks = input["tasks"];
	if (Array.isArray(tasks)) {
		for (const item of tasks) {
			if (typeof item !== "object" || item === null) continue;
			const name = (item as Record<string, unknown>)["name"];
			if (typeof name === "string" && name.trim() !== "") names.push(name);
		}
	}
	return names;
}

export type GuardOutcome =
	| { kind: "allow" }
	| { kind: "block"; reason: string };

export interface GuardDecision {
	confirmContract: boolean;
	outcome: GuardOutcome;
}

export interface GuardFacts {
	mode: boolean;
	autonomy: Autonomy;
	agentKind: AgentIdentity["kind"];
	toolName: string;
	input: Record<string, unknown>;
	isolationPreset: string | undefined;
	branches: readonly Branch[];
	policy: DirectorToolPolicy;
	campaignTools: readonly string[];
}

function block(reason: string): GuardDecision {
	return { confirmContract: false, outcome: { kind: "block", reason } };
}

export function decideToolCall(facts: GuardFacts): GuardDecision {
	const { mode, autonomy, toolName, input } = facts;
	if (!mode) {
		if (ARIADNE_TOOL_SET.has(toolName)) {
			return block("MODE_NOT_ACTIVE: Ariadne mode is off; run /ariadne to activate it.");
		}
		return { confirmContract: false, outcome: { kind: "allow" } };
	}
	const target = writeTarget(input);
	if (autonomy === "observer") {
		if (OBSERVER_BLOCKED_TOOLS[toolName] === true) {
			return block("OBSERVER_BLOCKED: observer autonomy reports only.");
		}
		if (toolName === "write" && (target.startsWith("agent://") || /^proc:\/\/[^/]+\/kill\/?$/.test(target))) {
			return block("OBSERVER_BLOCKED: observer autonomy cannot steer or kill workers.");
		}
	}
	if (
		facts.agentKind === "main" &&
		!isDirectorToolAllowed(facts.policy, toolName, facts.campaignTools)
	) {
		return block(
			`DIRECTOR_TOOL_BLOCKED: ${toolName} is not available to the Director under the configured tool policy. Open a Branch and dispatch a Worker, or have the Chair run /ariadne off.`,
		);
	}
	if (toolName === "task" && taskIsIsolated(input)) {
		const names = taskNames(input);
		const allowed =
			facts.isolationPreset !== undefined &&
			names.length > 0 &&
			names.every(name => {
				const item = facts.branches.find(branch => branch.id.toLowerCase() === name.toLowerCase());
				return item !== undefined && isLive(item) && item.isolation === facts.isolationPreset;
			});
		if (!allowed) {
			return block(
				"ISOLATED_TASK_BLOCKED: isolated tasks require a live branch opened under the configured isolation preset.",
			);
		}
	}
	return {
		confirmContract: toolName === "contract" && autonomy === "chair",
		outcome: { kind: "allow" },
	};
}
