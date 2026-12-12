import { describe, expect, test } from "bun:test";
import { decideToolCall, type GuardDecision, type GuardFacts } from "../src/ariadne/guard";
import type { Branch, Override } from "../src/ariadne/ledger";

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

const LSP_READ_ONLY = new Set(["hover", "definition", "references"]);

const FACTS: GuardFacts = {
	autonomy: "autopilot",
	toolName: "read",
	input: {},
	approval: undefined,
	lspReadOnlyActions: LSP_READ_ONLY,
	readOnlyTools: undefined,
	isolationPreset: undefined,
	branches: [],
	overrides: [],
	now: 100,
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
			expect(decide({ autonomy: "observer", toolName, approval: "read" }).outcome).toEqual({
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
			approval: "read",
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
		const decision = decide({ autonomy: "chair", toolName: "contract", approval: "read" });
		expect(decision).toEqual({ confirmContract: true, outcome: { kind: "allow" } });
	});

	test("does not ask in autopilot or for other tools", () => {
		expect(decide({ autonomy: "autopilot", toolName: "contract", approval: "read" }).confirmContract).toBe(false);
		expect(decide({ autonomy: "chair", toolName: "board", approval: "read" }).confirmContract).toBe(false);
	});

	test("observer blocks the contract before any confirmation", () => {
		expect(decide({ autonomy: "observer", toolName: "contract", approval: "read" })).toEqual({
			confirmContract: false,
			outcome: { kind: "block", reason: "OBSERVER_BLOCKED: observer autonomy reports only." },
		});
	});
});

function blockedReason(overrides: Partial<GuardFacts>): string {
	const decision = decide(overrides);
	if (decision.outcome.kind !== "block") throw new Error(`expected a block, got ${decision.outcome.kind}`);
	return decision.outcome.reason;
}

describe("approval ladder", () => {
	test("allows read approval and blocks write and exec approval", () => {
		expect(decide({ toolName: "analysis-read", approval: "read" }).outcome).toEqual({ kind: "allow" });
		expect(blockedReason({ toolName: "analysis-write", approval: "write" })).toBe(
			"POLICY_BLOCKED: analysis-write has write approval and is reserved for workers; the chair can use /ariadne override <action>.",
		);
		expect(blockedReason({ toolName: "analysis-exec", approval: "exec" })).toBe(
			"POLICY_BLOCKED: analysis-exec has exec approval and is reserved for workers; the chair can use /ariadne override <action>.",
		);
		expect(blockedReason({ toolName: "read", approval: "write" })).toContain("has write approval");
	});

	test("blocks built-in execution tools regardless of approval", () => {
		for (const toolName of ["bash", "edit", "eval", "browser", "ast_edit"]) {
			expect(blockedReason({ toolName, approval: "read" })).toBe(
				`POLICY_BLOCKED: ${toolName} is reserved for workers; the chair can use /ariadne override <action>.`,
			);
		}
	});

	test("allows lsp read-only actions and blocks the rest", () => {
		expect(decide({ toolName: "lsp", input: { action: "hover" } }).outcome).toEqual({ kind: "allow" });
		expect(blockedReason({ toolName: "lsp", input: { action: "rename" } })).toBe(
			"POLICY_BLOCKED: lsp:rename is reserved for workers; the chair can use /ariadne override <action>.",
		);
		expect(blockedReason({ toolName: "lsp", input: {} })).toBe(
			"POLICY_BLOCKED: lsp: is reserved for workers; the chair can use /ariadne override <action>.",
		);
	});

	test("allows only writes to agent, out, and kill targets", () => {
		for (const path of ["agent://b1", "out://report", "proc://b1/kill", "proc://b1/kill/"]) {
			expect(decide({ toolName: "write", input: { path } }).outcome).toEqual({ kind: "allow" });
		}
		for (const path of ["notes.txt", "local://x", "vault://x", "file://x", "proc://b1/steer"]) {
			expect(blockedReason({ toolName: "write", input: { path } })).toBe(
				"POLICY_BLOCKED: write is reserved for workers; the chair can use /ariadne override <action>.",
			);
		}
	});

	test("allows read-safe tools and task without approval metadata", () => {
		for (const toolName of ["read", "grep", "glob", "find", "web_search", "task"]) {
			expect(decide({ toolName, input: {}, approval: undefined }).outcome).toEqual({ kind: "allow" });
		}
	});

	test("blocks an unknown tool without read approval", () => {
		expect(blockedReason({ toolName: "mcp__analysis__unknown", approval: undefined })).toBe(
			"POLICY_BLOCKED: mcp__analysis__unknown has no read approval; add it to readOnlyTools or use /ariadne override <action>.",
		);
	});

	test("admits an allowlisted tool without approval metadata only", () => {
		expect(
			decide({
				toolName: "mcp__analysis__inspect",
				approval: undefined,
				readOnlyTools: ["mcp__analysis__inspect"],
			}).outcome,
		).toEqual({ kind: "allow" });
		expect(
			blockedReason({ toolName: "mcp__analysis__inspect", approval: "write", readOnlyTools: ["mcp__analysis__inspect"] }),
		).toContain("has write approval");
	});
});

describe("armed overrides", () => {
	const armed = (action: string, extra: Partial<Override> = {}): Override => ({
		id: "o1",
		action,
		at: 50,
		...extra,
	});

	test("consumes an unconsumed override matching the blocked action", () => {
		const override = armed("Bash");
		const decision = decide({ toolName: "bash", approval: "read", overrides: [override] });
		expect(decision.outcome).toEqual({
			kind: "consume-override",
			override: { id: "o1", action: "Bash", at: 50, consumedAt: 100 },
			action: "bash",
		});
		expect(override.consumedAt).toBeUndefined();
	});

	test("matches the lsp action label and the raw tool name", () => {
		const byAction = armed("lsp:rename");
		expect(decide({ toolName: "lsp", input: { action: "rename" }, overrides: [byAction] }).outcome).toEqual({
			kind: "consume-override",
			override: { ...byAction, consumedAt: 100 },
			action: "lsp:rename",
		});
		const byTool = armed("LSP");
		expect(decide({ toolName: "lsp", input: { action: "rename" }, overrides: [byTool] }).outcome).toEqual({
			kind: "consume-override",
			override: { ...byTool, consumedAt: 100 },
			action: "lsp:rename",
		});
	});

	test("ignores consumed and non-matching overrides", () => {
		expect(
			blockedReason({
				toolName: "bash",
				approval: "read",
				overrides: [armed("bash", { consumedAt: 60 }), armed("edit")],
			}),
		).toContain("reserved for workers");
	});

	test("does not consume an override when the call is allowed", () => {
		expect(decide({ toolName: "read", approval: "read", overrides: [armed("read")] }).outcome).toEqual({
			kind: "allow",
		});
	});

	test("an override for a blocked write consumes on the write action", () => {
		expect(
			decide({ toolName: "write", input: { path: "notes.txt" }, overrides: [armed("write")] }).outcome,
		).toEqual({
			kind: "consume-override",
			override: { id: "o1", action: "write", at: 50, consumedAt: 100 },
			action: "write",
		});
	});
});
