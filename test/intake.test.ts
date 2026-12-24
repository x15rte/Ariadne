import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG, type AriadneConfig } from "../src/ariadne/config";
import {
	reportIntake,
	verifyIntake,
	type ReportContext,
	type ReportIntakeResult,
	type ReportRequest,
	type VerifyContext,
} from "../src/ariadne/intake";
import { parseReportDraft } from "../src/ariadne/report-draft";
import {
	AriadneError,
	initialState,
	type AriadneEventInput,
	type AriadneState,
	type Branch,
	type Entity,
	type Evidence,
} from "../src/ariadne/ledger";

const NOW = 1_700_000_000_000;

function makeState(branches: readonly Branch[] = []): AriadneState {
	const state = initialState({
		campaignId: "campaign",
		sessionId: "session",
		directorAgentId: "Main",
		autonomy: "autopilot",
		now: NOW,
	});
	return {
		...state,
		branches: Object.fromEntries(branches.map(branch => [branch.id, branch])),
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

function makeReportContext(
	state: AriadneState,
	overrides: Partial<ReportContext> = {},
): ReportContext & { events: AriadneEventInput[] } {
	const events: AriadneEventInput[] = [];
	let nextId = 0;
	return {
		state,
		config: DEFAULT_CONFIG,
		now: NOW,
		agents: [],
		newId: () => `id-${(nextId += 1)}`,
		append: event => events.push(event),
		events,
		...overrides,
	};
}

function makeVerifyContext(
	state: AriadneState,
	verify: VerifyContext["verify"],
	overrides: Partial<VerifyContext> = {},
): VerifyContext & { events: AriadneEventInput[] } {
	const events: AriadneEventInput[] = [];
	return {
		state: () => state,
		config: DEFAULT_CONFIG,
		now: () => NOW,
		append: event => events.push(event),
		verify,
		events,
		...overrides,
	};
}

function report(
	branch: Branch,
	request: Partial<ReportRequest>,
	context: ReportContext,
): ReportIntakeResult {
	return reportIntake(branch, { acceptDraft: false, ...request }, context);
}

function errorOf(run: () => unknown): AriadneError {
	try {
		run();
	} catch (error) {
		if (error instanceof AriadneError) return error;
		throw error;
	}
	throw new Error("Expected AriadneError");
}

function config(overrides: Partial<AriadneConfig>): AriadneConfig {
	return { ...DEFAULT_CONFIG, ...overrides };
}

describe("report intake", () => {
	test("a stale claim token appends the correction note and rejects the result", () => {
		const branch = makeBranch({
			status: "checkpointed",
			claim: {
				token: "token-1",
				acquiredAt: NOW - 100,
				renewedAt: NOW - 100,
				expiresAt: NOW - 1,
			},
		});
		const context = makeReportContext(makeState([branch]));

		const error = errorOf(() =>
			report(branch, { outcome: "progress", summary: "late", claimToken: "token-1" }, context),
		);

		expect(error.code).toBe("CLAIM_LOST");
		expect(error.message).toBe("The claim for b1 is lost; the result was discarded.");
		expect(context.events).toEqual([
			{
				type: "note",
				note: {
					at: NOW,
					kind: "correction",
					text: "CLAIM_LOST: a late result for b1 was discarded.",
					author: "director",
				},
			},
		]);
	});

	test("an identical delivery is rejected before it mutates state", () => {
		const prior: Branch["attempts"][number] = {
			at: NOW - 10,
			angle: "angle-b1",
			outcome: "progress",
			summary: "same delivery",
			facts: [],
			evidence: [],
			candidateIntents: [],
		};
		const branch = makeBranch({ status: "checkpointed", attempts: [prior] });
		const context = makeReportContext(makeState([branch]));

		const error = errorOf(() =>
			report(branch, { outcome: "progress", summary: "same delivery" }, context),
		);

		expect(error.code).toBe("DUPLICATE_DELIVERY");
		expect(context.events).toEqual([]);
	});

	test("a verified sibling turns a report into a crosscheck and resolves the intent", () => {
		const winner = makeBranch({
			id: "b0",
			status: "covered",
			verified: true,
			evidence: [{ kind: "path", value: "proof.txt", sha256: "abc" }],
		});
		const branch = makeBranch({
			status: "running",
			intentId: "intent-1",
			claim: {
				token: "token-1",
				acquiredAt: NOW - 100,
				renewedAt: NOW - 100,
				expiresAt: NOW + 100,
			},
			draft: {
				at: NOW - 50,
				outcome: "progress",
				summary: "stale draft",
				evidence: [],
				facts: [],
				candidateIntents: [],
			},
			evidence: [{ kind: "command", value: "old-check" }],
		});
		const state = makeState([winner, branch]);
		state.intents["intent-1"] = {
			id: "intent-1",
			key: "a",
			scope: "Prove a",
			angle: "angle-b1",
			provenance: "director",
			status: "claimed",
			createdAt: NOW - 100,
			updatedAt: NOW - 100,
			branchId: "b1",
		};
		const context = makeReportContext(state);

		const result = report(
			branch,
			{ outcome: "covered", summary: "independent proof", evidence: ["path:proof.txt"] },
			context,
		);

		if (result.kind !== "crosscheck") throw new Error("Expected a crosscheck result");
		expect(result.winnerId).toBe("b0");
		expect(result.crosscheck).toEqual({
			at: NOW,
			siblingBranchId: "b0",
			agreement: "agree",
			evidence: [{ kind: "path", value: "proof.txt" }],
			note: "independent proof",
		});
		expect(result.branch.status).toBe("crosscheck");
		expect(result.branch.leaseUntil).toBe(0);
		expect(result.branch.claim).toBeUndefined();
		expect(result.branch.draft).toBeUndefined();
		expect(result.branch.disposition).toBe("independent proof");
		expect(result.branch.evidence).toEqual([
			{ kind: "command", value: "old-check" },
			{ kind: "path", value: "proof.txt" },
		]);
		expect(result.intent?.status).toBe("resolved");
		expect(context.events).toHaveLength(1);
		expect(context.events[0]).toMatchObject({
			type: "crosscheck",
			branch: { status: "crosscheck" },
			intent: { id: "intent-1", status: "resolved" },
		});
	});

	test("a progress report renews the claim and preserves the stage change time", () => {
		const branch = makeBranch({
			status: "running",
			tier: "good",
			spawn: {
				at: NOW - 100,
				agentId: "worker",
				model: "p/m",
				tier: "fast",
				usage: { tokens: 5 },
			},
			claim: {
				token: "token-1",
				ownerAgentId: "worker",
				acquiredAt: NOW - 100,
				renewedAt: NOW - 100,
				expiresAt: NOW + 500,
			},
			checkpoint: {
				at: NOW - 50,
				stage: "map",
				stageChangedAt: NOW - 40,
				evidence: [],
				facts: [],
				nextStep: "old step",
			},
		});
		const context = makeReportContext(makeState([branch]), {
			config: config({ staleAfterMs: 100 }),
			agents: [
				{ id: "worker", name: "b1", kind: "sub", status: "running", running: true, parentId: "Main" },
			],
		});

		const result = report(
			branch,
			{
				outcome: "progress",
				summary: "mapped the service",
				stage: "map",
				nextAngle: "angle-next",
				evidence: ["cmd:scan"],
			},
			context,
		);

		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.branch.status).toBe("running");
		expect(result.attempt.outcome).toBe("progress");
		expect(result.attempt.model).toBe("p/m");
		expect(result.attempt.tier).toBe("fast");
		expect(result.attempt.usage).toEqual({ tokens: 5 });
		expect(result.attempt.evidence).toEqual([{ kind: "command", value: "scan" }]);
		expect(result.checkpoint.stage).toBe("map");
		expect(result.checkpoint.stageChangedAt).toBe(NOW - 40);
		expect(result.checkpoint.nextStep).toBe("angle-next");
		expect(result.branch.claim?.token).toBe("token-1");
		expect(result.branch.claim?.expiresAt).toBe(NOW + 100);
		expect(result.branch.leaseUntil).toBe(NOW + 100);
		expect(context.events.map(event => event.type)).toEqual(["checkpoint"]);
	});

	test("a checkpoint without a running worker is checkpointed and acquires a claim", () => {
		const branch = makeBranch({ status: "open" });
		const context = makeReportContext(makeState([branch]));

		const result = report(branch, { outcome: "progress", summary: "still working" }, context);

		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.branch.status).toBe("checkpointed");
		expect(result.checkpoint.stage).toBe("still working");
		expect(result.checkpoint.nextStep).toBe("still working");
		expect(result.branch.claim).toBeDefined();
		expect(result.branch.leaseUntil).toBe(0);
	});

	test("a recon checkpoint records observations after the checkpoint", () => {
		const branch = makeBranch({ role: "recon", status: "open" });
		const context = makeReportContext(makeState([branch]));

		const result = report(
			branch,
			{ outcome: "progress", summary: "mapped", candidateIntents: ["inspect the parser"] },
			context,
		);

		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.branch.status).toBe("checkpointed");
		expect(result.branch.claim?.token).toBe("id-1");
		expect(result.observations).toEqual([
			{
				id: "id-2",
				text: "inspect the parser",
				branchId: "b1",
				attemptAt: NOW,
				status: "open",
			},
		]);
		expect(context.events.map(event => event.type)).toEqual(["checkpoint", "observation"]);
	});

	test("a paused report against a verified winner becomes a crosscheck without a kill", () => {
		const winner = makeBranch({ id: "b0", status: "covered", verified: true });
		const branch = makeBranch({
			status: "running",
			spawn: { at: NOW - 100, agentId: "worker" },
		});
		const context = makeReportContext(makeState([winner, branch]), {
			agents: [
				{ id: "worker", name: "b1", kind: "sub", status: "running", running: true, parentId: "Main" },
			],
		});

		const result = report(branch, { outcome: "paused", summary: "chair pause" }, context);

		if (result.kind !== "crosscheck") throw new Error("Expected a crosscheck result");
		expect(result.crosscheck.agreement).toBe("unknown");
		expect(result.branch.status).toBe("crosscheck");
		expect(result.branch.pausedReason).toBe("chair pause");
		expect(context.events.map(event => event.type)).toEqual(["crosscheck"]);
	});

	test("a terminal report releases the claim and resolves the intent", () => {
		const branch = makeBranch({
			status: "checkpointed",
			intentId: "intent-1",
			claim: {
				token: "token-1",
				ownerAgentId: "worker",
				acquiredAt: NOW - 100,
				renewedAt: NOW - 100,
				expiresAt: NOW + 100,
			},
			evidence: [{ kind: "command", value: "old-check" }],
		});
		const state = makeState([branch]);
		state.intents["intent-1"] = {
			id: "intent-1",
			key: "a",
			scope: "Prove a",
			angle: "angle-b1",
			provenance: "director",
			status: "claimed",
			createdAt: NOW - 100,
			updatedAt: NOW - 100,
			branchId: "b1",
		};
		const context = makeReportContext(state);

		const result = report(
			branch,
			{ outcome: "blocked", summary: "external blocker", evidence: ["cmd:test"] },
			context,
		);

		if (result.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(result.branch.status).toBe("blocked");
		expect(result.branch.leaseUntil).toBe(0);
		expect(result.branch.claim).toBeUndefined();
		expect(result.branch.disposition).toBe("external blocker");
		expect(result.branch.evidence).toEqual([
			{ kind: "command", value: "old-check" },
			{ kind: "command", value: "test" },
		]);
		expect(result.intent?.status).toBe("resolved");
		expect(result.observations).toEqual([]);
		expect(context.events.map(event => event.type)).toEqual(["attempt"]);
		expect(context.events[0]).toMatchObject({ intent: { status: "resolved" } });
	});

	test("a recon terminal report records candidate observations after the attempt", () => {
		const branch = makeBranch({ role: "recon", status: "running" });
		const context = makeReportContext(makeState([branch]));

		const result = report(
			branch,
			{
				outcome: "covered",
				summary: "mapped the surface",
				evidence: ["path:proof.txt"],
				candidateIntents: ["inspect the parser", "retry the loader"],
			},
			context,
		);

		if (result.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(result.observations).toEqual([
			{
				id: "id-1",
				text: "inspect the parser",
				branchId: "b1",
				attemptAt: NOW,
				status: "open",
			},
			{
				id: "id-2",
				text: "retry the loader",
				branchId: "b1",
				attemptAt: NOW,
				status: "open",
			},
		]);
		expect(result.branch.status).toBe("covered");
		expect(context.events.map(event => event.type)).toEqual(["attempt", "observation"]);
		expect(context.events[1]).toEqual({ type: "observation", observations: result.observations });
	});

	test("accepting a draft builds the attempt from the draft and removes it", () => {
		const branch = makeBranch({
			status: "running",
			draft: {
				at: NOW - 50,
				outcome: "covered",
				summary: "Structured proof",
				evidence: ["path:proof.txt"],
				facts: [{ text: "proof exists", evidence: [] }],
				candidateIntents: ["inspect proof.txt"],
			},
		});
		const context = makeReportContext(makeState([branch]));

		const result = report(branch, { acceptDraft: true }, context);

		if (result.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(result.attempt.outcome).toBe("covered");
		expect(result.attempt.summary).toBe("Structured proof");
		expect(result.attempt.evidence).toEqual([{ kind: "path", value: "proof.txt" }]);
		expect(result.attempt.facts).toEqual([
			{
				id: "id-1",
				text: "proof exists",
				status: "observed",
				kind: "fact",
				keyId: "a",
				evidence: [{ kind: "path", value: "proof.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
		]);
		expect(result.branch.draft).toBeUndefined();
		const event = context.events[0];
		if (event?.type !== "attempt") throw new Error("Expected an attempt event");
		expect(event.branch.draft).toBeUndefined();
	});

	test("an unverified cover can be downgraded by a blocked report", () => {
		const branch = makeBranch({
			status: "covered",
			evidence: [{ kind: "path", value: "proof.txt" }],
			disposition: "first pass",
		});
		const context = makeReportContext(makeState([branch]));

		const result = report(branch, { outcome: "blocked", summary: "thin proof" }, context);

		if (result.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(result.branch.status).toBe("blocked");
		expect(result.branch.disposition).toBe("thin proof");
		expect(result.branch.evidence).toEqual([{ kind: "path", value: "proof.txt" }]);
		expect(result.branch.verified).toBe(false);
	});

	test("paused waits for the worker to abort and then records the pause reason", () => {
		const branch = makeBranch({
			status: "running",
			spawn: { at: NOW - 100, agentId: "worker" },
		});
		const running = makeReportContext(makeState([branch]), {
			agents: [
				{ id: "worker", name: "b1", kind: "sub", status: "running", running: true, parentId: "Main" },
			],
		});

		const error = errorOf(() => report(branch, { outcome: "paused", summary: "chair pause" }, running));
		expect(error.code).toBe("PAUSE_REQUIRES_KILL");
		expect(error.message).toBe("Kill worker worker before reporting paused.");
		expect(running.events).toEqual([]);

		const aborted = makeReportContext(makeState([branch]), {
			agents: [
				{ id: "worker", name: "b1", kind: "sub", status: "aborted", parentId: "Main" },
			],
		});
		const result = report(branch, { outcome: "paused", summary: "chair pause" }, aborted);
		if (result.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(result.branch.status).toBe("paused");
		expect(result.branch.pausedReason).toBe("chair pause");
		expect(result.branch.disposition).toBe("chair pause");
	});

	test("report validation rejects frozen, terminal, invalid, and unsupported deliveries", () => {
		const frozen = makeBranch({ status: "covered", verified: true });
		expect(errorOf(() => report(frozen, { outcome: "progress", summary: "late" }, makeReportContext(makeState([frozen])))).code).toBe("FROZEN");

		const terminal = makeBranch({ status: "blocked" });
		expect(errorOf(() => report(terminal, { outcome: "progress", summary: "late" }, makeReportContext(makeState([terminal])))).code).toBe("TERMINAL_BRANCH");

		const open = makeBranch();
		const context = makeReportContext(makeState([open]));
		expect(errorOf(() => report(open, { outcome: "maybe", summary: "bad" }, context)).code).toBe("OUTCOME_INVALID");
		expect(errorOf(() => report(open, { summary: "missing outcome" }, context)).code).toBe("INVALID_INPUT");
		expect(errorOf(() => report(open, { outcome: "progress", summary: "bad review", review: "meh" }, context)).code).toBe("REVIEW_INVALID");
		expect(errorOf(() => reportIntake(open, { acceptDraft: true }, context)).code).toBe("DRAFT_NOT_FOUND");
		expect(errorOf(() => report(open, { outcome: "covered", summary: "no path", evidence: ["cmd:test"] }, context)).code).toBe("COVER_NEEDS_PATH");
		expect(errorOf(() => report(open, { outcome: "refuted", summary: "no evidence" }, context)).code).toBe("REFUTE_NEEDS_EVIDENCE");
		expect(context.events).toEqual([]);
	});

});

describe("verify intake", () => {
	test("an oversized file appends a correction note and throws", async () => {
		const branch = makeBranch({
			status: "covered",
			attempts: [
				{
					at: NOW - 50,
					angle: "angle-b1",
					outcome: "covered",
					summary: "proof",
					facts: [],
					evidence: [{ kind: "path", value: "big.txt" }],
					candidateIntents: [],
				},
			],
		});
		const context = makeVerifyContext(
			makeState([branch]),
			async () => ({
				verified: false,
				evidence: [{ kind: "path", value: "big.txt", note: "too large" }],
				oversized: { path: "big.txt", size: 12, maxBytes: 4 },
			}),
			{ config: config({ evidenceMaxBytes: 4 }) },
		);

		let error: AriadneError | undefined;
		try {
			await verifyIntake(branch, {}, context);
		} catch (caught) {
			if (!(caught instanceof AriadneError)) throw caught;
			error = caught;
		}

		expect(error?.code).toBe("EVIDENCE_TOO_LARGE");
		expect(error?.message).toBe("big.txt is 12 bytes; the cap is 4.");
		expect(context.events).toEqual([
			{
				type: "note",
				note: {
					at: NOW,
					kind: "correction",
					text: "EVIDENCE_TOO_LARGE: big.txt is 12 bytes; the cap is 4.",
					author: "director",
				},
			},
		]);
	});

	test("an unverified result leaves the branch untouched", async () => {
		const branch = makeBranch({
			status: "covered",
			attempts: [
				{
					at: NOW - 50,
					angle: "angle-b1",
					outcome: "covered",
					summary: "proof",
					facts: [],
					evidence: [{ kind: "path", value: "missing.txt" }],
					candidateIntents: [],
				},
			],
		});
		const context = makeVerifyContext(makeState([branch]), async () => ({
			verified: false,
			evidence: [{ kind: "path", value: "missing.txt", note: "missing" }],
		}));

		const result = await verifyIntake(branch, {}, context);

		expect(result).toEqual({
			kind: "unverified",
			evidence: [{ kind: "path", value: "missing.txt", note: "missing" }],
		});
		expect(context.events).toEqual([]);
	});

	test("verify hashes the covering attempt, dedupes evidence, and returns live siblings", async () => {
		const branch = makeBranch({
			status: "covered",
			claim: {
				token: "token-1",
				acquiredAt: NOW - 100,
				renewedAt: NOW - 100,
				expiresAt: NOW + 100,
			},
			evidence: [{ kind: "command", value: "context" }],
			attempts: [
				{
					at: NOW - 80,
					angle: "angle-b1",
					outcome: "progress",
					summary: "older",
					facts: [],
					evidence: [{ kind: "path", value: "older-missing" }],
					candidateIntents: [],
				},
				{
					at: NOW - 50,
					angle: "angle-b1",
					outcome: "covered",
					summary: "proof",
					facts: [],
					evidence: [{ kind: "path", value: "proof.txt" }],
					candidateIntents: [],
				},
			],
		});
		const sibling = makeBranch({
			id: "b2",
			status: "running",
			createdAt: NOW - 90,
			claim: {
				token: "token-2",
				acquiredAt: NOW - 100,
				renewedAt: NOW - 100,
				expiresAt: NOW + 100,
			},
		});
		const otherKey = makeBranch({ id: "b3", covers: "b", status: "open", createdAt: NOW - 80 });
		const terminal = makeBranch({ id: "b4", status: "blocked", createdAt: NOW - 70 });
		let received: readonly Evidence[] = [];
		let receivedMaxBytes: number | undefined;
		const context = makeVerifyContext(
			makeState([branch, sibling, otherKey, terminal]),
			async (evidence, options) => {
				received = evidence;
				receivedMaxBytes = options.maxBytes;
				return {
					verified: true,
					evidence: [{ kind: "path", value: "proof.txt", sha256: "abc" }],
				};
			},
			{ config: config({ evidenceMaxBytes: 10_000 }) },
		);

		const result = await verifyIntake(
			branch,
			{ evidence: ["path:proof.txt", "cmd:check"] },
			context,
		);

		const expectedEvidence: Evidence[] = [
			{ kind: "path", value: "proof.txt" },
			{ kind: "command", value: "check" },
		];
		expect(received).toEqual(expectedEvidence);
		expect(receivedMaxBytes).toBe(10_000);
		if (result.kind !== "verified") throw new Error("Expected a verified result");
		expect(result.evidence).toEqual([{ kind: "path", value: "proof.txt", sha256: "abc" }]);
		expect(result.siblings.map(item => item.id)).toEqual(["b2"]);
		expect(result.branch.verified).toBe(true);
		expect(result.branch.leaseUntil).toBe(0);
		expect(result.branch.claim).toBeUndefined();
		expect(result.branch.evidence).toEqual([
			{ kind: "command", value: "context" },
			{ kind: "path", value: "proof.txt", sha256: "abc" },
		]);
		expect(context.events).toHaveLength(1);
		expect(context.events[0]).toMatchObject({
			type: "verify",
			branch: { id: "b1", verified: true, leaseUntil: 0 },
		});
	});

	test("reads the clock and sibling state after hashing", async () => {
		const branch = makeBranch({
			status: "covered",
			attempts: [
				{
					at: NOW - 50,
					angle: "angle-b1",
					outcome: "covered",
					summary: "proof",
					facts: [],
					evidence: [{ kind: "path", value: "proof.txt" }],
					candidateIntents: [],
				},
			],
		});
		const state = makeState([branch]);
		let now = NOW;
		const context = makeVerifyContext(
			state,
			async () => {
				now = NOW + 100;
				state.branches = {
					...state.branches,
					b2: makeBranch({ id: "b2", status: "running", createdAt: NOW - 40 }),
				};
				return { verified: true, evidence: [{ kind: "path", value: "proof.txt", sha256: "abc" }] };
			},
			{ now: () => now },
		);

		const result = await verifyIntake(branch, {}, context);

		if (result.kind !== "verified") throw new Error("Expected a verified result");
		expect(result.branch.updatedAt).toBe(NOW + 100);
		expect(result.siblings.map(item => item.id)).toEqual(["b2"]);
	});

	test("a key with a verified cover and a branch without a covering attempt are rejected", async () => {
		const winner = makeBranch({
			id: "b0",
			status: "covered",
			verified: true,
			evidence: [{ kind: "path", value: "proof.txt", sha256: "abc" }],
		});
		const branch = makeBranch({ status: "covered" });
		let calls = 0;
		const context = makeVerifyContext(makeState([winner, branch]), async () => {
			calls += 1;
			return { verified: false, evidence: [] };
		});

		const error = await verifyIntake(branch, {}, context).catch(caught => caught);
		expect(error).toBeInstanceOf(AriadneError);
		expect((error as AriadneError).code).toBe("KEY_COVERED");
		expect((error as AriadneError).message).toBe(
			"Key a already has a verified cover at b0; record a crosscheck instead.",
		);
		expect(calls).toBe(0);

		const empty = makeBranch({ id: "b5", status: "covered" });
		const emptyContext = makeVerifyContext(makeState([empty]), async () => {
			calls += 1;
			return { verified: false, evidence: [] };
		});
		const missing = await verifyIntake(empty, {}, emptyContext).catch(caught => caught);
		expect((missing as AriadneError).code).toBe("NOT_COVERED");
		expect((missing as AriadneError).message).toBe("Branch b5 has no covering attempt.");
		expect(calls).toBe(0);
	});
});

describe("report fact metadata", () => {
	test("object facts carry ids, observed status, default kind, keyId, and normalized metadata", () => {
		const branch = makeBranch({ status: "running" });
		const context = makeReportContext(makeState([branch]));

		const result = report(
			branch,
			{
				outcome: "progress",
				summary: "metadata",
				evidence: ["path:proof.txt"],
				facts: [
					{
						text: "structured fact",
						kind: "delta",
						tags: [" Foo ", "foo", "BAR"],
						entityRefs: [" Host:web ", "Host:web", "svc"],
					},
					"string fact",
				],
			},
			context,
		);

		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.attempt.facts).toEqual([
			{
				id: "id-1",
				text: "structured fact",
				status: "observed",
				kind: "delta",
				keyId: "a",
				tags: ["foo", "bar"],
				entityRefs: ["Host:web", "svc"],
				evidence: [{ kind: "path", value: "proof.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
			{
				id: "id-2",
				text: "string fact",
				status: "observed",
				kind: "fact",
				keyId: "a",
				evidence: [{ kind: "path", value: "proof.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
		]);
		expect(result.checkpoint.facts).toEqual(result.attempt.facts);
	});

	test("a keyless branch omits keyId from its facts", () => {
		const branch = makeBranch({ covers: "", status: "running" });
		const context = makeReportContext(makeState([branch]));

		const result = report(
			branch,
			{
				outcome: "progress",
				summary: "keyless",
				evidence: ["path:proof.txt"],
				facts: [{ text: "unbound fact" }],
			},
			context,
		);

		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.attempt.facts).toEqual([
			{
				id: "id-1",
				text: "unbound fact",
				status: "observed",
				kind: "fact",
				evidence: [{ kind: "path", value: "proof.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
		]);
		expect(result.attempt.facts[0]).not.toHaveProperty("keyId");
	});

	test("invalid fact metadata throws INVALID_INPUT without appending an event", () => {
		const cases: Record<string, unknown>[] = [
			{ kind: "bogus" },
			{ tags: "not-an-array" },
			{ tags: ["ok", 1] },
			{ tags: ["  "] },
			{ entityRefs: "not-an-array" },
			{ entityRefs: ["ok", ""] },
		];
		for (const metadata of cases) {
			const branch = makeBranch({ status: "running" });
			const context = makeReportContext(makeState([branch]));
			const error = errorOf(() =>
				report(
					branch,
					{
						outcome: "progress",
						summary: "invalid metadata",
						evidence: ["path:proof.txt"],
						facts: [{ text: "bad fact", ...metadata }],
					},
					context,
				),
			);
			expect(error.code).toBe("INVALID_INPUT");
			expect(context.events).toEqual([]);
		}
	});

	test("duplicate delivery compares fact text and evidence, not generated ids", () => {
		const prior: Branch["attempts"][number] = {
			at: NOW - 10,
			angle: "angle-b1",
			outcome: "progress",
			summary: "same delivery",
			facts: [
				{
					id: "old-fact-id",
					text: "same fact",
					status: "observed",
					kind: "fact",
					keyId: "a",
					evidence: [{ kind: "path", value: "proof.txt" }],
					provenance: { branchId: "b1", attemptAt: NOW - 10 },
				},
			],
			evidence: [{ kind: "path", value: "proof.txt" }],
			candidateIntents: [],
		};
		const branch = makeBranch({ status: "checkpointed", attempts: [prior] });
		const context = makeReportContext(makeState([branch]));

		const error = errorOf(() =>
			report(
				branch,
				{
					outcome: "progress",
					summary: "same delivery",
					evidence: ["path:proof.txt"],
					facts: [{ text: "same fact" }],
				},
				context,
			),
		);

		expect(error.code).toBe("DUPLICATE_DELIVERY");
		expect(context.events).toEqual([]);
	});

	test("parseReportDraft preserves optional fact metadata and omits absent fields", () => {
		const draft = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: {
					status: "blocked",
					summary: "Draft metadata",
					evidence: ["path:proof.txt"],
					facts: [
						{
							text: "with metadata",
							kind: "negative",
							tags: [" Foo ", "foo"],
							entityRefs: [" Host:web "],
						},
						{ text: "plain" },
					],
				},
			},
		});

		expect(draft?.facts).toEqual([
			{
				text: "with metadata",
				evidence: ["path:proof.txt"],
				kind: "negative",
				tags: ["Foo", "foo"],
				entityRefs: ["Host:web"],
			},
			{ text: "plain", evidence: ["path:proof.txt"] },
		]);
		expect(draft?.facts[1]).not.toHaveProperty("kind");
		expect(draft?.facts[1]).not.toHaveProperty("tags");
		expect(draft?.facts[1]).not.toHaveProperty("entityRefs");

		const invalid = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: {
					status: "blocked",
					summary: "Invalid metadata",
					evidence: ["path:proof.txt"],
					facts: [{ text: "bad", kind: "bogus" }],
				},
			},
		});
		expect(invalid).toBeUndefined();
	});

	test("acceptDraft records normalized metadata from the draft", () => {
		const draft = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: {
					status: "blocked",
					summary: "Draft metadata",
					evidence: ["path:proof.txt"],
					facts: [
						{
							text: "with metadata",
							kind: "negative",
							tags: [" Foo ", "foo"],
							entityRefs: [" Host:web ", "Host:web"],
						},
					],
				},
			},
		});
		if (draft === undefined) throw new Error("Expected a report draft");
		const branch = makeBranch({ status: "running", draft });
		const context = makeReportContext(makeState([branch]));

		const result = report(branch, { acceptDraft: true }, context);

		if (result.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(result.attempt.facts).toEqual([
			{
				id: "id-1",
				text: "with metadata",
				status: "observed",
				kind: "negative",
				keyId: "a",
				tags: ["foo"],
				entityRefs: ["Host:web"],
				evidence: [{ kind: "path", value: "proof.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
		]);
	});
});

describe("report debrief", () => {
	test("parseReportDraft preserves debrief items with inherited and own evidence", () => {
		const draft = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: {
					status: "blocked",
					summary: "Debrief draft",
					evidence: ["path:report.txt"],
					debrief: {
						falsifiedClaims: [
							{ text: "claim with own", evidence: ["cmd:check"] },
							{ text: "claim inherits" },
						],
						observedDeltas: ["string delta", { text: "object delta" }],
					},
				},
			},
		});

		expect(draft?.debrief).toEqual({
			falsifiedClaims: [
				{ text: "claim with own", evidence: ["cmd:check"] },
				{ text: "claim inherits", evidence: ["path:report.txt"] },
			],
			observedDeltas: [
				{ text: "string delta", evidence: ["path:report.txt"] },
				{ text: "object delta", evidence: ["path:report.txt"] },
			],
		});
	});

	test("parseReportDraft keeps evidence-less debrief items and rejects malformed debriefs", () => {
		const inferred = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: {
					status: "progress",
					summary: "No evidence",
					debrief: {
						falsifiedClaims: [{ text: "unsupported claim" }],
						observedDeltas: ["unsupported delta"],
					},
				},
			},
		});
		expect(inferred?.debrief).toEqual({
			falsifiedClaims: [{ text: "unsupported claim", evidence: [] }],
			observedDeltas: [{ text: "unsupported delta", evidence: [] }],
		});

		const malformed: unknown[] = [
			{ debrief: "not an object" },
			{ debrief: { falsifiedClaims: "not an array" } },
			{ debrief: { observedDeltas: [{ text: "bad evidence", evidence: ["inline notes"] }] } },
			{ debrief: { falsifiedClaims: [{ text: "" }] } },
		];
		for (const extra of malformed) {
			const draft = parseReportDraft({
				at: NOW,
				structuredOutput: {
					data: { status: "progress", summary: "Malformed", ...(extra as Record<string, unknown>) },
				},
			});
			expect(draft).toBeUndefined();
		}
	});

	test("a refuted attempt derives one negative entry; blocked and exhausted do not", () => {
		const refutedBranch = makeBranch({ status: "running" });
		const refutedContext = makeReportContext(makeState([refutedBranch]));
		const refuted = report(
			refutedBranch,
			{ outcome: "refuted", summary: "counterexample", evidence: ["cmd:check"] },
			refutedContext,
		);
		if (refuted.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(refuted.attempt.facts).toEqual([
			{
				id: "id-1",
				text: "counterexample",
				status: "refuted",
				kind: "negative",
				keyId: "a",
				evidence: [{ kind: "command", value: "check" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
		]);

		for (const outcome of ["blocked", "exhausted"] as const) {
			const branch = makeBranch({ status: "running" });
			const context = makeReportContext(makeState([branch]));
			const result = report(
				branch,
				{ outcome, summary: `${outcome} report`, evidence: ["cmd:check"] },
				context,
			);
			if (result.kind !== "attempt") throw new Error("Expected an attempt result");
			expect(result.attempt.facts).toEqual([]);
		}
	});

	test("debrief entries derive negative and delta facts with inherited, own, and inferred evidence", () => {
		const branch = makeBranch({ status: "running" });
		const context = makeReportContext(makeState([branch]));
		const result = report(
			branch,
			{
				outcome: "progress",
				summary: "Debrief entries",
				evidence: ["path:report.txt"],
				debrief: {
					falsifiedClaims: [
						{ text: "claim with own", evidence: ["cmd:check"] },
						{ text: "claim inherited" },
					],
					observedDeltas: [{ text: "delta inherited" }, { text: "delta with own", evidence: ["path:delta.txt"] }],
				},
			},
			context,
		);
		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.attempt.facts).toEqual([
			{
				id: "id-1",
				text: "claim with own",
				status: "refuted",
				kind: "negative",
				keyId: "a",
				evidence: [{ kind: "command", value: "check" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
			{
				id: "id-2",
				text: "claim inherited",
				status: "refuted",
				kind: "negative",
				keyId: "a",
				evidence: [{ kind: "path", value: "report.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
			{
				id: "id-3",
				text: "delta inherited",
				status: "observed",
				kind: "delta",
				keyId: "a",
				evidence: [{ kind: "path", value: "report.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
			{
				id: "id-4",
				text: "delta with own",
				status: "observed",
				kind: "delta",
				keyId: "a",
				evidence: [{ kind: "path", value: "delta.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
		]);

		const unsupportedBranch = makeBranch({ status: "running" });
		const unsupportedContext = makeReportContext(makeState([unsupportedBranch]));
		const unsupported = report(
			unsupportedBranch,
			{
				outcome: "progress",
				summary: "Inferred debrief",
				debrief: {
					falsifiedClaims: ["unsupported claim"],
					observedDeltas: [{ text: "unsupported delta" }],
				},
			},
			unsupportedContext,
		);
		if (unsupported.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(unsupported.attempt.facts).toEqual([
			{
				id: "id-1",
				text: "unsupported claim",
				status: "inferred",
				kind: "negative",
				keyId: "a",
				evidence: [],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
			{
				id: "id-2",
				text: "unsupported delta",
				status: "inferred",
				kind: "delta",
				keyId: "a",
				evidence: [],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
		]);
	});

	test("a keyless branch debrief omits keyId and malformed debrief throws without appending", () => {
		const branch = makeBranch({ covers: "", status: "running" });
		const context = makeReportContext(makeState([branch]));
		const result = report(
			branch,
			{
				outcome: "progress",
				summary: "Keyless debrief",
				debrief: { falsifiedClaims: [{ text: "no key" }] },
			},
			context,
		);
		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.attempt.facts[0]).toEqual({
			id: "id-1",
			text: "no key",
			status: "inferred",
			kind: "negative",
			evidence: [],
			provenance: { branchId: "b1", attemptAt: NOW },
		});
		expect(result.attempt.facts[0]).not.toHaveProperty("keyId");

		const badBranch = makeBranch({ status: "running" });
		const badContext = makeReportContext(makeState([badBranch]));
		expect(
			errorOf(() =>
				report(
					badBranch,
					{ outcome: "progress", summary: "Bad debrief", debrief: "not an object" },
					badContext,
				),
			).code,
		).toBe("INVALID_INPUT");
		expect(badContext.events).toEqual([]);
	});

	test("duplicate delivery with debrief entries is rejected without appending events", () => {
		const evidence: Evidence[] = [{ kind: "path", value: "report.txt" }];
		const prior: Branch["attempts"][number] = {
			at: NOW - 10,
			angle: "angle-b1",
			outcome: "progress",
			summary: "debrief delivery",
			facts: [
				{
					id: "old-claim",
					text: "claim",
					status: "refuted",
					kind: "negative",
					keyId: "a",
					evidence,
					provenance: { branchId: "b1", attemptAt: NOW - 10 },
				},
				{
					id: "old-delta",
					text: "delta",
					status: "observed",
					kind: "delta",
					keyId: "a",
					evidence,
					provenance: { branchId: "b1", attemptAt: NOW - 10 },
				},
			],
			evidence,
			candidateIntents: [],
		};
		const branch = makeBranch({ status: "checkpointed", attempts: [prior] });
		const context = makeReportContext(makeState([branch]));
		expect(
			errorOf(() =>
				report(
					branch,
					{
						outcome: "progress",
						summary: "debrief delivery",
						evidence: ["path:report.txt"],
						debrief: {
							falsifiedClaims: [{ text: "claim" }],
							observedDeltas: [{ text: "delta" }],
						},
					},
					context,
				),
			).code,
		).toBe("DUPLICATE_DELIVERY");
		expect(context.events).toEqual([]);
	});

	test("acceptDraft records normalized debrief entries from the draft", () => {
		const draft = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: {
					status: "blocked",
					summary: "Draft debrief",
					evidence: ["path:report.txt"],
					debrief: {
						falsifiedClaims: [{ text: "claim", evidence: ["cmd:check"] }],
						observedDeltas: [{ text: "delta" }],
					},
				},
			},
		});
		if (draft === undefined) throw new Error("Expected a report draft");
		const branch = makeBranch({ status: "running", draft });
		const context = makeReportContext(makeState([branch]));
		const result = report(branch, { acceptDraft: true }, context);
		if (result.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(result.attempt.facts).toEqual([
			{
				id: "id-1",
				text: "claim",
				status: "refuted",
				kind: "negative",
				keyId: "a",
				evidence: [{ kind: "command", value: "check" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
			{
				id: "id-2",
				text: "delta",
				status: "observed",
				kind: "delta",
				keyId: "a",
				evidence: [{ kind: "path", value: "report.txt" }],
				provenance: { branchId: "b1", attemptAt: NOW },
			},
		]);
	});
});

describe("report entity draft", () => {
	test("parseReportDraft normalizes Entity identity, props, and evidence", () => {
		const draft = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: {
					status: "progress",
					summary: "Entity draft",
					evidence: ["path:report.txt"],
					entities: [
						{
							type: " Host ",
							key: " Web   01 ",
							props: { os: "linux", ports: [80, 443], meta: { role: "edge", active: true } },
						},
						{
							type: "SERVICE",
							key: "http",
							props: { banner: "nginx" },
							evidence: ["cmd:curl -sI"],
						},
					],
				},
			},
		});
		expect(draft?.entities).toEqual([
			{
				type: "host",
				key: "Web 01",
				props: { os: "linux", ports: [80, 443], meta: { role: "edge", active: true } },
				evidence: ["path:report.txt"],
			},
			{
				type: "service",
				key: "http",
				props: { banner: "nginx" },
				evidence: ["cmd:curl -sI"],
			},
		]);

		const without = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: { status: "progress", summary: "No entities", evidence: ["path:report.txt"] },
			},
		});
		expect(without).toBeDefined();
		expect(without).not.toHaveProperty("entities");
	});

	test("parseReportDraft rejects malformed JSON props and secret-like Entity props", () => {
		const base = {
			status: "progress",
			summary: "Bad entity",
			evidence: ["path:report.txt"],
		};
		const badEntities: unknown[] = [
			"not-an-array",
			[{ type: "host", key: "web", props: [] }],
			[{ type: "host", key: "web", props: { nested: { bad: undefined } } }],
			[{ type: "", key: "web", props: {} }],
			[{ type: "host", key: "web", props: { password: "hunter2" } }],
			[{ type: "host", key: "web", props: { note: "Authorization: Bearer abcdef123456" } }],
			[{ type: "host", key: "web", props: { note: "-----BEGIN PRIVATE KEY-----" } }],
			[{ type: "host", key: "web", props: {}, evidence: ["inline notes"] }],
		];
		for (const entities of badEntities) {
			const draft = parseReportDraft({
				at: NOW,
				structuredOutput: { data: { ...base, entities } },
			});
			expect(draft).toBeUndefined();
		}
	});
});

describe("report entity intake", () => {
	const pathEvidence = (name: string): Evidence => ({ kind: "path", value: name });

	test("creates normalized Entities with provenance, inherited evidence, and an entity event", () => {
		const branch = makeBranch({ status: "running" });
		const context = makeReportContext(makeState([branch]));
		const result = report(
			branch,
			{
				outcome: "progress",
				summary: "Found a host",
				evidence: ["path:report.txt"],
				entities: [
					{
						type: " Host ",
						key: " Web   01 ",
						props: { ip: "10.0.0.1", ports: [80, 443], meta: { role: "edge" } },
					},
					{
						type: "SERVICE",
						key: "http",
						props: { banner: "nginx" },
						evidence: ["cmd:curl -sI"],
					},
				],
			},
			context,
		);
		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.entities).toEqual([
			{
				id: "id-1",
				type: "host",
				key: "Web 01",
				identity: "host:Web 01",
				props: { ip: "10.0.0.1", ports: [80, 443], meta: { role: "edge" } },
				provenance: { author: "worker", branchId: "b1", attemptAt: NOW, at: NOW },
				evidence: [{ kind: "path", value: "report.txt" }],
			},
			{
				id: "id-2",
				type: "service",
				key: "http",
				identity: "service:http",
				props: { banner: "nginx" },
				provenance: { author: "worker", branchId: "b1", attemptAt: NOW, at: NOW },
				evidence: [{ kind: "command", value: "curl -sI" }],
			},
		]);
		expect(result.conflicts).toEqual([]);
		expect(result.attempt.entities).toEqual(result.entities);
		expect(context.events.map(event => event.type)).toEqual(["checkpoint", "entity"]);
		const entityEvent = context.events[1];
		expect(entityEvent).toEqual({ type: "entity", entities: result.entities });
	});

	test("merges fill-only scalars, unions arrays, merges nested objects, and reports deterministic conflicts", () => {
		const branch = makeBranch({ status: "running" });
		const existing: Entity = {
			id: "ent-1",
			type: "host",
			key: "Web 01",
			identity: "host:Web 01",
			props: {
				os: "linux",
				ports: [80, 443],
				empty: "",
				note: null,
				service: "http",
				meta: { owner: "alice", region: "us", tags: ["a"], count: 0, enabled: false },
			},
			provenance: { author: "worker", branchId: "b0", attemptAt: NOW - 100, at: NOW - 100 },
			evidence: [pathEvidence("old.txt")],
		};
		const state = { ...makeState([branch]), entities: [existing] };
		const context = makeReportContext(state);
		const result = report(
			branch,
			{
				outcome: "progress",
				summary: "Updated host",
				evidence: ["path:new.txt"],
				entities: [
					{
						type: "HOST",
						key: " Web  01 ",
						props: {
							os: "windows",
							ports: [443, 8443, 8443],
							empty: "filled",
							note: "now set",
							service: "https",
							newKey: "new",
							meta: {
								owner: "bob",
								region: "eu",
								tags: ["a", "b"],
								count: 1,
								enabled: true,
								tier: "edge",
							},
						},
						evidence: ["path:new.txt"],
					},
				],
			},
			context,
		);
		if (result.kind !== "checkpoint") throw new Error("Expected a checkpoint result");
		expect(result.entities).toEqual([
			{
				id: "ent-1",
				type: "host",
				key: "Web 01",
				identity: "host:Web 01",
				props: {
					empty: "filled",
					meta: {
						count: 0,
						enabled: false,
						owner: "alice",
						region: "us",
						tags: ["a", "b"],
						tier: "edge",
					},
					newKey: "new",
					note: "now set",
					os: "linux",
					ports: [80, 443, 8443],
					service: "http",
				},
				provenance: { author: "worker", branchId: "b1", attemptAt: NOW, at: NOW },
				evidence: [pathEvidence("old.txt"), pathEvidence("new.txt")],
			},
		]);
		expect(result.conflicts).toEqual([
			{ identity: "host:Web 01", path: "meta.count", existing: 0, incoming: 1 },
			{ identity: "host:Web 01", path: "meta.enabled", existing: false, incoming: true },
			{ identity: "host:Web 01", path: "meta.owner", existing: "alice", incoming: "bob" },
			{ identity: "host:Web 01", path: "meta.region", existing: "us", incoming: "eu" },
			{ identity: "host:Web 01", path: "os", existing: "linux", incoming: "windows" },
			{ identity: "host:Web 01", path: "service", existing: "http", incoming: "https" },
		]);
		expect(context.events.map(event => event.type)).toEqual(["checkpoint", "entity"]);
	});

	test("rejects secret-like Entity props and malformed Entity shapes before any event", () => {
		const secretCases: Record<string, unknown>[] = [
			{ password: "hunter2" },
			{ api_key: "abcd1234" },
			{ authToken: "plain-token" },
			{ headers: { Cookie: "sid=abc" } },
			{ headers: { Authorization: "Bearer abcdef123456" } },
			{ note: "Bearer abcdef123456" },
			{ note: "Basic dXNlcjpwYXNz" },
			{ note: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature" },
			{ note: "-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----" },
			{ note: "password=hunter2" },
			{ note: "token=abcd" },
			{ sessionId: "session-1" },
		];
		for (const props of secretCases) {
			const branch = makeBranch({ status: "running" });
			const context = makeReportContext(makeState([branch]));
			const error = errorOf(() =>
				report(
					branch,
					{
						outcome: "progress",
						summary: "Secret entity",
						evidence: ["path:report.txt"],
						entities: [{ type: "host", key: "web", props }],
					},
					context,
				),
			);
			expect(error.code).toBe("ENTITY_SECRET_REJECTED");
			expect(error.message).not.toContain("hunter2");
			expect(error.message).not.toContain("abcdef123456");
			expect(error.message).not.toContain("dXNlcjpwYXNz");
			expect(error.message).not.toContain("eyJhbGciOiJIUzI1NiJ9");
			expect(error.message).not.toContain("BEGIN PRIVATE KEY");
			expect(context.events).toEqual([]);
		}

		const shapeCases: [unknown, string][] = [
			["not-an-array", "ENTITY_INVALID"],
			[[{ type: "", key: "web", props: {} }], "ENTITY_INVALID"],
			[[{ type: "host", key: "web", props: [] }], "ENTITY_PROPS_INVALID"],
			[[{ type: "host", key: "web", props: { bad: Number.NaN } }], "ENTITY_PROPS_INVALID"],
			[[{ type: "host", key: "web", props: { bad: () => 1 } }], "ENTITY_PROPS_INVALID"],
			[[{ type: "host", key: "web", props: { __proto__: { polluted: true } } }], "ENTITY_PROPS_INVALID"],
		];
		for (const [entities, code] of shapeCases) {
			const branch = makeBranch({ status: "running" });
			const context = makeReportContext(makeState([branch]));
			const error = errorOf(() =>
				report(
					branch,
					{
						outcome: "progress",
						summary: "Bad entity shape",
						evidence: ["path:report.txt"],
						entities,
					},
					context,
				),
			);
			expect(error.code).toBe(code);
			expect(context.events).toEqual([]);
		}
	});

	test("acceptDraft records Entities from the draft with the same validation", () => {
		const draft = parseReportDraft({
			at: NOW,
			structuredOutput: {
				data: {
					status: "blocked",
					summary: "Draft entity",
					evidence: ["path:report.txt"],
					entities: [
						{
							type: "Host",
							key: "Web 01",
							props: { os: "linux", ports: [443] },
						},
					],
				},
			},
		});
		if (draft === undefined) throw new Error("Expected a report draft");
		const branch = makeBranch({ status: "running", draft });
		const context = makeReportContext(makeState([branch]));
		const result = report(branch, { acceptDraft: true }, context);
		if (result.kind !== "attempt") throw new Error("Expected an attempt result");
		expect(result.entities).toEqual([
			{
				id: "id-1",
				type: "host",
				key: "Web 01",
				identity: "host:Web 01",
				props: { os: "linux", ports: [443] },
				provenance: { author: "worker", branchId: "b1", attemptAt: NOW, at: NOW },
				evidence: [{ kind: "path", value: "report.txt" }],
			},
		]);
		expect(context.events.map(event => event.type)).toEqual(["attempt", "entity"]);
	});
});
