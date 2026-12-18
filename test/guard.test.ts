import { describe, expect, test } from "bun:test";
import { ARIADNE_TOOL_NAMES } from "../src/ariadne/catalog";
import { decideToolCall, type GuardDecision, type GuardFacts } from "../src/ariadne/guard";
import type { Branch } from "../src/ariadne/ledger";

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
	toolName: "read",
	input: {},
	isolationPreset: undefined,
	branches: [],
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

	test("allows observer-safe writes and reads", () => {
		expect(decide({ autonomy: "observer", toolName: "write", input: { path: "out://report" } }).outcome).toEqual({
			kind: "allow",
		});
		expect(decide({ autonomy: "observer", toolName: "write", input: { path: "notes.txt" } }).outcome).toEqual({
			kind: "allow",
		});
		expect(decide({ autonomy: "observer", toolName: "read", input: {} }).outcome).toEqual({ kind: "allow" });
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

describe("prompt-level tool discipline", () => {
	test("allows read-only, campaign, and unclassified tools", () => {
		for (const toolName of [
			"read",
			"grep",
			"glob",
			"find",
			"ast_grep",
			"web_search",
			"wait",
			"todo",
			"lsp",
			"board",
			"retro",
			"report",
			"mcp__server__tool",
			"custom_tool",
			"unknown_tool",
		]) {
			expect(decide({ toolName, input: { action: "hover" } }).outcome).toEqual({ kind: "allow" });
		}
	});

	test("allows execution and file edits", () => {
		for (const toolName of ["bash", "edit", "eval", "browser", "ast_edit"]) {
			expect(decide({ toolName, input: {} }).outcome).toEqual({ kind: "allow" });
		}
		expect(decide({ toolName: "lsp", input: { action: "rename" } }).outcome).toEqual({ kind: "allow" });
		for (const path of ["notes.txt", "local://x", "out://report", "agent://b1", "proc://b1/kill"]) {
			expect(decide({ toolName: "write", input: { path } }).outcome).toEqual({ kind: "allow" });
		}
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
