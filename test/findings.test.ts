import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "../src/ariadne/config";
import {
	attentionLines,
	budgetOverruns,
	scanFindings,
	stalledForMs,
	type HealthFinding,
} from "../src/ariadne/findings";
import {
	initialState,
	type Attempt,
	type AriadneState,
	type Branch,
	type Budget,
	type Contract,
	type CoverageKey,
} from "../src/ariadne/ledger";
import type { AgentLiveness } from "../src/ariadne/types";

const NOW = 1_700_000_000_000;

function key(id: string, required: boolean): CoverageKey {
	return { id, description: id.toUpperCase(), required };
}

function makeState(
	branches: readonly Branch[],
	covers: readonly CoverageKey[],
	budget?: Budget,
	overrides: Partial<AriadneState> = {},
): AriadneState {
	const contract: Contract = {
		goal: "Prove the campaign",
		covers: [...covers],
		constraints: [],
		rev: 1,
		at: NOW,
		...(budget === undefined ? {} : { budget }),
	};
	const state = initialState({
		campaignId: "campaign",
		sessionId: "session",
		directorAgentId: "Main",
		autonomy: "autopilot",
		now: NOW,
	});
	return {
		...state,
		contract,
		branches: Object.fromEntries(branches.map(branch => [branch.id, branch])),
		...overrides,
	};
}

function makeBranch(overrides: Partial<Branch> = {}): Branch {
	return {
		id: "b1",
		role: "explore",
		scope: "Prove a",
		entryPoints: [],
		covers: "a",
		angle: "angle-b1",
		contractRev: 1,
		status: "open",
		createdAt: NOW - 100,
		updatedAt: NOW - 100,
		leaseUntil: 0,
		attempts: [],
		evidence: [],
		verified: false,
		...overrides,
	};
}

function makeAttempt(overrides: Partial<Attempt> = {}): Attempt {
	return {
		at: NOW,
		angle: "angle-1",
		outcome: "refuted",
		summary: "refuted",
		facts: [],
		evidence: [],
		candidateIntents: [],
		...overrides,
	};
}

describe("scanFindings", () => {
	test("separates blockers and warnings by severity and fails closed", () => {
		const branch = makeBranch({
			status: "refuted",
			disposition: "angle spent",
			attempts: [makeAttempt()],
		});
		const state = makeState([branch], [key("a", true)], { maxAttemptsPerKey: 1 });

		const scan = scanFindings({ state, config: DEFAULT_CONFIG, agents: [], now: NOW });
		const blockers = scan.findings.filter(finding => finding.sealed && finding.severity === "blocker");
		const warnings = scan.findings.filter(finding => finding.sealed && finding.severity === "warning");

		expect(blockers.map(finding => finding.code)).toEqual(["UNCOVERED_KEY"]);
		expect(warnings.map(finding => finding.code)).toEqual(["BUDGET_OVERRUN"]);
		expect(scan.coverage.cells[0]?.state).toBe("frontier");
		expect(scan.attemptsByKey["a"]).toEqual({ attempts: 1, independentAttempts: 1 });
		expect(scan.requiredVerified).toBe(false);
		expect(scan.requiredSatisfied).toBe(false);
		expect(scan.retiredUnproven).toBe(0);
	});

	test("dedupes findings by code, key, branch, and message", () => {
		const note = { at: NOW, kind: "chair" as const, text: "CHAIR_ATTENTION: review me", author: "human" as const };
		const state = makeState([], [key("a", true)], undefined, { notes: [note, { ...note }] });

		const scan = scanFindings({ state, config: DEFAULT_CONFIG, agents: [], now: NOW });

		expect(scan.findings.filter(finding => finding.code === "CHAIR_ATTENTION")).toHaveLength(1);
	});
});

describe("budgetOverruns", () => {
	test("reports every exceeded budget in a stable order", () => {
		const attempts = [makeAttempt()];
		const state = makeState(
			[
				makeBranch({ id: "b1", status: "refuted", disposition: "done", attempts }),
				makeBranch({ id: "b2", covers: "b", status: "open", createdAt: NOW - 50 }),
			],
			[key("a", true), key("b", false)],
			{ maxBranches: 1, maxAttemptsPerKey: 1, maxWallClockMs: 10 },
			{ contractStartedAt: NOW - 100 },
		);

		const overruns = budgetOverruns(state, { ...DEFAULT_CONFIG, maxActiveBranches: 0 }, NOW);

		expect(overruns).toEqual([
			"branches 2 > 1",
			"delivered attempts per key (a 1) >= 1",
			"wall clock 100ms > 10ms",
			"live branches 1 > 0",
		]);
	});

	test("uses the Contract active-branch cap and known per-spawn token and cost totals", () => {
		const state = makeState(
			[
				makeBranch({
					id: "b1",
					covers: "a",
					spawn: { at: NOW, agentId: "w1", usage: { tokens: 60, cost: 0.2 } },
				}),
				makeBranch({
					id: "b2",
					covers: "b",
					spawn: { at: NOW, agentId: "w2" },
				}),
			],
			[key("a", true), key("b", false)],
			{ maxActiveBranches: 1, maxTokens: 50, maxCost: 0.1 },
		);

		const overruns = budgetOverruns(
			state,
			{ ...DEFAULT_CONFIG, maxActiveBranches: 5 },
			NOW,
		);

		expect(overruns).toEqual([
			"live branches 2 > 1",
			"tokens 60 >= 50",
			"cost $0.2 >= $0.1",
		]);
		const scan = scanFindings({ state, config: DEFAULT_CONFIG, agents: [], now: NOW });
		expect(attentionLines(scan.findings)).toEqual([
			"ACTIVE_BRANCH_LIMIT 2 > 1",
			"BUDGET_OVERRUN live branches 2 > 1; tokens 60 >= 50; cost $0.2 >= $0.1",
		]);
		const activeLimit = scan.findings.find(finding => finding.code === "ACTIVE_BRANCH_LIMIT");
		expect(activeLimit?.sealed).toBe(false);
		expect(scan.findings.find(finding => finding.code === "BUDGET_OVERRUN")?.sealed).toBe(true);
	});

	test("partial usage compares only known totals and invents no missing cost", () => {
		const state = makeState(
			[
				makeBranch({
					id: "b1",
					covers: "a",
					spawn: { at: NOW, agentId: "w1", usage: { tokens: 40 } },
				}),
				makeBranch({
					id: "b2",
					covers: "b",
					spawn: { at: NOW, agentId: "w2" },
				}),
			],
			[key("a", true), key("b", false)],
			{ maxTokens: 40, maxCost: 0.01 },
		);

		expect(budgetOverruns(state, DEFAULT_CONFIG, NOW)).toEqual(["tokens 40 >= 40"]);
	});
});

describe("stalledForMs", () => {
	test("measures idle time only for live branches with a running worker", () => {
		const running = makeBranch({
			status: "running",
			updatedAt: NOW - 1_000,
			spawn: { at: NOW - 2_000, agentId: "worker-1" },
		});
		const agents: AgentLiveness[] = [
			{ id: "worker-1", name: "worker", kind: "sub", status: "running" },
		];

		expect(stalledForMs(running, agents, NOW, 500)).toBe(1_000);
		expect(stalledForMs(running, agents, NOW, undefined)).toBeUndefined();
		expect(stalledForMs(running, [], NOW, 500)).toBeUndefined();
		expect(
			stalledForMs(
				running,
				[{ id: "worker-1", name: "worker", kind: "sub", status: "idle" }],
				NOW,
				500,
			),
		).toBeUndefined();
		expect(
			stalledForMs(makeBranch({ status: "refuted", updatedAt: NOW - 1_000 }), agents, NOW, 500),
		).toBeUndefined();
	});
});

describe("attentionLines", () => {
	test("projects a blocker and a warning with exact board formats", () => {
		const state = makeState(
			[
				makeBranch({ id: "b1", covers: "a", status: "covered", disposition: "proof incomplete" }),
				makeBranch({
					id: "b2",
					covers: "b",
					status: "refuted",
					disposition: "done",
					claim: {
						token: "t1",
						acquiredAt: NOW - 200,
						renewedAt: NOW - 150,
						expiresAt: NOW,
						lostAt: NOW - 50,
					},
				}),
			],
			[key("a", true), key("b", false)],
		);

		const scan = scanFindings({ state, config: DEFAULT_CONFIG, agents: [], now: NOW });
		const lines = attentionLines(scan.findings);
		const unverified = scan.findings.filter(finding => finding.code === "UNVERIFIED_COVER");

		expect(unverified.filter(finding => finding.sealed)).toHaveLength(1);
		expect(unverified.some(finding => !finding.sealed)).toBe(true);
		expect(lines).toEqual(["UNVERIFIED_COVER key=a branch=b1", "CLAIM_LOST branch=b2"]);
		expect(attentionLines([...scan.findings, ...scan.findings])).toEqual(lines);
	});

	test("omits seal-only findings from the board", () => {
		const finding: HealthFinding = {
			code: "NO_CONTRACT",
			message: "No contract exists for this campaign.",
			severity: "blocker",
			sealed: true,
		};
		expect(attentionLines([finding])).toEqual([]);
	});
});
