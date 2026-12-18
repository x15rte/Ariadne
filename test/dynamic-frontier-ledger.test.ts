import { describe, expect, test } from "bun:test";
import { createAriadne } from "../src/ariadne/app";
import type { AgentIdentity, SessionEntryLike, ToolResult } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const BASE = 1_700_000_000_000;

interface ClaimView {
	token: string;
	ownerAgentId?: string;
	acquiredAt: number;
	renewedAt: number;
	expiresAt: number;
	lostAt?: number;
	reason?: string;
}

interface CheckpointView {
	at: number;
	stage: string;
	stageChangedAt: number;
	evidence: unknown[];
	facts: unknown[];
	nextStep: string;
}

interface CrosscheckView {
	at: number;
	siblingBranchId?: string;
	agreement: string;
	evidence: unknown[];
	note?: string;
}

interface IntentView {
	id: string;
	key?: string;
	scope: string;
	angle?: string;
	provenance: string;
	parentId?: string;
	status: string;
	reason?: string;
	revisit?: string;
	createdAt: number;
	updatedAt: number;
	branchId?: string;
}

interface LedgerBranchView {
	id: string;
	status: string;
	intentId?: string;
	parentId?: string;
	claim?: ClaimView;
	checkpoint?: CheckpointView;
	crosscheck?: CrosscheckView;
	cancelReason?: string;
	attempts: { outcome: string; summary: string }[];
}

interface LedgerBoardDetails {
	branches: LedgerBranchView[];
	intents: Record<string, IntentView>;
	claims: (ClaimView & { branchId: string })[];
}

async function makeHost(): Promise<FakeHost> {
	const host = new FakeHost({ activeTools: ["read", "bash"], cwd: process.cwd() });
	await createAriadne(host);
	return host;
}

function event(
	seq: number,
	type: string,
	payload: Record<string, unknown>,
	version = 3,
	campaignId = "dynamic-campaign",
): SessionEntryLike {
	return {
		type: "custom",
		customType: "dev.ariadne.event",
		data: {
			v: version,
			campaignId,
			seq,
			at: BASE + seq,
			sessionId: "session-1",
			directorAgentId: "Main",
			type,
			...payload,
		},
	};
}

function contract(): Record<string, unknown> {
	return {
		goal: "Prove the dynamic frontier",
		covers: [
			{ id: "a", description: "Key A", required: true },
			{ id: "b", description: "Key B", required: true },
			{ id: "c", description: "Key C", required: true },
		],
		constraints: [],
		rev: 1,
		at: BASE,
	};
}

function branch(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "b1",
		role: "explore",
		scope: "Inspect the target",
		entryPoints: ["https://target.example"],
		covers: "a",
		angle: "angle-a",
		contractRev: 1,
		status: "open",
		createdAt: BASE,
		updatedAt: BASE,
		leaseUntil: 0,
		attempts: [],
		evidence: [],
		verified: false,
		...overrides,
	};
}

function intent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "i1",
		key: "a",
		scope: "Inspect the target",
		provenance: "fact",
		status: "open",
		createdAt: BASE,
		updatedAt: BASE,
		...overrides,
	};
}

function attempt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		at: BASE + 1,
		angle: "angle-a",
		outcome: "progress",
		summary: "collected the first evidence",
		facts: [],
		evidence: [],
		candidateIntents: [],
		...overrides,
	};
}

async function ok(host: FakeHost, name: string, params: Record<string, unknown> = {}): Promise<ToolResult> {
	const result = await host.runTool(name, params, MAIN);
	if (result.isError === true) throw new Error(`${name} failed: ${result.content}`);
	return result;
}

function details<T>(result: ToolResult): T {
	return result.details as T;
}

function start(host: FakeHost, entries: SessionEntryLike[]): Promise<unknown> {
	host.seedBranch(entries);
	return host.fire("session_start", { agent: MAIN });
}

describe("dynamic frontier ledger", () => {
	test("v3 events round-trip intents, claims, checkpoints, crosschecks, cancels, and resumes", async () => {
		const host = await makeHost();
		const claim: ClaimView = {
			token: "token-b1",
			ownerAgentId: "worker-1",
			acquiredAt: BASE + 10,
			renewedAt: BASE + 11,
			expiresAt: BASE + 20,
		};
		const checkpoint: CheckpointView = {
			at: BASE + 12,
			stage: "recon",
			stageChangedAt: BASE + 5,
			evidence: [{ kind: "path", value: "notes.txt" }],
			facts: [],
			nextStep: "inspect the second endpoint",
		};
		const crosscheck: CrosscheckView = {
			at: BASE + 14,
			siblingBranchId: "b1",
			agreement: "conflict",
			evidence: [{ kind: "path", value: "notes.txt" }],
			note: "the sibling saw a different route",
		};
		const entries = [
			event(1, "mode", { mode: true, autonomy: "autopilot" }),
			event(2, "contract", { contract: contract(), retired: [] }),
			event(3, "intent", { intent: intent() }),
			event(4, "claim", {
				intent: intent({ status: "claimed", updatedAt: BASE + 11, branchId: "b1" }),
				branch: branch({ status: "running", intentId: "i1" }),
				claim,
			}),
			event(5, "checkpoint", {
				intent: intent({ status: "claimed", updatedAt: BASE + 12, branchId: "b1" }),
				branch: branch({ status: "checkpointed", intentId: "i1", claim }),
				checkpoint,
			}),
			event(6, "crosscheck", {
				intent: intent({
					id: "i2",
					key: "b",
					scope: "Inspect the second route",
					provenance: "hint",
					status: "resolved",
					updatedAt: BASE + 14,
					branchId: "b2",
				}),
				branch: branch({ id: "b2", covers: "b", angle: "angle-b", status: "crosscheck", intentId: "i2" }),
				crosscheck,
			}),
			event(7, "cancel", {
				intent: intent({
					id: "i3",
					key: "c",
					scope: "Inspect the third route",
					provenance: "director",
					status: "retired",
					reason: "chair stop",
					updatedAt: BASE + 15,
					branchId: "b3",
				}),
				branch: branch({ id: "b3", covers: "c", angle: "angle-c", status: "running", intentId: "i3" }),
				cancel: { at: BASE + 15, reason: "chair stop", agentId: "worker-3" },
			}),
			event(8, "resume", {
				intent: intent({ status: "claimed", updatedAt: BASE + 16, branchId: "b4" }),
				branch: branch({ id: "b4", status: "running", intentId: "i1", parentId: "b1" }),
				resume: {
					at: BASE + 16,
					intentId: "i1",
					fromBranchId: "b1",
					toBranchId: "b4",
					checkpointPath: "checkpoint.json",
				},
			}),
		];
		await start(host, [entries[0]!, entries[3]!, entries[1]!, entries[7]!, entries[2]!, entries[5]!, entries[4]!, entries[6]!]);

		const data = details<LedgerBoardDetails>(await ok(host, "board", {}));
		expect(Object.keys(data.intents).sort()).toEqual(["i1", "i2", "i3"]);
		expect(data.intents["i1"]?.status).toBe("claimed");
		expect(data.intents["i1"]?.branchId).toBe("b4");
		expect(data.intents["i2"]?.status).toBe("resolved");
		expect(data.intents["i3"]?.status).toBe("retired");
		expect(data.intents["i3"]?.reason).toBe("chair stop");

		const first = data.branches.find(item => item.id === "b1");
		expect(first?.status).toBe("checkpointed");
		expect(first?.claim).toEqual(claim);
		expect(first?.checkpoint).toEqual(checkpoint);
		const sibling = data.branches.find(item => item.id === "b2");
		expect(sibling?.status).toBe("crosscheck");
		expect(sibling?.crosscheck).toEqual(crosscheck);
		const canceled = data.branches.find(item => item.id === "b3");
		expect(canceled?.status).toBe("canceled");
		expect(canceled?.cancelReason).toBe("chair stop");
		expect(canceled?.claim).toBeUndefined();
		const resumed = data.branches.find(item => item.id === "b4");
		expect(resumed?.status).toBe("running");
		expect(resumed?.parentId).toBe("b1");
		expect(resumed?.intentId).toBe("i1");

		expect(data.claims).toEqual([{ branchId: "b1", ...claim }]);
	});

	test("a v2 campaign replays into one synthetic intent per branch and maps active by attempt and liveness", async () => {
		const host = await makeHost();
		host.setAgents([{ id: "worker-2", name: "worker-2", kind: "sub", status: "running", parentId: "Main" }]);
		const entries = [
			event(1, "mode", { mode: true, autonomy: "autopilot" }, 2),
			event(2, "contract", { contract: contract(), retired: [] }, 2),
			event(
				3,
				"open",
				{
					branch: branch({
						id: "b1",
						status: "active",
						spawn: { at: BASE, agentId: "worker-1", tier: "good" },
						attempts: [attempt()],
					}),
				},
				2,
			),
			event(
				4,
				"open",
				{
					branch: branch({
						id: "b2",
						covers: "b",
						angle: "angle-b",
						status: "active",
						spawn: { at: BASE, agentId: "worker-2", tier: "good" },
					}),
				},
				2,
			),
			event(
				5,
				"open",
				{
					branch: branch({
						id: "b3",
						covers: "c",
						angle: "angle-c",
						status: "covered",
						verified: true,
						disposition: "covered by the third route",
						attempts: [attempt({ outcome: "covered", summary: "covered the third route" })],
					}),
				},
				2,
			),
			event(
				6,
				"open",
				{
					branch: branch({
						id: "b4",
						covers: "a",
						angle: "angle-d",
						status: "active",
						spawn: { at: BASE, agentId: "worker-4", tier: "fast" },
					}),
				},
				2,
			),
		];
		host.seedBranch(entries);

		await host.fire("session_start", { agent: MAIN });
		const data = details<LedgerBoardDetails>(await ok(host, "board", {}));

		expect(Object.keys(data.intents).sort()).toEqual(["legacy-b1", "legacy-b2", "legacy-b3", "legacy-b4"]);
		const first = data.intents["legacy-b1"];
		expect(first?.key).toBe("a");
		expect(first?.provenance).toBe("director");
		expect(first?.branchId).toBe("b1");
		expect(first?.status).toBe("claimed");
		expect(data.intents["legacy-b3"]?.status).toBe("resolved");
		expect(data.intents["legacy-b3"]?.key).toBe("c");

		const branches = new Map(data.branches.map(item => [item.id, item]));
		expect(branches.get("b1")?.status).toBe("checkpointed");
		expect(branches.get("b1")?.intentId).toBe("legacy-b1");
		expect(branches.get("b1")?.attempts[0]?.summary).toBe("collected the first evidence");
		expect(branches.get("b2")?.status).toBe("running");
		expect(branches.get("b2")?.intentId).toBe("legacy-b2");
		expect(branches.get("b4")?.status).toBe("checkpointed");
		expect(branches.get("b4")?.intentId).toBe("legacy-b4");
		expect(branches.get("b3")?.status).toBe("covered");
		expect(branches.get("b3")?.attempts[0]?.outcome).toBe("covered");
		expect(host.branchEntries.slice(0, entries.length).map(entry => JSON.stringify(entry))).toEqual(
			entries.map(entry => JSON.stringify(entry)),
		);
		const appended = host.branchEntries.slice(entries.length);
		expect(appended).toHaveLength(1);
		expect(appended[0]?.type).toBe("custom_message");
		expect(appended[0]?.customType).toBe("ariadne.mode");
		expect(appended[0]?.content).toContain('<ariadne-mode status="on">');
	});

	test("a v3 tool append records the new envelope version", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await ok(host, "contract", {
			goal: "Prove the dynamic frontier",
			covers: [{ id: "a", description: "Key A", required: true }],
			constraints: [],
		});
		await ok(host, "open_branch", {
			id: "b1",
			role: "explore",
			scope: "Inspect the target",
			covers: "a",
			angle: "angle-a",
		});
		const last = host.entries.at(-1)?.data as Record<string, unknown> | undefined;
		expect(last?.["v"]).toBe(3);
		expect(last?.["type"]).toBe("open");
		const data = details<LedgerBoardDetails>(await ok(host, "board", {}));
		const intents = Object.values(data.intents);
		expect(intents).toHaveLength(1);
		expect(intents[0]?.status).toBe("claimed");
		expect(intents[0]?.key).toBe("a");
		expect(intents[0]?.angle).toBe("angle-a");
		expect(data.branches.find(item => item.id === "b1")?.intentId).toBe(intents[0]?.id);
	});

	test("a persisted override event replays as unknown and permits nothing", async () => {
		const host = await makeHost();
		await start(host, [
			event(1, "mode", { mode: true, autonomy: "observer" }),
			event(2, "override", { override: { id: "o1", action: "task", at: BASE + 2 } }),
			event(3, "override", { override: { id: "o2", action: "bash", at: BASE + 3 } }),
		]);

		const warning = host.notifications.find(item => item.level === "warning" && item.text.startsWith("Ariadne replay:"));
		expect(warning?.text.match(/Skipped unknown event type override\./g) ?? []).toHaveLength(2);
		expect(host.entries).toHaveLength(0);
		expect(details<LedgerBoardDetails>(await ok(host, "board", {})).branches).toEqual([]);

		const blocked = await host.fire("tool_call", { agent: MAIN, toolName: "task", input: {} });
		expect(blocked?.block).toBe(true);
		expect(blocked?.reason).toContain("OBSERVER_BLOCKED");
		const used = host.entries.some(entry => {
			const data = entry.data;
			if (typeof data !== "object" || data === null) return false;
			const record = data as { type?: unknown; note?: { kind?: unknown } };
			return record.type === "note" && record.note?.kind === "override-used";
		});
		expect(used).toBe(false);
	});

	test("replay ignores an identical duplicate, warns on conflict, and skips unknown versions", async () => {
		const baseEntries = (campaignId: string): SessionEntryLike[] => [
			event(1, "mode", { mode: true, autonomy: "autopilot" }, 3, campaignId),
			event(2, "contract", { contract: contract(), retired: [] }, 3, campaignId),
			event(3, "intent", { intent: intent() }, 3, campaignId),
		];

		const duplicateHost = await makeHost();
		const duplicateEntries = baseEntries("duplicate-campaign");
		await start(duplicateHost, [
			...duplicateEntries,
			JSON.parse(JSON.stringify(duplicateEntries[2]!)) as SessionEntryLike,
		]);
		const duplicate = details<LedgerBoardDetails>(await ok(duplicateHost, "board", {}));
		expect(duplicate.intents["i1"]?.status).toBe("open");
		expect((await ok(duplicateHost, "board", {})).content).not.toContain("CORRUPTION");

		const conflictHost = await makeHost();
		const conflictEntries = baseEntries("conflict-campaign");
		const conflicting = JSON.parse(JSON.stringify(conflictEntries[2]!)) as SessionEntryLike;
		(conflicting.data as Record<string, unknown>)["intent"] = intent({ scope: "A conflicting intent" });
		await start(conflictHost, [...conflictEntries, conflicting]);
		expect((await ok(conflictHost, "board", {})).content).toContain("CORRUPTION");
		expect(conflictHost.notifications.some(item => item.text.includes("Conflicting events at seq 3"))).toBe(true);

		const unknownHost = await makeHost();
		await start(unknownHost, [
			...baseEntries("unknown-campaign"),
			{
				type: "custom",
				customType: "dev.ariadne.event",
				data: { v: 99, type: "mode" },
			},
		]);
		expect(unknownHost.notifications.some(item => item.text.includes("Skipped event version 99"))).toBe(true);
		expect(details<LedgerBoardDetails>(await ok(unknownHost, "board", {})).intents["i1"]?.status).toBe("open");
	});
});
