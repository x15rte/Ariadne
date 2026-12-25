import { describe, expect, test } from "bun:test";
import { ARIADNE_TOOL_NAMES } from "../src/ariadne/catalog";
import { decideToolCall, type GuardDecision, type GuardFacts } from "../src/ariadne/guard";
import type { Branch } from "../src/ariadne/ledger";
import type { DirectorToolPolicy } from "../src/ariadne/tool-policy";

const DEFAULT_BLOCKED = ["bash", "eval", "debug", "edit", "write", "ast_edit", "security_scan"] as const;
const CAMPAIGN_TOOLS = ARIADNE_TOOL_NAMES;
const BLOCK_POLICY: DirectorToolPolicy = { mode: "block", blockedTools: DEFAULT_BLOCKED };
const WRITE_ALLOWED_POLICY: DirectorToolPolicy = { mode: "block", blockedTools: [] };

function directorBlocked(toolName: string): { kind: "block"; reason: string } {
	return {
		kind: "block",
		reason: `DIRECTOR_TOOL_BLOCKED: ${toolName} is refused to the Director under the configured tool policy. Open a Branch and dispatch a Worker, or have the Chair run /ariadne off.`,
	};
}

function branch(overrides: Partial<Branch> = {}): Branch {
	return {
		id: "b1",
		role: "explore",
		scope: "Establish evidence for a",
		entryPoints: ["src"],
		covers: "a",
		angle: "angle-b1",
		contractRev: 1,
		status: "running",
		createdAt: 1,
		updatedAt: 1,
		leaseUntil: 1,
		attempts: [],
		evidence: [],
		verified: false,
		...overrides,
	};
}

const FACTS: GuardFacts = {
	mode: true,
	autonomy: "autopilot",
	agentKind: "main",
	toolName: "read",
	input: {},
	isolationPreset: undefined,
	branches: [],
	policy: BLOCK_POLICY,
	campaignTools: CAMPAIGN_TOOLS,
};

function decide(overrides: Partial<GuardFacts>): GuardDecision {
	return decideToolCall({ ...FACTS, ...overrides });
}

describe("observer autonomy", () => {
	test("blocks campaign-mutating tools", () => {
		for (const toolName of [
			"contract",
			"open_branch_for_intent",
			"open_branch",
			"open_wave",
			"add_intents",
			"resume",
			"cancel",
			"correct",
			"attach",
			"adopt",
			"record_decision",
			"record",
			"task",
		]) {
			expect(decide({ autonomy: "observer", toolName }).outcome).toEqual({
				kind: "block",
				reason: "OBSERVER_BLOCKED: observer autonomy reports only.",
			});
		}
	});

	test("blocks writes that steer or kill workers", () => {
		for (const path of ["agent://b1", "agent://b1/steer", "proc://b1/kill", "proc://b1/kill/"]) {
			expect(decide({ autonomy: "observer", toolName: "write", input: { path } }).outcome).toEqual({
				kind: "block",
				reason: "OBSERVER_BLOCKED: observer autonomy cannot steer or kill workers.",
			});
		}
	});

	test("allows observer-safe writes and reads when the Director policy allows write", () => {
		expect(
			decide({
				autonomy: "observer",
				policy: WRITE_ALLOWED_POLICY,
				toolName: "write",
				input: { path: "out://report" },
			}).outcome,
		).toEqual({ kind: "allow" });
		expect(
			decide({
				autonomy: "observer",
				policy: WRITE_ALLOWED_POLICY,
				toolName: "write",
				input: { path: "notes.txt" },
			}).outcome,
		).toEqual({ kind: "allow" });
		expect(decide({ autonomy: "observer", toolName: "read", input: {} }).outcome).toEqual({ kind: "allow" });
	});

	test("applies the Director tool policy after observer blocks", () => {
		expect(decide({ autonomy: "observer", toolName: "write", input: { path: "out://report" } }).outcome).toEqual(
			directorBlocked("write"),
		);
		expect(decide({ autonomy: "observer", toolName: "bash", input: {} }).outcome).toEqual(
			directorBlocked("bash"),
		);
		expect(decide({ autonomy: "observer", toolName: "write", input: { path: "agent://b1" } }).outcome).toEqual({
			kind: "block",
			reason: "OBSERVER_BLOCKED: observer autonomy cannot steer or kill workers.",
		});
	});
});

const ISOLATED_BLOCKED = {
	kind: "block",
	reason: "ISOLATED_TASK_BLOCKED: isolated tasks require a live branch opened under the configured isolation preset.",
} as const;

describe("isolated task dispatch", () => {
	test("allows names whose live branches were opened under the configured preset", () => {
		const decision = decide({
			toolName: "task",
			input: { tasks: [{ name: "B1", isolated: true }] },
			isolationPreset: "worktree",
			branches: [branch({ id: "b1", isolation: "worktree" })],
		});
		expect(decision.outcome).toEqual({ kind: "allow" });
		expect(decision.confirmContract).toBe(false);
	});

	test("blocks without a configured preset", () => {
		expect(
			decide({
				toolName: "task",
				input: { isolated: true },
				branches: [branch({ isolation: "worktree" })],
			}).outcome,
		).toEqual(ISOLATED_BLOCKED);
	});

	test("blocks without task names", () => {
		expect(
			decide({
				toolName: "task",
				input: { isolated: true },
				isolationPreset: "worktree",
				branches: [branch({ isolation: "worktree" })],
			}).outcome,
		).toEqual(ISOLATED_BLOCKED);
	});

	test("blocks a branch that is not live or not under the preset", () => {
		const cases: Partial<Branch>[] = [
			{ status: "covered" },
			{ isolation: "container" },
			{},
		];
		for (const overrides of cases) {
			expect(
				decide({
					toolName: "task",
					input: { tasks: [{ name: "b1", isolated: true }] },
					isolationPreset: "worktree",
					branches: [branch(overrides)],
				}).outcome,
			).toEqual(ISOLATED_BLOCKED);
		}
	});

	test("blocks when any named branch is missing", () => {
		expect(
			decide({
				toolName: "task",
				input: { tasks: [{ name: "b1", isolated: true }, { name: "b2", isolated: true }] },
				isolationPreset: "worktree",
				branches: [branch()],
			}).outcome,
		).toEqual(ISOLATED_BLOCKED);
	});
});

describe("contract confirmation", () => {
	test("asks the chair before a contract call and leaves the guard unblocked", () => {
		const decision = decide({ autonomy: "chair", toolName: "contract" });
		expect(decision).toEqual({ confirmContract: true, outcome: { kind: "allow" } });
	});

	test("does not ask in autopilot or for other tools", () => {
		expect(decide({ autonomy: "autopilot", toolName: "contract" }).confirmContract).toBe(false);
		expect(decide({ autonomy: "chair", toolName: "board" }).confirmContract).toBe(false);
	});

	test("observer blocks the contract before any confirmation", () => {
		expect(decide({ autonomy: "observer", toolName: "contract" })).toEqual({
			confirmContract: false,
			outcome: { kind: "block", reason: "OBSERVER_BLOCKED: observer autonomy reports only." },
		});
	});
});

describe("director tool policy guard", () => {
	test("allows read-only, planning, campaign, and unlisted tools under the default block policy", () => {
		for (const toolName of [
			"read",
			"grep",
			"glob",
			"find",
			"ast_grep",
			"web_search",
			"wait",
			"todo",
			"task",
			"lsp",
			"browser",
			"contract",
			"board",
			"retro",
			"report",
			"mcp__server__tool",
			"custom_tool",
			"unknown_tool",
		]) {
			expect(decide({ toolName, input: { action: "hover" } }).outcome).toEqual({ kind: "allow" });
		}
		expect(decide({ toolName: "lsp", input: { action: "rename" } }).outcome).toEqual({ kind: "allow" });
	});

	test("blocks every default blocked tool with DIRECTOR_TOOL_BLOCKED and both fixes", () => {
		for (const toolName of DEFAULT_BLOCKED) {
			const outcome = decide({ toolName, input: {} }).outcome;
			expect(outcome).toEqual(directorBlocked(toolName));
			if (outcome.kind === "block") {
				expect(outcome.reason.startsWith("DIRECTOR_TOOL_BLOCKED")).toBe(true);
				expect(outcome.reason).toContain(toolName);
				expect(outcome.reason).toContain("refused to the Director under the configured tool policy");
				expect(outcome.reason).toContain("Open a Branch and dispatch a Worker");
				expect(outcome.reason).toContain("/ariadne off");
			}
		}
		for (const path of ["notes.txt", "local://x", "out://report", "agent://b1", "proc://b1/kill"]) {
			expect(decide({ toolName: "write", input: { path } }).outcome).toEqual(directorBlocked("write"));
		}
	});

	test("allows a custom configured block list to block configured names", () => {
		const policy: DirectorToolPolicy = { mode: "block", blockedTools: ["lsp", "bash"] };
		expect(decide({ policy, toolName: "lsp" }).outcome).toEqual(directorBlocked("lsp"));
		expect(decide({ policy, toolName: "bash" }).outcome).toEqual(directorBlocked("bash"));
		expect(decide({ policy, toolName: "edit" }).outcome).toEqual({ kind: "allow" });
	});

	test("Campaign tools pass even when listed in the configured block list", () => {
		const policy: DirectorToolPolicy = {
			mode: "block",
			blockedTools: ["contract", "open_branch", "task", "bash"],
		};
		for (const toolName of ["contract", "open_branch"]) {
			expect(decide({ policy, toolName }).outcome).toEqual({ kind: "allow" });
		}
		expect(decide({ policy, toolName: "task" }).outcome).toEqual(directorBlocked("task"));
		expect(decide({ policy, toolName: "bash" }).outcome).toEqual(directorBlocked("bash"));
	});

	test("allow mode blocks non-Campaign tools outside the allowed list and passes allowed and Campaign tools", () => {
		const policy: DirectorToolPolicy = {
			mode: "allow",
			allowedTools: ["read", "lsp", "contract"],
		};
		for (const toolName of ["read", "lsp", "contract", "board", "report"]) {
			expect(decide({ policy, toolName }).outcome).toEqual({ kind: "allow" });
		}
		for (const toolName of ["bash", "write", "browser", "custom_tool", "mcp__server__tool"]) {
			expect(decide({ policy, toolName }).outcome).toEqual(directorBlocked(toolName));
		}
	});

	test("allow mode with an empty list blocks every non-Campaign tool", () => {
		const policy: DirectorToolPolicy = { mode: "allow", allowedTools: [] };
		for (const toolName of ["read", "bash", "lsp", "custom_tool"]) {
			expect(decide({ policy, toolName }).outcome).toEqual(directorBlocked(toolName));
		}
		for (const toolName of ["contract", "board", "suggest"]) {
			expect(decide({ policy, toolName }).outcome).toEqual({ kind: "allow" });
		}
	});

	test("Worker calls are never blocked by the Director tool policy", () => {
		for (const toolName of ["bash", "eval", "debug", "edit", "write", "ast_edit", "security_scan"]) {
			expect(decide({ agentKind: "sub", toolName, input: { path: "notes.txt" } }).outcome).toEqual({
				kind: "allow",
			});
		}
		const allowPolicy: DirectorToolPolicy = { mode: "allow", allowedTools: [] };
		expect(decide({ agentKind: "sub", policy: allowPolicy, toolName: "bash" }).outcome).toEqual({
			kind: "allow",
		});
	});
});

describe("Ariadne mode off", () => {
	test("blocks every Campaign tool with MODE_NOT_ACTIVE and allows other tools", () => {
		const reason = "MODE_NOT_ACTIVE: Ariadne mode is off; run /ariadne to activate it.";
		for (const toolName of ARIADNE_TOOL_NAMES) {
			expect(decide({ mode: false, toolName }).outcome).toEqual({ kind: "block", reason });
		}
		expect(decide({ mode: false, autonomy: "observer", toolName: "board" }).outcome).toEqual({
			kind: "block",
			reason,
		});
		for (const toolName of ["read", "bash", "write", "task", "custom_tool"]) {
			expect(decide({ mode: false, toolName }).outcome).toEqual({ kind: "allow" });
		}
		expect(decide({ mode: false, autonomy: "observer", toolName: "read" }).outcome).toEqual({
			kind: "allow",
		});
	});
});
