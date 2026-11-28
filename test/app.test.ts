import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AriadneConfig } from "../src/ariadne/config";
import type { AgentIdentity, SessionEntryLike, ToolResult } from "../src/ariadne/host";
import { FakeHost, type FakeHostOptions } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const SUB: AgentIdentity = { kind: "sub", id: "worker-1", name: "task", depth: 1, parentId: "Main" };
const TOOL_NAMES = [
	"contract",
	"open_branch",
	"report",
	"verify",
	"hint",
	"board",
	"retro",
	"seal",
];

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeHost(options: { activeTools?: string[]; config?: Partial<AriadneConfig>; cwd?: string } = {}): FakeHost {
	const cwd = options.cwd ?? mkdtempSync(join(tmpdir(), "ariadne-"));
	if (options.cwd === undefined) dirs.push(cwd);
	const fakeOptions: FakeHostOptions = {
		activeTools: options.activeTools ?? ["read", "bash"],
		cwd,
	};
	if (options.config !== undefined) fakeOptions.config = options.config;
	const host = new FakeHost(fakeOptions);
	createAriadne(host);
	return host;
}

async function enter(host: FakeHost): Promise<void> {
	await host.runCommand("ariadne");
}

async function ok(host: FakeHost, name: string, params: Record<string, unknown> = {}, agent = MAIN): Promise<ToolResult> {
	const result = await host.runTool(name, params, agent);
	if (result.isError === true) throw new Error(`${name} failed: ${result.content}`);
	return result;
}

async function failed(host: FakeHost, name: string, params: Record<string, unknown> = {}, agent = MAIN): Promise<string> {
	const result = await host.runTool(name, params, agent);
	expect(result.isError).toBe(true);
	return result.content;
}

interface TestKey {
	id: string;
	description: string;
	required: boolean;
	evidenceHint?: string;
	minAttempts?: number;
}

function keys(ids: readonly string[], required = true): TestKey[] {
	return ids.map(id => ({ id, description: `Description for ${id}`, required }));
}

async function setContract(
	host: FakeHost,
	covers: TestKey[] = keys(["a"]),
	overrides: Record<string, unknown> = {},
): Promise<ToolResult> {
	return ok(host, "contract", {
		goal: "Prove the campaign",
		covers,
		constraints: ["read-only"],
		...overrides,
	});
}

async function open(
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

async function write(host: FakeHost, name: string, content = "proof"): Promise<void> {
	await host.fs.write(name, content);
}

async function report(
	host: FakeHost,
	id: string,
	outcome: string,
	overrides: Record<string, unknown> = {},
): Promise<ToolResult> {
	return ok(host, "report", { id, outcome, summary: `${outcome} for ${id}`, ...overrides });
}

function details<T>(result: ToolResult): T {
	return result.details as T;
}

interface BoardDetails {
	campaignId: string;
	sessionId: string;
	mode: boolean;
	autonomy: string;
	coverage: { counts: Record<string, number>; cells: { key: { id: string }; state: string; marker?: string; unverifiedCover?: string }[] };
	branches: { id: string; status: string; disposition?: string; spawn?: { agentId: string; model?: string; tier?: string } }[];
}

interface SealDetails {
	passed: boolean;
	verdict: string;
	blockers: { code: string }[];
	warnings: { code: string }[];
	artifacts: string[];
	reportText: string;
	summaryAuthor: string;
	coverage: { counts: Record<string, number> };
}

function sealDetails(result: ToolResult): SealDetails {
	return details<SealDetails>(result);
}

function codes(items: { code: string }[]): string[] {
	return items.map(item => item.code);
}

function statusOf(host: FakeHost): string {
	return host.status.get("ariadne") ?? "";
}

describe("mode shell and prompt", () => {
	test("entering adds every Ariadne tool and leaving removes only those", async () => {
		const host = makeHost();
		await enter(host);

		expect(host.getActiveTools().sort()).toEqual(["bash", "read", ...TOOL_NAMES].sort());
		expect(statusOf(host)).toBe("ARIADNE · 0/0 covered · 0 active · 0 orphaned · 0 quiet");
		expect(host.widgets.get("ariadne")).toEqual(["No branches."]);

		await host.runCommand("ariadne", "off");
		expect(host.getActiveTools()).toEqual(["read", "bash"]);
		expect(host.status.has("ariadne")).toBe(false);
		expect(host.widgets.has("ariadne")).toBe(false);
	});

	test("the director prompt is complete and main-only", async () => {
		const host = makeHost();
		await enter(host);
		const main = await host.fire("before_agent_start", {
			agent: MAIN,
			reason: "prompt",
			systemPrompt: ["base"],
		});
		const sub = await host.fire("before_agent_start", {
			agent: SUB,
			reason: "prompt",
			systemPrompt: ["base"],
		});
		const revive = await host.fire("before_agent_start", {
			agent: MAIN,
			reason: "revive",
			systemPrompt: ["base"],
		});
		const prompt = main?.systemPrompt?.[1] ?? "";
		for (const label of ["CONTRACT", "FRONTIER", "WAVE", "FAN-IN", "REVIEW", "SEAL"]) {
			expect(prompt).toContain(label);
		}
		expect(prompt).toContain("<ariadne-director>");
		expect(prompt).toContain("Done when");
		expect(prompt).toContain("/ariadne override");
		expect(prompt).toContain("meeting room");
		expect(sub).toBeUndefined();
		expect(revive).toBeUndefined();
	});

	test("every tool rejects a non-director without journaling", async () => {
		const host = makeHost();
		await enter(host);
		const before = host.entries.length;
		for (const name of TOOL_NAMES) {
			const result = await host.runTool(name, {}, SUB);
			expect(result.isError).toBe(true);
			expect(result.content).toContain("DIRECTOR_ONLY");
		}
		expect(host.entries.length).toBe(before);
	});
});

describe("contract and coverage", () => {
	test("contract sets required keys and board names the frontier", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, [
			{ id: "a", description: "A is covered", required: true },
			{ id: "b", description: "B is optional", required: false },
		]);
		const board = await ok(host, "board", {});
		expect(board.content).toContain("a [required] frontier untried");
		expect(board.content).toContain("b [optional] frontier untried");
		expect(board.content).toContain("Frontier: a (untried), b (untried)");
		const data = details<BoardDetails>(board);
		expect(data.coverage.counts["required"] ?? 0).toBe(1);
		expect(data.coverage.counts["frontier"] ?? 0).toBe(2);
	});

	test("additive revision runs beside live work; structural revision is refused", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, keys(["a", "b"]));
		await open(host, "b1", "a");
		await setContract(host, keys(["a", "b", "c"]), { revise: true });
		const structural = await failed(host, "contract", {
			goal: "Prove the campaign",
			covers: [
				{ id: "a", description: "Description for a", required: false },
				{ id: "b", description: "Description for b", required: true },
				{ id: "c", description: "Description for c", required: true },
			],
			constraints: ["read-only"],
			revise: true,
		});
		expect(structural).toContain("LIVE_WORK");
		const goal = await failed(host, "contract", {
			goal: "A different goal",
			covers: keys(["a", "b"]),
			constraints: ["read-only"],
			revise: true,
		});
		expect(goal).toContain("GOAL_IMMUTABLE");
		const meaning = await failed(host, "contract", {
			goal: "Prove the campaign",
			covers: [
				{ id: "a", description: "Changed meaning", required: true },
				{ id: "b", description: "Description for b", required: true },
			],
			constraints: ["read-only"],
			revise: true,
		});
		expect(meaning).toContain("KEY_DESCRIPTION_IMMUTABLE");
	});

	test("retirement needs a reason and a retired id is never re-added", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, keys(["a", "b"]));
		const missingReason = await failed(host, "contract", {
			goal: "Prove the campaign",
			covers: keys(["a"]),
			constraints: ["read-only"],
			revise: true,
		});
		expect(missingReason).toContain("RETIRE_REASON");
		await setContract(host, keys(["a"]), { revise: true, reason: "b is unprovable" });
		const board = await ok(host, "board", {});
		expect(board.content).not.toContain("b [required]");
		const readd = await failed(host, "contract", {
			goal: "Prove the campaign",
			covers: keys(["a", "b"]),
			constraints: ["read-only"],
			revise: true,
		});
		expect(readd).toContain("KEY_RETIRED");
	});
});

describe("open branch, brief, and hints", () => {
	test("a branch brief is self-contained and duplicate owners are rejected", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		expect(await failed(host, "open_branch", {
			id: "b0",
			role: "explore",
			scope: "Empty entry points",
			entryPoints: [],
			covers: "a",
			angle: "angle-empty",
		})).toContain("ENTRY_POINTS_EMPTY");
		const opened = await open(host, "b1", "a");
		for (const line of [
			"# Campaign",
			"Coverage key: a",
			"# Branch",
			"Id: b1",
			"Angle: angle-b1",
			"# Objective",
			"# Hypothesis",
			"Falsified by:",
			"# Report envelope",
			"path:",
			"Do not use isolated: true",
			"# Done",
			"Fresh branch: none.",
		]) {
			expect(opened.content).toContain(line);
		}
		expect(await failed(host, "open_branch", {
			id: "b2",
			role: "explore",
			scope: "Second branch",
			covers: "a",
			angle: "angle-b2",
		})).toContain("LIVE_OWNER");
		expect(await failed(host, "open_branch", {
			id: "b4",
			role: "explore",
			scope: "Unknown key",
			covers: "z",
			angle: "angle-z",
		})).toContain("UNKNOWN_KEY");
		expect(await failed(host, "open_branch", {
			id: "b1",
			role: "explore",
			scope: "Duplicate",
			covers: "a",
			angle: "angle-dup",
		})).toContain("DUPLICATE_BRANCH");
	});

	test("retry briefs carry prior evidence and hints are durable", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		await report(host, "b1", "progress", { evidence: ["cmd:npm test"] });
		await report(host, "b1", "blocked");
		await ok(host, "hint", { text: "Only inspect src." });
		const retry = await open(host, "b2", "a");
		expect(retry.content).toContain("Retry/handoff");
		expect(retry.content).toContain("b1");
		expect(retry.content).toContain("Only inspect src.");
		expect(retry.content).toContain("untrusted");
		expect(retry.content).toContain("Commands: cmd:npm test");
	});
});

describe("report, facts, and verify", () => {
	test("covered needs path evidence, facts need evidence, and an unverified cover blocks takeover", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		expect(await failed(host, "report", {
			id: "b1",
			outcome: "covered",
			summary: "Command only",
			evidence: ["cmd:echo ok"],
		})).toContain("COVER_NEEDS_PATH");
		expect(await failed(host, "report", {
			id: "b1",
			outcome: "progress",
			summary: "Fact without evidence",
			facts: [{ text: "observation" }],
		})).toContain("FACT_EVIDENCE");
		await report(host, "b1", "progress", {
			facts: [{ text: "observation", evidence: ["path:missing"] }],
			candidateIntents: ["inspect service x"],
			review: "thin",
			nextAngle: "try service y",
		});
		const full = await ok(host, "board", { detail: "full" });
		expect(full.content).toContain("observation");
		expect(full.content).toContain("candidate: inspect service x");
		await write(host, "proof.txt");
		await report(host, "b1", "covered", { evidence: ["path:proof.txt"] });
		const board = await ok(host, "board", {});
		expect(board.content).toContain("UNVERIFIED_COVER key=a branch=b1");
		const cell = details<BoardDetails>(board).coverage.cells[0];
		expect(cell?.state).toBe("frontier");
		expect(cell?.marker).toBe("retry");
		expect(cell?.unverifiedCover).toBe("b1");
		expect(await failed(host, "report", {
			id: "b1",
			outcome: "progress",
			summary: "late",
		})).toContain("TERMINAL_BRANCH");
		expect(await failed(host, "open_branch", {
			id: "b2",
			role: "explore",
			scope: "Takeover",
			covers: "a",
			angle: "angle-b2",
		})).toContain("UNVERIFIED_COVER");
		await report(host, "b1", "blocked", { summary: "thin proof" });
		await open(host, "b2", "a");
		const retro = await ok(host, "retro", {});
		expect(retro.content).toContain("review=thin");
		expect(retro.content).toContain("candidate: inspect service x");
	});

	test("paused requires the worker to be stopped first", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		host.setAgents([{ id: "b1", name: "b1", kind: "sub", status: "running", parentId: "Main" }]);
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "b1", status: "running" }] },
			isError: false,
		});
		expect(await failed(host, "report", {
			id: "b1",
			outcome: "paused",
			summary: "chair pause",
		})).toContain("PAUSE_REQUIRES_KILL");
		await host.agents.kill("b1");
		await report(host, "b1", "paused", { summary: "chair pause" });
	});

	test("refuted requires evidence and leaves the key on the frontier", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		expect(await failed(host, "report", {
			id: "b1",
			outcome: "refuted",
			summary: "no evidence",
		})).toContain("REFUTE_NEEDS_EVIDENCE");
		await report(host, "b1", "refuted", { summary: "counterexample", evidence: ["cmd:test"] });
		const board = await ok(host, "board", {});
		expect(board.content).toContain("a [required] frontier retry");
		await open(host, "b2", "a");
	});

	test("verify hashes the covering attempt and ignores an older bad path", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, keys(["a", "b"]));
		await open(host, "b1", "a");
		await report(host, "b1", "progress", { evidence: ["path:older-missing"] });
		await write(host, "proof-a.txt");
		await report(host, "b1", "covered", { evidence: ["path:proof-a.txt"] });
		const verified = await ok(host, "verify", { id: "b1" });
		expect(verified.content).toContain("Verified");
		expect(details<{ verified: boolean; evidence: { sha256?: string }[] }>(verified).verified).toBe(true);
		expect(details<{ evidence: { sha256?: string }[] }>(verified).evidence.some(item => item.sha256 !== undefined)).toBe(true);
		const board = await ok(host, "board", {});
		expect(board.content).toContain("a [required] covered");
		expect(await failed(host, "report", { id: "b1", outcome: "progress", summary: "late" })).toContain("FROZEN");
		expect(await failed(host, "open_branch", { id: "b1b", role: "explore", scope: "Reopen", covers: "a", angle: "z" })).toContain("KEY_COVERED");

		await mkdirSync(join(host.getCwd(), "dir-b"));
		await open(host, "b2", "b");
		await report(host, "b2", "covered", { evidence: ["path:dir-b"] });
		const directory = await ok(host, "verify", { id: "b2" });
		expect(details<{ verified: boolean }>(directory).verified).toBe(false);
		await report(host, "b2", "blocked", { summary: "directory is not proof" });
		await open(host, "b3", "b");
		await write(host, "proof-b.txt");
		await report(host, "b3", "covered", { evidence: ["path:proof-b.txt", "cmd:echo context"] });
		const verifiedB = await ok(host, "verify", { id: "b3" });
		expect(details<{ verified: boolean }>(verifiedB).verified).toBe(true);
	});

	test("evidenceMaxBytes refuses an oversized file", async () => {
		const host = makeHost({ config: { evidenceMaxBytes: 4 } });
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		await write(host, "too-large.txt", "12345");
		await report(host, "b1", "covered", { evidence: ["path:too-large.txt"] });
		expect(await failed(host, "verify", { id: "b1" })).toContain("EVIDENCE_TOO_LARGE");
		const board = await ok(host, "board", {});
		expect(board.content).toContain("frontier retry");
		expect(codes(sealDetails(await ok(host, "seal", {})).warnings)).toContain("EVIDENCE_TOO_LARGE");
	});
});

describe("seal gate", () => {
	test("seal blocks a frontier and passes only when required keys are proven", async () => {
		const host = makeHost();
		await enter(host);
		const empty = await ok(host, "seal", {});
		expect(sealDetails(empty).blockers.map(item => item.code)).toContain("NO_CONTRACT");
		await setContract(host, keys(["a", "b"]));
		const frontier = await ok(host, "seal", {});
		expect(sealDetails(frontier).verdict).toBe("incomplete");
		expect(sealDetails(frontier).blockers.map(item => item.code)).toEqual(
			expect.arrayContaining(["UNCOVERED_KEY", "UNCOVERED_KEY"]),
		);

		await open(host, "b1", "a");
		const openSeal = await ok(host, "seal", {});
		expect(sealDetails(openSeal).blockers.map(item => item.code)).toContain("OPEN_BRANCH");
		await write(host, "a.txt");
		await report(host, "b1", "covered", { evidence: ["path:a.txt"] });
		await ok(host, "verify", { id: "b1" });
		await open(host, "b2", "b");
		await write(host, "b.txt");
		await report(host, "b2", "covered", { evidence: ["path:b.txt"] });
		await ok(host, "verify", { id: "b2" });
		const proven = await ok(host, "seal", { summary: "All required keys have path proof." });
		const data = sealDetails(proven);
		expect(data.verdict).toBe("proven");
		expect(data.passed).toBe(true);
		expect(data.summaryAuthor).toBe("director");
		expect(data.reportText).toContain("# Seal: proven");
		expect(data.reportText).toContain("## Coverage");
		expect(data.reportText).toContain("## Evidence");
		expect(data.artifacts).toHaveLength(1);
		expect(host.fs.stat(data.artifacts[0] ?? "").exists).toBe(true);
		expect(readFileSync(join(host.getCwd(), data.artifacts[0] ?? ""), "utf8")).toContain("Verdict: proven");

		await host.runCommand("ariadne", "done Chair accepts the proof.");
		expect(host.sentMessages.at(-1)?.content).toContain("chair: Chair accepts the proof.");
	});

	test("evidence hints match the bare path value", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, [
			{
				id: "a",
				description: "A is covered",
				required: true,
				evidenceHint: "path:proof.txt",
			},
		]);
		expect((await ok(host, "board", {})).content).toContain("hint=path:proof.txt");
		await open(host, "b1", "a");
		await write(host, "proof.txt");
		await report(host, "b1", "covered", { evidence: ["path:proof.txt"] });
		await ok(host, "verify", { id: "b1" });
		const data = sealDetails(await ok(host, "seal", {}));
		expect(codes(data.warnings)).not.toContain("EVIDENCE_HINT_MISSING");
	});

	test("retired required keys produce closed_with_gaps, not proven", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, keys(["a", "b"]));
		await open(host, "b1", "a");
		await write(host, "a.txt");
		await report(host, "b1", "covered", { evidence: ["path:a.txt"] });
		await ok(host, "verify", { id: "b1" });
		await setContract(host, keys(["a"]), { revise: true, reason: "b cannot be proven" });
		const result = await ok(host, "seal", {});
		const data = sealDetails(result);
		expect(data.verdict).toBe("closed_with_gaps");
		expect(data.passed).toBe(true);
		expect(codes(data.warnings)).toContain("RETIRED_UNPROVEN");
		expect(data.reportText).toContain("closed with gaps");
	});

	test("untracked and running terminal workers gate the seal", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		host.setAgents([{ id: "b1-2", name: "b1", kind: "sub", status: "running", parentId: "Main" }]);
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "b1-2", status: "completed" }] },
			isError: false,
		});
		await write(host, "a.txt");
		await report(host, "b1", "covered", { evidence: ["path:a.txt"] });
		await ok(host, "verify", { id: "b1" });
		const running = await ok(host, "seal", {});
		expect(codes(sealDetails(running).blockers)).toContain("RUNNING_TERMINAL_WORKER");

		host.setAgents([{ id: "untracked", name: "other", kind: "sub", status: "running", parentId: "Main" }]);
		const untracked = await ok(host, "seal", {});
		expect(codes(sealDetails(untracked).blockers)).toContain("UNTRACKED_AGENT");
	});
});

describe("spawn observer", () => {
	test("sync, batch, and async results record actual ids and models", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, keys(["a", "b", "c"]));
		await open(host, "b1", "a");
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "b1-2", status: "completed", resolvedModel: "p/m" }] },
			isError: false,
		});
		const board = await ok(host, "board", {});
		expect(board.content).toContain("agent=b1-2");
		const branch = details<BoardDetails>(board).branches.find(item => item.id === "b1");
		expect(branch?.spawn?.agentId).toBe("b1-2");
		expect(branch?.spawn?.model).toBe("p/m");

		await open(host, "b2", "b");
		await open(host, "b3", "c");
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { context: "campaign", tasks: [{ name: "b2" }, { name: "b3" }] },
			details: {
				results: [
					{ id: "b2", status: "completed" },
					{ id: "b3-7", status: "completed", resolvedModelIdentity: "q/n" },
				],
			},
			isError: false,
		});
		const afterBatch = details<BoardDetails>(await ok(host, "board", {}));
		expect(afterBatch.branches.find(item => item.id === "b2")?.spawn?.agentId).toBe("b2");
		expect(afterBatch.branches.find(item => item.id === "b3")?.spawn?.agentId).toBe("b3-7");
	});

	test("failed calls record no spawn; async progress records the running id", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, keys(["a", "b"]));
		await open(host, "b1", "a");
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: {},
			isError: true,
		});
		let board = details<BoardDetails>(await ok(host, "board", {}));
		expect(board.branches.find(item => item.id === "b1")?.spawn).toBeUndefined();

		await open(host, "b2", "b");
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b2" },
			details: { progress: [{ id: "b2-running", status: "running" }] },
			isError: false,
		});
		board = details<BoardDetails>(await ok(host, "board", {}));
		expect(board.branches.find(item => item.id === "b2")?.spawn?.agentId).toBe("b2-running");
	});
});

describe("policy guard and autonomy", () => {
	test("main execution is blocked, allowed writes and workers pass, and override is one-shot", async () => {
		const host = makeHost();
		await enter(host);
		for (const toolName of ["bash", "edit", "eval", "browser", "ast_edit"]) {
			const result = await host.fire("tool_call", { agent: MAIN, toolName, input: {} });
			expect(result?.block).toBe(true);
		}
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "lsp", input: { action: "rename" } }))?.block).toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "lsp", input: { action: "hover" } }))?.block).not.toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "notes.txt" } }))?.block).toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "local://x" } }))?.block).toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "out://report" } }))?.block).not.toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "agent://b1" } }))?.block).not.toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "proc://b1/kill" } }))?.block).not.toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "read", input: {} }))?.block).not.toBe(true);
		expect((await host.fire("tool_call", { agent: SUB, toolName: "bash", input: {} }))?.block).not.toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "task", input: { isolated: true } }))?.block).toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "vault://x" } }))?.block).toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "file://x" } }))?.block).toBe(true);
		for (const toolName of ["mcp__server__tool", "computer", "debug", "github"]) {
			expect((await host.fire("tool_call", { agent: MAIN, toolName, input: {} }))?.block).not.toBe(true);
		}

		await host.runCommand("ariadne", "override bash");
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "bash", input: {} }))?.block).not.toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "bash", input: {} }))?.block).toBe(true);
		const overrides = host.entries
			.map(entry => entry.data as Record<string, unknown>)
			.filter(event => event["type"] === "override");
		expect(overrides.some(event => (event["override"] as { consumedAt?: number }).consumedAt !== undefined)).toBe(true);
	});

	test("chair confirms, autopilot skips, and observer blocks writes and dispatch", async () => {
		const host = makeHost();
		await enter(host);
		host.setConfirm(false);
		const denied = await host.fire("tool_call", { agent: MAIN, toolName: "contract", input: {} });
		expect(denied?.block).toBe(true);
		expect(denied?.reason).toContain("CHAIR_DENIED");
		host.setConfirm(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "contract", input: {} }))?.block).not.toBe(true);

		await host.runCommand("ariadne", "autonomy autopilot");
		const before = host.confirmMessages.length;
		host.setConfirm(false);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "contract", input: {} }))?.block).not.toBe(true);
		expect(host.confirmMessages.length).toBe(before);

		await host.runCommand("ariadne", "autonomy observer");
		for (const toolName of ["contract", "open_branch", "task"]) {
			expect((await host.fire("tool_call", { agent: MAIN, toolName, input: {} }))?.block).toBe(true);
		}
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "agent://b1" } }))?.block).toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "proc://b1/kill" } }))?.block).toBe(true);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "write", input: { path: "out://report" } }))?.block).not.toBe(true);
		expect((await ok(host, "board", {})).isError).not.toBe(true);
		expect((await ok(host, "retro", {})).isError).not.toBe(true);
		expect((await ok(host, "seal", {})).isError).not.toBe(true);
	});
});

describe("board, retro, and status", () => {
	test("board supports compact and full, retro shows angles, and commands print", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		await report(host, "b1", "progress", {
			facts: [{ text: "observed", evidence: ["path:missing"] }],
			candidateIntents: ["candidate intent"],
			review: "solid",
		});
		const compact = await ok(host, "board", {});
		expect(compact.content).not.toContain("Facts and candidate intents");
		const full = await ok(host, "board", { detail: "full" });
		expect(full.content).toContain("observed");
		expect(full.content).toContain("candidate intent");
		const retro = await ok(host, "retro", {});
		expect(retro.content).toContain("angle-b1");
		expect(retro.content).toContain("review=solid");
		expect(retro.content).toContain("history://");

		await host.runCommand("ariadne", "board");
		expect(host.sentMessages.at(-1)?.customType).toBe("ariadne.board");
		await host.runCommand("ariadne", "retro");
		expect(host.sentMessages.at(-1)?.customType).toBe("ariadne.retro");
		expect(statusOf(host)).toContain("0/1 covered");
		expect((host.widgets.get("ariadne") ?? []).join("\n")).toContain("b1");
	});

	test("compact board respects its display budget while full does not", async () => {
		const host = makeHost({ config: { boardCompactTokens: 20 } });
		await enter(host);
		await setContract(host, keys(["a", "b", "c", "d", "e"]));
		const compact = await ok(host, "board", {});
		expect(compact.content).toContain("compacted");
		const full = await ok(host, "board", { detail: "full" });
		expect(full.content).not.toContain("compacted");
		expect(full.content).toContain("e [required]");
	});
});

describe("lease and liveness", () => {
	test("stale, quiet, and orphaned branches gate the seal", async () => {
		const host = makeHost({ config: { staleAfterMs: 100 } });
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		host.setAgents([{ id: "b1", name: "b1", kind: "sub", status: "running", parentId: "Main" }]);
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "b1", status: "running" }] },
			isError: false,
		});
		host.advance(200);
		expect((await ok(host, "board", {})).content).toContain("stale");

		host.setAgents([{ id: "b1", name: "b1", kind: "sub", status: "idle", parentId: "Main" }]);
		const quiet = sealDetails(await ok(host, "seal", {}));
		expect(codes(quiet.warnings)).toContain("QUIET_BRANCH");
		expect(codes(quiet.blockers)).toContain("ACTIVE_BRANCH");

		host.setAgents([{ id: "b1", name: "b1", kind: "sub", status: "aborted", parentId: "Main" }]);
		const orphaned = sealDetails(await ok(host, "seal", {}));
		expect(codes(orphaned.blockers)).toContain("ORPHANED_BRANCH");
	});

	test("a report renews the lease and closing the branch clears the claim", async () => {
		const host = makeHost({ config: { staleAfterMs: 100 } });
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		host.advance(50);
		await report(host, "b1", "progress");
		host.advance(60);
		expect((await ok(host, "board", {})).content).not.toContain("stale");
		host.advance(50);
		expect((await ok(host, "board", {})).content).toContain("stale");
		await report(host, "b1", "blocked");
		host.advance(500);
		expect((await ok(host, "board", {})).content).not.toContain("stale");
		const sealed = sealDetails(await ok(host, "seal", {}));
		expect(codes(sealed.blockers)).not.toContain("ORPHANED_BRANCH");
		expect(codes(sealed.blockers)).toContain("UNCOVERED_KEY");
	});
});

describe("stop and configured limits", () => {
	test("/ariadne stop kills live workers and closes their branches", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		host.setAgents([{ id: "b1", name: "b1", kind: "sub", status: "running", parentId: "Main" }]);
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "b1", status: "running" }] },
			isError: false,
		});
		await host.runCommand("ariadne", "stop");
		expect(host.kills).toEqual(["b1"]);
		const board = details<BoardDetails>(await ok(host, "board", {}));
		const branch = board.branches.find(item => item.id === "b1");
		expect(branch?.status).toBe("blocked");
		expect(branch?.disposition).toContain("stopped by chair");
		const sealed = sealDetails(await ok(host, "seal", {}));
		expect(codes(sealed.blockers)).not.toContain("ORPHANED_BRANCH");
		expect(codes(sealed.blockers)).toContain("UNCOVERED_KEY");
	});

	test("defaultTier and maxActiveBranches are honored", async () => {
		const tiered = makeHost({ config: { defaultTier: "fast" } });
		await enter(tiered);
		await setContract(tiered);
		const opened = await open(tiered, "b1", "a");
		expect(opened.content).toContain('agent: "sonic"');

		const active = makeHost({ config: { maxActiveBranches: 1 } });
		await enter(active);
		await setContract(active, keys(["a", "b"]));
		await open(active, "b1", "a");
		await open(active, "b2", "b");
		expect(codes(sealDetails(await ok(active, "seal", {})).warnings)).toContain("BUDGET_OVERRUN");
	});

	test("branch, attempt, and wall-clock budgets apply", async () => {
		const branchCap = makeHost({ config: { maxBranches: 1 } });
		await enter(branchCap);
		await setContract(branchCap, keys(["a", "b"]));
		await open(branchCap, "b1", "a");
		expect(await failed(branchCap, "open_branch", {
			id: "b2",
			role: "explore",
			scope: "Second",
			covers: "b",
			angle: "angle-b2",
		})).toContain("BUDGET_BRANCHES");

		const attemptCap = makeHost({ config: { maxAttemptsPerKey: 1 } });
		await enter(attemptCap);
		await setContract(attemptCap);
		await open(attemptCap, "b1", "a");
		await report(attemptCap, "b1", "progress");
		expect(await failed(attemptCap, "report", {
			id: "b1",
			outcome: "progress",
			summary: "second attempt",
		})).toContain("BUDGET_ATTEMPTS");

		const clock = makeHost();
		await enter(clock);
		await setContract(clock, keys(["a"]), { budget: { maxWallClockMs: 1 } });
		clock.advance(10);
		expect(codes(sealDetails(await ok(clock, "seal", {})).warnings)).toContain("BUDGET_OVERRUN");
	});

	test("wall-clock budget starts at the campaign, not the last revision", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host, keys(["a"]), { budget: { maxWallClockMs: 10 } });
		host.advance(8);
		await setContract(host, keys(["a", "b"]), { revise: true });
		host.advance(5);
		expect(codes(sealDetails(await ok(host, "seal", {})).warnings)).toContain("BUDGET_OVERRUN");
	});

	test("attempt floors warn on thin and retired proofs", async () => {
		const thin = makeHost({ config: { minAttempts: 2 } });
		await enter(thin);
		await setContract(thin);
		await open(thin, "b1", "a");
		await write(thin, "a.txt");
		await report(thin, "b1", "covered", { evidence: ["path:a.txt"] });
		await ok(thin, "verify", { id: "b1" });
		expect(codes(sealDetails(await ok(thin, "seal", {})).warnings)).toContain("THIN_PROOF");

		const retired = makeHost();
		await enter(retired);
		await setContract(retired, [
			{ id: "a", description: "A", required: true },
			{ id: "b", description: "B", required: true, minAttempts: 2 },
		]);
		await open(retired, "b1", "a");
		await write(retired, "a.txt");
		await report(retired, "b1", "covered", { evidence: ["path:a.txt"] });
		await ok(retired, "verify", { id: "b1" });
		await setContract(retired, [{ id: "a", description: "A", required: true }], {
			revise: true,
			reason: "b cannot be proven",
		});
		const data = sealDetails(await ok(retired, "seal", {}));
		expect(codes(data.warnings)).toContain("RETIRED_BEFORE_MIN_ATTEMPTS");
	});
});

describe("replay and session lifecycle", () => {
	test("restart replays the campaign, updates session identity, and restores tools", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		await report(host, "b1", "progress");
		const entries = host.branchEntries.map(entry => ({ ...entry }));

		const restarted = makeHost({ cwd: host.getCwd() });
		restarted.seedBranch(entries);
		restarted.setSessionId("session-2");
		await restarted.fire("session_start", { agent: MAIN });
		const board = await ok(restarted, "board", {});
		expect(board.content).toContain("Prove the campaign");
		expect(board.content).toContain("b1");
		expect(restarted.getActiveTools()).toContain("contract");
		expect(details<BoardDetails>(board).campaignId).not.toBe("");
		expect(details<BoardDetails>(board).sessionId).toBe("session-2");
		expect((restarted.widgets.get("ariadne") ?? []).join("\n")).toContain("b1");

		for (const event of ["session_switch", "session_branch", "session_tree"] as const) {
			await restarted.fire(event, { agent: MAIN });
			expect((await ok(restarted, "board", {})).content).toContain("Prove the campaign");
		}
	});

	test("duplicate seq is ignored, conflicting seq blocks, and unknown versions warn", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		const entries = host.branchEntries.map(entry => ({ ...entry })) as SessionEntryLike[];
		const last = entries.at(-1);
		if (last === undefined) throw new Error("campaign has no entries");
		entries.push({
			type: "custom",
			customType: "dev.ariadne.event",
			data: JSON.parse(JSON.stringify(last.data)) as unknown,
		});
		const duplicate = makeHost({ cwd: host.getCwd() });
		duplicate.seedBranch(entries);
		await duplicate.fire("session_start", { agent: MAIN });
		expect(codes(sealDetails(await ok(duplicate, "seal", {})).blockers)).not.toContain("CORRUPTION");

		const conflictEntries = host.branchEntries.map(entry => ({ ...entry })) as SessionEntryLike[];
		const conflictLast = conflictEntries.at(-1);
		if (conflictLast === undefined) throw new Error("campaign has no entries");
		const conflictData = JSON.parse(JSON.stringify(conflictLast.data)) as Record<string, unknown>;
		conflictData["at"] = 1;
		conflictEntries.push({ type: "custom", customType: "dev.ariadne.event", data: conflictData });
		const conflict = makeHost({ cwd: host.getCwd() });
		conflict.seedBranch(conflictEntries);
		await conflict.fire("session_start", { agent: MAIN });
		expect(codes(sealDetails(await ok(conflict, "seal", {})).blockers)).toContain("CORRUPTION");

		const malformed = makeHost({ cwd: host.getCwd() });
		const lastEvent = host.branchEntries.at(-1)?.data as Record<string, unknown> | undefined;
		const campaignId = typeof lastEvent?.["campaignId"] === "string" ? lastEvent["campaignId"] : "";
		malformed.seedBranch([
			...host.branchEntries,
			{
				type: "custom",
				customType: "dev.ariadne.event",
				data: {
					v: 2,
					campaignId,
					seq: 99,
					at: 1,
					sessionId: "s",
					directorAgentId: "Main",
					type: "open",
				},
			},
		]);
		await malformed.fire("session_start", { agent: MAIN });
		expect(codes(sealDetails(await ok(malformed, "seal", {})).blockers)).toContain("CORRUPTION");

		const unknown = makeHost({ cwd: host.getCwd() });
		unknown.seedBranch([
			...entries,
			{ type: "custom", customType: "dev.ariadne.event", data: { v: 99, type: "mode" } },
		]);
		await unknown.fire("session_start", { agent: MAIN });
		expect(unknown.notifications.some(item => item.text.includes("replay"))).toBe(true);
	});

	test("compaction injects the digest, session_clear keeps the ledger, and subagents are ignored", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		const compact = await host.fire("session_compacting", { agent: MAIN });
		expect(compact?.context?.[0]).toContain("Prove the campaign");
		await host.fire("session_clear", { agent: MAIN });
		expect((await ok(host, "board", {})).content).toContain("Prove the campaign");

		const before = host.getActiveTools();
		await host.fire("session_start", { agent: SUB });
		expect(host.getActiveTools()).toEqual(before);
	});

	test("/ariadne new resets the ledger and re-enters; /ariadne off leaves workers alive", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await open(host, "b1", "a");
		host.setAgents([{ id: "b1", name: "b1", kind: "sub", status: "running", parentId: "Main" }]);
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "b1", status: "running" }] },
			isError: false,
		});
		await host.runCommand("ariadne", "off");
		expect(host.kills).toEqual([]);
		expect(host.getActiveTools()).toEqual(["read", "bash"]);
		await enter(host);
		expect((await ok(host, "board", {})).content).toContain("Prove the campaign");

		await host.runCommand("ariadne", "new");
		expect(host.getSessionId()).toBe("session-2");
		expect(host.getActiveTools()).toContain("contract");
		expect((await ok(host, "board", {})).content).toContain("no contract");
	});
});

describe("Vibe exclusion and stripped tools", () => {
	test("refuses active Vibe, exits on activation, and warns when detection is unavailable", async () => {
		const host = makeHost();
		host.sessionModes = { getState: () => ({ vibe: { status: "active" } }) };
		await enter(host);
		expect(host.notifications.at(-1)?.level).toBe("error");
		expect(host.getActiveTools()).toEqual(["read", "bash"]);

		host.sessionModes = { getState: () => ({ vibe: { status: "inactive" } }) };
		await enter(host);
		expect(host.getActiveTools()).toContain("contract");
		await host.fire("mode_changed", { state: { vibe: { status: "active" } } });
		expect(host.getActiveTools()).toEqual(["read", "bash"]);

		const noModes = makeHost();
		await enter(noModes);
		expect(noModes.notifications.some(item => item.text.includes("Vibe check skipped"))).toBe(true);
		expect(noModes.getActiveTools()).toContain("contract");

		const replay = makeHost();
		replay.sessionModes = { getState: () => ({ vibe: { status: "inactive" } }) };
		await enter(replay);
		replay.sessionModes = { getState: () => ({ vibe: { status: "active" } }) };
		await replay.fire("session_start", { agent: MAIN });
		expect(replay.getActiveTools()).toEqual(["read", "bash"]);
	});

	test("session shutdown clears the campaign UI", async () => {
		const host = makeHost();
		await enter(host);
		expect(host.status.has("ariadne")).toBe(true);
		await host.fire("session_shutdown", { agent: MAIN });
		expect(host.status.has("ariadne")).toBe(false);
		expect(host.widgets.has("ariadne")).toBe(false);
	});

	test("choosing autonomy while inactive enters the mode", async () => {
		const host = makeHost();
		await host.runCommand("ariadne", "autonomy autopilot");
		expect(host.getActiveTools()).toContain("contract");
		host.setConfirm(false);
		expect((await host.fire("tool_call", { agent: MAIN, toolName: "contract", input: {} }))?.block).not.toBe(true);
	});

	test("board and retro commands still report when tools are stripped", async () => {
		const host = makeHost();
		await enter(host);
		await setContract(host);
		await host.setActiveTools(["read"]);
		await host.runCommand("ariadne", "board");
		expect(host.sentMessages.at(-1)?.content).toContain("Prove the campaign");
		await host.runCommand("ariadne", "retro");
		expect(host.sentMessages.at(-1)?.customType).toBe("ariadne.retro");
	});
});
