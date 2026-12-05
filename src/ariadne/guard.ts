import { ARIADNE_TOOL_NAMES, TOOL_CATALOG } from "./catalog";
import type { Autonomy } from "./config";
import { isLive, type Branch, type Override } from "./ledger";

const BLOCKED_TOOLS: Record<string, true> = {
	bash: true,
	edit: true,
	eval: true,
	browser: true,
	ast_edit: true,
};
const OBSERVER_BLOCKED_TOOLS: Record<string, true> = { task: true };
for (const name of ARIADNE_TOOL_NAMES) {
	if (TOOL_CATALOG[name].observerBlocked) OBSERVER_BLOCKED_TOOLS[name] = true;
}
const READ_SAFE_TOOLS: Record<string, true> = {
	read: true,
	grep: true,
	glob: true,
	find: true,
	web_search: true,
};

function writeTarget(input: Record<string, unknown>): string {
	const value = input["path"];
	return typeof value === "string" ? value : "";
}

function isAllowedWrite(target: string): boolean {
	if (target.startsWith("agent://") || target.startsWith("out://")) return true;
	return /^proc:\/\/[^/]+\/kill\/?$/.test(target);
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

function actionName(toolName: string, input: Record<string, unknown>): string {
	if (toolName === "lsp") {
		const action = input["action"];
		return `lsp:${typeof action === "string" ? action : ""}`;
	}
	return toolName;
}

export type GuardOutcome =
	| { kind: "allow" }
	| { kind: "block"; reason: string }
	| { kind: "consume-override"; override: Override; action: string };

export interface GuardDecision {
	confirmContract: boolean;
	outcome: GuardOutcome;
}

export interface GuardFacts {
	autonomy: Autonomy;
	toolName: string;
	input: Record<string, unknown>;
	approval: "read" | "write" | "exec" | undefined;
	lspReadOnlyActions: ReadonlySet<string>;
	readOnlyTools: readonly string[] | undefined;
	isolationPreset: string | undefined;
	branches: readonly Branch[];
	overrides: readonly Override[];
	now: number;
}

function block(reason: string): GuardDecision {
	return { confirmContract: false, outcome: { kind: "block", reason } };
}

export function decideToolCall(facts: GuardFacts): GuardDecision {
	const { autonomy, toolName, input } = facts;
	const target = writeTarget(input);
	if (autonomy === "observer") {
		if (OBSERVER_BLOCKED_TOOLS[toolName] === true) {
			return block("OBSERVER_BLOCKED: observer autonomy reports only.");
		}
		if (toolName === "write" && (target.startsWith("agent://") || /^proc:\/\/[^/]+\/kill\/?$/.test(target))) {
			return block("OBSERVER_BLOCKED: observer autonomy cannot steer or kill workers.");
		}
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
	const confirmContract = toolName === "contract" && autonomy === "chair";
	const lspAction = typeof input["action"] === "string" ? input["action"] : "";
	const approval = facts.approval;
	const writeApproved = approval === "write" || approval === "exec";
	const allowlisted = approval === undefined && facts.readOnlyTools?.includes(toolName) === true;
	const readAllowed =
		!writeApproved &&
		(toolName === "task" ||
			READ_SAFE_TOOLS[toolName] === true ||
			approval === "read" ||
			allowlisted);
	const blocked =
		BLOCKED_TOOLS[toolName] === true ||
		(toolName === "lsp" && !facts.lspReadOnlyActions.has(lspAction)) ||
		(toolName === "write" && !isAllowedWrite(target)) ||
		(toolName !== "lsp" && toolName !== "write" && !readAllowed);
	if (blocked) {
		const label = actionName(toolName, input);
		const match = facts.overrides.find(
			item =>
				item.consumedAt === undefined &&
				(item.action.toLowerCase() === label.toLowerCase() ||
					item.action.toLowerCase() === toolName.toLowerCase()),
		);
		if (match !== undefined) {
			return {
				confirmContract,
				outcome: {
					kind: "consume-override",
					override: { ...match, consumedAt: facts.now },
					action: label,
				},
			};
		}
		const reason = writeApproved
			? `POLICY_BLOCKED: ${label} has ${approval} approval and is reserved for workers; the chair can use /ariadne override <action>.`
			: BLOCKED_TOOLS[toolName] === true || toolName === "lsp" || toolName === "write"
				? `POLICY_BLOCKED: ${label} is reserved for workers; the chair can use /ariadne override <action>.`
				: `POLICY_BLOCKED: ${label} has no read approval; add it to readOnlyTools or use /ariadne override <action>.`;
		return { confirmContract, outcome: { kind: "block", reason } };
	}
	return { confirmContract, outcome: { kind: "allow" } };
}
