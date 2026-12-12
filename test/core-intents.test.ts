import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AriadneConfig } from "../src/ariadne/config";
import type { AgentIdentity, ToolResult } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(config: Partial<AriadneConfig> = {}): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-intents-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read", "bash"], cwd, config });
	await createAriadne(host);
	return host;
}

async function enter(host: FakeHost): Promise<void> {
	await host.runCommand("ariadne");
}

function keys(ids: readonly string[], required = true): { id: string; description: string; required: boolean }[] {
	return ids.map(id => ({ id, description: `Description for ${id}`, required }));
}

async function setContract(
	host: FakeHost,
	covers: {
		id: string;
		description: string;
		required: boolean;
		evidenceHint?: string;
		parallel?: number;
	}[] = keys(["a", "b"]),
	overrides: Record<string, unknown> = {},
): Promise<ToolResult> {
	return ok(host, "contract", {
		goal: "Prove the campaign",
		covers,
		constraints: ["read-only"],
		...overrides,
	});
}

async function ok(
	host: FakeHost,
	name: string,
	params: Record<string, unknown> = {},
	agent = MAIN,
): Promise<ToolResult> {
	const result = await host.runTool(name, params, agent);
	if (result.isError === true) throw new Error(`${name} failed: ${result.content}`);
	return result;
}

async function failed(host: FakeHost, name: string, params: Record<string, unknown> = {}): Promise<string> {
	const result = await host.runTool(name, params, MAIN);
	expect(result.isError).toBe(true);
	return result.content;
}

function details<T>(result: ToolResult): T {
	return result.details as T;
}

interface IntentView {
	id: string;
	key?: string;
	scope: string;
	angle: string;
	provenance: string;
	status: string;
	branchId?: string;
	reason?: string;
	revisit?: string;
}

interface ObservationView {
	id: string;
	text: string;
	branchId: string;
	attemptAt: number;
	status: string;
	intentId?: string;
	reason?: string;
}

interface IntentBoardDetails {
	branches: { id: string; status: string; intentId?: string; covers: string; angle: string }[];
	intents: Record<string, IntentView>;
	observations: ObservationView[];
	coverage: { counts: Record<string, number> };
}

interface AttemptResultDetails {
	branch: { id: string; status: string; intentId?: string };
	intent?: IntentView;
	observations?: ObservationView[];
}

interface SealDetails {
	passed: boolean;
	verdict: string;
	blockers: { code: string }[];
	warnings: { code: string }[];
}

function sealDetails(result: ToolResult): SealDetails {
	return details<SealDetails>(result);
}

function codes(items: { code: string }[]): string[] {
	return items.map(item => item.code);
}

async function openBranch(
	host: FakeHost,
	id: string,
	covers: string,
	overrides: Record<string, unknown> = {},
): Promise<ToolResult> {
	return ok(host, "open_branch", {
		id,
		role: "explore",
		scope: `Establish evidence for ${covers} through ${id}`,
		entryPoints: ["src"],
		covers,
		angle: `angle-${id}`,
		...overrides,
	});
}

async function report(
	host: FakeHost,
	id: string,
	outcome: string,
	overrides: Record<string, unknown> = {},
): Promise<ToolResult> {
	return ok(host, "report", { id, outcome, summary: `${outcome} for ${id}`, ...overrides });
}

describe("observed items from recon", () => {
	test("a recon attempt records one observation per candidate intent on the board", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);

		await openBranch(host, "r1", "a", { role: "recon", angle: "recon-angle" });
		await report(host, "r1", "progress", {
			candidateIntents: ["probe service x", "probe service y"],
		});

		const board = details<IntentBoardDetails>(await ok(host, "board", { detail: "full" }));
		expect(board.observations).toHaveLength(2);
		expect(board.observations.map(item => item.text)).toEqual(["probe service x", "probe service y"]);
		expect(board.observations.every(item => item.branchId === "r1")).toBe(true);
		expect(board.observations.every(item => item.status === "open")).toBe(true);
		const intent = Object.values(board.intents).find(entry => entry.branchId === "r1");
		expect(intent?.status).toBe("claimed");
		expect(intent?.key).toBe("a");

		const content = (await ok(host, "board", { detail: "full" })).content;
		expect(content).toContain("Observed:");
		expect(content).toContain('<ariadne-untrusted label="observed-item">');
		expect(content).toContain('{"text":"probe service x"}');

		const compact = (await ok(host, "board", {})).content;
		expect(compact).toContain("Observed:");
		expect(compact).not.toContain("<ariadne-untrusted");
		expect(codes(sealDetails(await ok(host, "seal", {})).blockers)).toContain(
			"UNRECORDED_OBSERVATION",
		);
	});

	test("add_intents promotes one observation, retires another, and rejects a duplicate angle", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		await openBranch(host, "r1", "a", { role: "recon", angle: "recon-angle" });
		await report(host, "r1", "progress", {
			candidateIntents: ["probe service x", "probe service y"],
		});
		const observed = details<IntentBoardDetails>(await ok(host, "board", {}));
		const [first, second] = observed.observations;
		if (first === undefined || second === undefined) throw new Error("missing observations");

		const added = details<{ intents: IntentView[] }>(
			await ok(host, "add_intents", {
				intents: [
					{
						scope: "Probe service x",
						key: "a",
						provenance: "fact",
						angle: "probe-x",
						observationId: first.id,
					},
				],
				retireObservations: [{ id: second.id, reason: "duplicate of service x" }],
			}),
		);
		expect(added.intents).toHaveLength(1);
		const promoted = added.intents[0];
		expect(promoted?.status).toBe("open");
		expect(promoted?.key).toBe("a");
		expect(promoted?.provenance).toBe("fact");

		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		expect(board.observations.find(item => item.id === first.id)).toMatchObject({
			status: "promoted",
			intentId: promoted?.id,
		});
		expect(board.observations.find(item => item.id === second.id)).toMatchObject({
			status: "retired",
			reason: "duplicate of service x",
		});
		expect(codes(sealDetails(await ok(host, "seal", {})).blockers)).not.toContain(
			"UNRECORDED_OBSERVATION",
		);
		expect(codes(sealDetails(await ok(host, "seal", {})).blockers)).toContain("OPEN_INTENT");

		expect(
			await failed(host, "add_intents", {
				intents: [{ scope: "Repeat service x", key: "a", angle: "probe-x" }],
			}),
		).toContain("DUPLICATE_INTENT");
	});

	test("observations and Intents survive replay", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		await openBranch(host, "r1", "a", { role: "recon", angle: "recon-angle" });
		await report(host, "r1", "progress", { candidateIntents: ["probe x", "probe y"] });

		const entries = host.branchEntries.map(entry => ({ ...entry }));
		const restarted = await makeHost();
		restarted.seedBranch(entries);
		restarted.setSessionId("session-2");
		await restarted.fire("session_start", { agent: MAIN });

		const board = details<IntentBoardDetails>(await ok(restarted, "board", {}));
		expect(board.observations.map(item => item.text)).toEqual(["probe x", "probe y"]);
		expect(board.observations.every(item => item.status === "open")).toBe(true);
		const intents = Object.values(board.intents);
		expect(intents).toHaveLength(1);
		expect(intents[0]?.status).toBe("claimed");
		expect(intents[0]?.branchId).toBe("r1");
	});

	test("waiting Intents need a reason and a revisit condition and block seal", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		expect(
			await failed(host, "add_intents", {
				intents: [{ scope: "Wait on VPN", key: "b", status: "waiting", reason: "VPN down" }],
			}),
		).toContain("WAITING_REVISIT");
		expect(
			await failed(host, "add_intents", {
				intents: [{ scope: "Wait on VPN", key: "b", status: "waiting" }],
			}),
		).toContain("WAITING_REASON");

		await ok(host, "add_intents", {
			intents: [
				{
					scope: "Wait on VPN",
					key: "b",
					status: "waiting",
					reason: "VPN down",
					revisit: "when the VPN is up",
					angle: "vpn-wait",
				},
				{ scope: "Open direction", key: "a", angle: "open-a" },
			],
		});
		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		const waiting = Object.values(board.intents).find(entry => entry.status === "waiting");
		expect(waiting?.reason).toBe("VPN down");
		expect(waiting?.revisit).toBe("when the VPN is up");
		const blockers = codes(sealDetails(await ok(host, "seal", {})).blockers);
		expect(blockers).toContain("WAITING_INTENT");
		expect(blockers).toContain("OPEN_INTENT");
	});
});

describe("open_branch_for_intent", () => {
	test("creates an Intent and its Branch in one call and the brief names the Intent", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		const opened = details<AttemptResultDetails>(
			await ok(host, "open_branch_for_intent", {
				id: "x1",
				role: "explore",
				scope: "Probe service x",
				covers: "a",
				angle: "angle-x1",
			}),
		);
		expect(opened.intent?.status).toBe("claimed");
		expect(opened.intent?.branchId).toBe("x1");
		expect(opened.branch.intentId).toBe(opened.intent?.id);
		const content = (await ok(host, "board", {})).content;

		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		expect(board.intents[opened.intent?.id ?? ""]?.status).toBe("claimed");
		expect(board.branches.find(branch => branch.id === "x1")?.intentId).toBe(opened.intent?.id);
		expect(board.branches.find(branch => branch.id === "x1")?.covers).toBe("a");
		// The brief is returned by the call itself.
		const result = await ok(host, "open_branch_for_intent", {
			id: "x2",
			role: "explore",
			scope: "Probe service a differently",
			covers: "a",
			angle: "angle-x2",
		});
		expect(details<{ intent: IntentView }>(result).intent.status).toBe("claimed");
		expect(result.content).toContain("Intent:");
		expect(content).toContain("Intent frontier:");
	});

	test("claims an open Intent and refuses a second live Branch for it", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		const added = details<{ intents: IntentView[] }>(
			await ok(host, "add_intents", {
				intents: [{ scope: "Probe service y", key: "a", angle: "angle-y" }],
			}),
		);
		const intent = added.intents[0];
		if (intent === undefined) throw new Error("missing intent");

		const opened = details<AttemptResultDetails>(
			await ok(host, "open_branch_for_intent", { id: "y1", intentId: intent.id, role: "explore" }),
		);
		expect(opened.intent?.status).toBe("claimed");
		expect(opened.intent?.branchId).toBe("y1");
		expect(opened.branch.id).toBe("y1");
		expect(opened.branch.status).toBe("open");
		expect(
			await failed(host, "open_branch_for_intent", {
				id: "y2",
				intentId: intent.id,
				role: "explore",
			}),
		).toContain("INTENT_NOT_OPEN");
	});

	test("open_branch_for_intent respects the branch budget", async () => {
		const host = await makeHost({ maxBranches: 1 });
		await enter(host);
		await setContract(host);
		await ok(host, "open_branch_for_intent", {
			id: "x1",
			role: "explore",
			scope: "Probe x",
			covers: "a",
			angle: "angle-x",
		});
		expect(
			await failed(host, "open_branch_for_intent", {
				id: "x2",
				role: "explore",
				scope: "Probe y",
				covers: "a",
				angle: "angle-y",
			}),
		).toContain("BUDGET_BRANCHES");
		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		expect(board.branches).toHaveLength(1);
	});
});

describe("parallel Intents per coverage key", () => {
	test("two Intents on one key run with distinct angles up to maxParallelPerKey", async () => {
		const host = await makeHost({ maxParallelPerKey: 2 });
		await enter(host);
		await setContract(host);
		await ok(host, "open_branch_for_intent", {
			id: "x1",
			role: "explore",
			scope: "Probe x",
			covers: "a",
			angle: "angle-x",
		});
		await ok(host, "open_branch_for_intent", {
			id: "x2",
			role: "explore",
			scope: "Probe y",
			covers: "a",
			angle: "angle-y",
		});
		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		const onKey = Object.values(board.intents).filter(intent => intent.key === "a");
		expect(onKey).toHaveLength(2);
		expect(onKey.every(intent => intent.status === "claimed")).toBe(true);
		expect(board.branches.filter(branch => branch.covers === "a")).toHaveLength(2);

		expect(
			await failed(host, "open_branch_for_intent", {
				id: "x3",
				role: "explore",
				scope: "Probe z",
				covers: "a",
				angle: "angle-z",
			}),
		).toContain("PARALLEL_LIMIT");
		expect(
			await failed(host, "open_branch_for_intent", {
				id: "x4",
				role: "explore",
				scope: "Repeat x",
				covers: "a",
				angle: "angle-x",
			}),
		).toContain("DUPLICATE_INTENT");
	});

	test("maxParallelPerKey 0 removes the per-key cap", async () => {
		const host = await makeHost({ maxParallelPerKey: 0 });
		await enter(host);
		await setContract(host);
		for (const id of ["x1", "x2", "x3", "x4"]) {
			await ok(host, "open_branch_for_intent", {
				id,
				role: "explore",
				scope: `Probe ${id}`,
				covers: "a",
				angle: `angle-${id}`,
			});
		}
		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		expect(Object.values(board.intents).filter(intent => intent.key === "a")).toHaveLength(4);
	});

	test("a wave fans out two Intents on one key and rejects duplicate angles", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		const opened = details<{ branches: { id: string; covers: string; intentId?: string }[] }>(
			await ok(host, "open_wave", {
				branches: [
					{ id: "w1", role: "explore", scope: "Probe w1", covers: "a", angle: "wave-angle" },
					{ id: "w2", role: "explore", scope: "Probe w2", covers: "a", angle: "wave-other" },
				],
			}),
		);
		expect(opened.branches).toHaveLength(2);
		expect(new Set(opened.branches.map(branch => branch.intentId)).size).toBe(2);
		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		expect(Object.values(board.intents).filter(intent => intent.key === "a")).toHaveLength(2);
		expect(
			await failed(host, "open_wave", {
				branches: [
					{ id: "w3", role: "explore", scope: "One", covers: "b", angle: "dup" },
					{ id: "w4", role: "explore", scope: "Two", covers: "b", angle: "dup" },
				],
			}),
		).toContain("DUPLICATE_INTENT");
	});
});

describe("contract-declared parallel bounds", () => {
	function keyWith(id: string, parallel?: number) {
		return {
			id,
			description: `Description for ${id}`,
			required: true,
			...(parallel === undefined ? {} : { parallel }),
		};
	}

	async function openOn(host: FakeHost, key: string, id: string): Promise<ToolResult> {
		return ok(host, "open_branch_for_intent", {
			id,
			role: "explore",
			scope: `Probe ${id}`,
			covers: key,
			angle: `angle-${id}`,
		});
	}

	test("a key's declared bound sets the parallel width", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host, [keyWith("a", 3), keyWith("b")]);
		for (const id of ["x1", "x2", "x3"]) await openOn(host, "a", id);
		expect(await failed(host, "open_branch_for_intent", {
			id: "x4",
			role: "explore",
			scope: "Probe x4",
			covers: "a",
			angle: "angle-x4",
		})).toContain("PARALLEL_LIMIT");
	});

	test("the global cap bounds a wider key value", async () => {
		const host = await makeHost({ maxParallelPerKey: 2 });
		await enter(host);
		await setContract(host, [keyWith("a", 3), keyWith("b")]);
		for (const id of ["x1", "x2"]) await openOn(host, "a", id);
		expect(await failed(host, "open_branch_for_intent", {
			id: "x3",
			role: "explore",
			scope: "Probe x3",
			covers: "a",
			angle: "angle-x3",
		})).toContain("PARALLEL_LIMIT");
	});

	test("a key without a declared bound uses the global cap", async () => {
		const host = await makeHost({ maxParallelPerKey: 1 });
		await enter(host);
		await setContract(host, [keyWith("a"), keyWith("b")]);
		await openOn(host, "a", "x1");
		expect(await failed(host, "open_branch_for_intent", {
			id: "x2",
			role: "explore",
			scope: "Probe x2",
			covers: "a",
			angle: "angle-x2",
		})).toContain("PARALLEL_LIMIT");
	});

	test("a per-key 0 removes the per-key limit but keeps the global hard cap", async () => {
		const host = await makeHost({ maxParallelPerKey: 2 });
		await enter(host);
		await setContract(host, [keyWith("a", 0), keyWith("b")]);
		for (const id of ["x1", "x2"]) await openOn(host, "a", id);
		expect(await failed(host, "open_branch_for_intent", {
			id: "x3",
			role: "explore",
			scope: "Probe x3",
			covers: "a",
			angle: "angle-x3",
		})).toContain("PARALLEL_LIMIT");
	});

	test("a per-key 0 with no global cap is unbounded", async () => {
		const host = await makeHost({ maxParallelPerKey: 0 });
		await enter(host);
		await setContract(host, [keyWith("a", 0), keyWith("b")]);
		for (const id of ["x1", "x2", "x3", "x4"]) await openOn(host, "a", id);
	});

	test("exploratory Intents use the global cap", async () => {
		const host = await makeHost({ maxParallelPerKey: 1 });
		await enter(host);
		await setContract(host);
		await ok(host, "open_branch_for_intent", { id: "e1", role: "explore", scope: "Probe e1", angle: "e1" });
		expect(await failed(host, "open_branch_for_intent", {
			id: "e2",
			role: "explore",
			scope: "Probe e2",
			angle: "e2",
		})).toContain("PARALLEL_LIMIT");
	});

	test("lowering the bound on a revision gates new claims without killing live Branches", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host, [keyWith("a", 3), keyWith("b")]);
		await openOn(host, "a", "x1");
		await openOn(host, "a", "x2");
		await ok(host, "contract", {
			goal: "Prove the campaign",
			covers: [keyWith("a", 1), keyWith("b")],
			revise: true,
			reason: "tighten the bound",
		});
		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		expect(board.branches.filter(branch => branch.covers === "a")).toHaveLength(2);
		expect(await failed(host, "open_branch_for_intent", {
			id: "x3",
			role: "explore",
			scope: "Probe x3",
			covers: "a",
			angle: "angle-x3",
		})).toContain("PARALLEL_LIMIT");
	});

	test("raising the bound on a revision accepts a new claim", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host, [keyWith("a", 1), keyWith("b")]);
		await openOn(host, "a", "x1");
		expect(await failed(host, "open_branch_for_intent", {
			id: "x2",
			role: "explore",
			scope: "Probe x2",
			covers: "a",
			angle: "angle-x2",
		})).toContain("PARALLEL_LIMIT");
		await ok(host, "contract", {
			goal: "Prove the campaign",
			covers: [keyWith("a", 3), keyWith("b")],
			revise: true,
			reason: "widen the bound",
		});
		await openOn(host, "a", "x2");
		await openOn(host, "a", "x3");
	});

	test("a Contract template carries the parallel bound", async () => {
		const host = await makeHost();
		await host.fs.write(
			".omp/ariadne/templates/three.json",
			JSON.stringify({
				goal: "Template goal",
				covers: [{ id: "a", description: "Description for a", required: true, parallel: 3 }],
			}),
		);
		await host.runCommand("ariadne", "new --template three");
		for (const id of ["x1", "x2", "x3"]) await openOn(host, "a", id);
		expect(await failed(host, "open_branch_for_intent", {
			id: "x4",
			role: "explore",
			scope: "Probe x4",
			covers: "a",
			angle: "angle-x4",
		})).toContain("PARALLEL_LIMIT");
	});

	test("the brief carries the effective bound", async () => {
		const host = await makeHost({ maxParallelPerKey: 2 });
		await enter(host);
		await setContract(host, [keyWith("a", 3), keyWith("b")]);
		const opened = await openOn(host, "a", "x1");
		expect(opened.content).toContain("Parallel bound: 2");
	});

	test("a lowered bound gates claims of already-open Intents", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host, [keyWith("a", 3), keyWith("b")]);
		const added = details<{ intents: IntentView[] }>(
			await ok(host, "add_intents", {
				intents: [
					{ scope: "Probe one", key: "a", provenance: "director", angle: "one" },
					{ scope: "Probe two", key: "a", provenance: "director", angle: "two" },
				],
			}),
		);
		const [first, second] = added.intents;
		if (first === undefined || second === undefined) throw new Error("missing intents");
		await ok(host, "contract", {
			goal: "Prove the campaign",
			covers: [keyWith("a", 1), keyWith("b")],
			revise: true,
			reason: "tighten the bound",
		});
		expect(
			await failed(host, "open_branch_for_intent", { id: "x1", role: "explore", intentId: first.id }),
		).toContain("PARALLEL_LIMIT");
		expect(
			await failed(host, "open_branch_for_intent", { id: "x2", role: "explore", intentId: second.id }),
		).toContain("PARALLEL_LIMIT");
	});

	test("a negative or fractional parallel bound is rejected", async () => {
		const host = await makeHost();
		await enter(host);
		expect(await failed(host, "contract", {
			goal: "Prove the campaign",
			covers: [keyWith("a", -1)],
		})).toContain("PARALLEL_INVALID");
		expect(await failed(host, "contract", {
			goal: "Prove the campaign",
			covers: [{ id: "a", description: "Description for a", required: true, parallel: 1.5 }],
		})).toContain("PARALLEL_INVALID");
	});
});

describe("seal readiness", () => {
	test("seal blocks an open Intent, a claimed Intent, and a live Branch", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		await ok(host, "add_intents", {
			intents: [{ scope: "Unclaimed direction", key: "b", angle: "unclaimed" }],
		});
		await openBranch(host, "b1", "a");
		const blockers = codes(sealDetails(await ok(host, "seal", {})).blockers);
		expect(blockers).toContain("OPEN_INTENT");
		expect(blockers).toContain("ACTIVE_INTENT");
	});

	test("a resolved Intent and a closed Branch stop blocking seal", async () => {
		const host = await makeHost({ maxParallelPerKey: 2 });
		await enter(host);
		await setContract(host, keys(["a"]));
		await openBranch(host, "b1", "a");
		await report(host, "b1", "exhausted");
		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		const intent = Object.values(board.intents).find(entry => entry.branchId === "b1");
		expect(intent?.status).toBe("resolved");
		const blockers = codes(sealDetails(await ok(host, "seal", {})).blockers);
		expect(blockers).not.toContain("ACTIVE_INTENT");
		expect(blockers).not.toContain("OPEN_INTENT");
		expect(blockers).toContain("UNCOVERED_KEY");
	});
});

describe("revisions and budgets", () => {
	test("additive revisions run with live work while destructive ones are refused", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host, keys(["a", "b"]), { budget: { maxAttemptsPerKey: 1 } });
		await openBranch(host, "b1", "a");

		const additive = keys(["a", "b", "c"]);
		await ok(host, "contract", {
			goal: "Prove the campaign",
			covers: additive,
			constraints: ["read-only", "no writes"],
			budget: { maxAttemptsPerKey: 2 },
			revise: true,
		});
		const raised = details<{ contract: { rev: number } }>(await ok(host, "board", {}));
		expect(raised.contract.rev).toBe(2);

		const lowered = await failed(host, "contract", {
			goal: "Prove the campaign",
			covers: additive,
			constraints: ["read-only", "no writes"],
			budget: { maxAttemptsPerKey: 1 },
			revise: true,
		});
		expect(lowered).toContain("LIVE_WORK");
		expect(
			await failed(host, "contract", {
				goal: "Prove the campaign",
				covers: additive,
				constraints: ["read-only"],
				budget: { maxAttemptsPerKey: 2 },
				revise: true,
			}),
		).toContain("LIVE_WORK");
		expect(
			await failed(host, "contract", {
				goal: "Prove the campaign",
				covers: [
					{ id: "a", description: "Description for a", required: false },
					{ id: "b", description: "Description for b", required: true },
					{ id: "c", description: "Description for c", required: true },
				],
				constraints: ["read-only", "no writes"],
				budget: { maxAttemptsPerKey: 2 },
				revise: true,
			}),
		).toContain("LIVE_WORK");
		expect(
			await failed(host, "contract", {
				goal: "Prove the campaign",
				covers: keys(["a", "c"]),
				constraints: ["read-only", "no writes"],
				budget: { maxAttemptsPerKey: 2 },
				revise: true,
				reason: "b is not needed",
			}),
		).toContain("LIVE_WORK");
	});

	test("progress does not consume the delivered cap and a terminal outcome records at it", async () => {
		const host = await makeHost({ maxAttemptsPerKey: 1 });
		await enter(host);
		await setContract(host, keys(["a"]));
		await openBranch(host, "b1", "a");
		await report(host, "b1", "progress", { summary: "first checkpoint" });
		await report(host, "b1", "progress", { summary: "second checkpoint" });
		const before = codes(sealDetails(await ok(host, "seal", {})).warnings);
		expect(before).not.toContain("BUDGET_OVERRUN");

		await host.fs.write("proof.txt", "proof");
		await report(host, "b1", "covered", { summary: "delivered cover", evidence: ["path:proof.txt"] });
		await ok(host, "verify", { id: "b1" });
		const board = details<IntentBoardDetails>(await ok(host, "board", {}));
		expect(board.branches.find(branch => branch.id === "b1")?.status).toBe("covered");
		expect((await ok(host, "board", {})).content).toContain("BUDGET_OVERRUN");
		const sealed = sealDetails(await ok(host, "seal", {}));
		expect(codes(sealed.warnings)).toContain("BUDGET_OVERRUN");
		expect(sealed.verdict).toBe("proven");
		expect(sealed.passed).toBe(true);
	});
});
