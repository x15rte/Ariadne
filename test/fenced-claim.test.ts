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
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-claim-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd, config });
	await createAriadne(host);
	return host;
}

async function enter(host: FakeHost): Promise<void> {
	await host.runCommand("ariadne");
}

async function contract(host: FakeHost, ids = ["a"]): Promise<void> {
	await host.runTool("contract", {
		goal: "Prove the campaign",
		covers: ids.map(id => ({ id, description: `Property ${id}`, required: true })),
		constraints: ["read-only"],
	});
}

async function open(host: FakeHost, id: string, covers = "a", overrides: Record<string, unknown> = {}): Promise<ToolResult> {
	return host.runTool("open_branch", {
		id,
		role: "explore",
		scope: `Establish evidence for ${covers} through ${id}`,
		entryPoints: ["src"],
		covers,
		angle: `angle-${id}`,
		...overrides,
	});
}

async function report(host: FakeHost, id: string, outcome: string, overrides: Record<string, unknown> = {}): Promise<ToolResult> {
	return host.runTool("report", { id, outcome, summary: `${outcome} for ${id}`, ...overrides });
}

async function linkWorker(host: FakeHost, branchId: string, agentId = branchId): Promise<void> {
	host.setAgents([{ id: agentId, name: branchId, kind: "sub", status: "running", running: true, parentId: "Main" }]);
	await host.fire("tool_result", {
		agent: MAIN,
		toolName: "task",
		input: { name: branchId },
		details: { results: [{ id: agentId, status: "running" }] },
		isError: false,
	});
}

interface BranchView {
	id: string;
	status: string;
	intentId?: string;
	claim?: { token: string; expiresAt: number; lostAt?: number; ownerAgentId?: string };
	checkpoint?: { stage: string; nextStep: string; evidence: { value: string }[] };
	crosscheck?: { agreement: string; evidence: { value: string }[] };
	spawn?: { agentId: string };
	attempts: { outcome: string; summary: string }[];
	parentId?: string;
}

interface BoardView {
	branches: BranchView[];
	intents: { id: string; status: string; key?: string }[];
	coverage: { counts: Record<string, number>; cells: { key: { id: string }; state: string }[] };
}

interface SealView {
	blockers: { code: string }[];
	warnings: { code: string }[];
}

function board(host: FakeHost): Promise<ToolResult> {
	return host.runTool("board", {});
}

function branch(view: BoardView, id: string): BranchView | undefined {
	return view.branches.find(item => item.id === id);
}

describe("fenced claim and atomic cancel", () => {
	test("a claim acquires, activity renews it, a checkpoint holds it, and a terminal report releases it", async () => {
		const host = await makeHost({ staleAfterMs: 100 });
		await enter(host);
		await contract(host);
		await open(host, "b1");
		const first = (await board(host)).details as BoardView;
		const claim = branch(first, "b1")?.claim;
		expect(claim?.token).toBeTruthy();
		expect(claim?.expiresAt).toBeGreaterThan(host.now());

		host.advance(50);
		await report(host, "b1", "progress", { stage: "map", nextStep: "inspect", evidence: ["cmd:scan"] });
		const checkpointed = (await board(host)).details as BoardView;
		expect(branch(checkpointed, "b1")?.status).toBe("checkpointed");
		expect(branch(checkpointed, "b1")?.claim?.token).toBe(claim?.token);
		expect(branch(checkpointed, "b1")?.checkpoint?.stage).toBe("map");
		expect(branch(checkpointed, "b1")?.checkpoint?.nextStep).toBe("inspect");

		await report(host, "b1", "blocked", { summary: "external blocker" });
		const terminal = (await board(host)).details as BoardView;
		expect(branch(terminal, "b1")?.status).toBe("blocked");
		expect(branch(terminal, "b1")?.claim).toBeUndefined();
		expect(branch(terminal, "b1")?.intentId).toBeTruthy();
	});

	test("cancel kills, records a canceled outcome, releases the claim, and opens the slot", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await linkWorker(host, "b1", "worker-1");
		const canceled = await host.runTool("cancel", { id: "b1", reason: "chair stop" });
		expect(canceled.isError).not.toBe(true);
		expect(host.kills).toEqual(["worker-1"]);
		const view = (await board(host)).details as BoardView;
		expect(branch(view, "b1")?.status).toBe("canceled");
		expect(branch(view, "b1")?.attempts.at(-1)?.outcome).toBe("canceled");
		expect(branch(view, "b1")?.claim).toBeUndefined();
		expect(branch(view, "b1")?.attempts.at(-1)?.summary).toContain("chair stop");

		const replacement = await open(host, "b2", "a", { angle: "angle-b2" });
		expect(replacement.isError).not.toBe(true);
	});

	test("a failed kill leaves the branch live", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await linkWorker(host, "b1", "worker-1");
		host.setKillFailure("worker refuses to stop");
		const failed = await host.runTool("cancel", { id: "b1", reason: "chair stop" });
		expect(failed.isError).toBe(true);
		expect(failed.content).toContain("CANCEL_FAILED");
		const view = (await board(host)).details as BoardView;
		expect(branch(view, "b1")?.status).not.toBe("canceled");
		expect(branch(view, "b1")?.attempts.some(attempt => attempt.outcome === "canceled")).toBe(false);
	});

	test("an expired claim is marked lost without killing the worker and can be taken over", async () => {
		const host = await makeHost({ staleAfterMs: 100, autoReclaim: true });
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await linkWorker(host, "b1", "worker-1");
		const before = (await board(host)).details as BoardView;
		const oldToken = branch(before, "b1")?.claim?.token;
		host.advance(200);
		await board(host);
		expect(host.kills).toEqual([]);
		const lost = (await board(host)).details as BoardView;
		expect(branch(lost, "b1")?.claim?.lostAt).toBeGreaterThan(0);

		const attached = await host.runTool("attach", { id: "b1", agentId: "worker-2" });
		expect(attached.isError).not.toBe(true);
		const late = await host.runTool("report", {
			id: "b1",
			outcome: "progress",
			summary: "late result",
			claimToken: oldToken,
		});
		expect(late.isError).toBe(true);
		expect(late.content).toContain("CLAIM_LOST");
		const view = (await board(host)).details as BoardView;
		expect(branch(view, "b1")?.attempts.some(attempt => attempt.summary === "late result")).toBe(false);
	});

	test("a running Branch past the stall threshold warns STALLED_BRANCH", async () => {
		const host = await makeHost({ staleAfterMs: 50 });
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await linkWorker(host, "b1", "worker-1");
		host.advance(60);
		const sealed = await host.runTool("seal", {});
		const details = sealed.details as SealView;
		expect(details.warnings.map(item => item.code)).toContain("STALLED_BRANCH");
	});

	test("a revived idle agent is attached and an untracked agent can be adopted", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await linkWorker(host, "b1", "worker-1");
		host.setAgents([{ id: "worker-1", name: "b1", kind: "sub", status: "idle", running: false, parentId: "Main" }]);
		const attached = await host.runTool("attach", { id: "b1", agentId: "worker-1" });
		expect(attached.isError).not.toBe(true);
		let view = (await board(host)).details as BoardView;
		expect(branch(view, "b1")?.spawn?.agentId).toBe("worker-1");
		expect(branch(view, "b1")?.status).toBe("running");

		const adoptedHost = await makeHost();
		await enter(adoptedHost);
		await contract(adoptedHost);
		await open(adoptedHost, "b2");
		adoptedHost.setAgents([{ id: "worker-9", name: "b2", kind: "sub", status: "parked", running: false, parentId: "Main" }]);
		const adopted = await adoptedHost.runTool("adopt", { id: "b2", agentId: "worker-9" });
		expect(adopted.isError).not.toBe(true);
		view = (await board(adoptedHost)).details as BoardView;
		expect(branch(view, "b2")?.spawn?.agentId).toBe("worker-9");
		expect(branch(view, "b2")?.status).toBe("running");
	});
});

describe("checkpoint crosscheck and resume", () => {
	test("the first verified cover wins and a sibling stops at its next checkpoint with a crosscheck", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await open(host, "b2", "a", { angle: "angle-b2" });
		await host.fs.write("proof.txt", "proof");
		await report(host, "b1", "covered", { evidence: ["path:proof.txt"] });
		await host.runTool("verify", { id: "b1" });

		const sibling = await report(host, "b2", "progress", {
			stage: "crosscheck",
			nextStep: "stop",
			evidence: ["cmd:independent-check"],
		});
		expect(sibling.isError).not.toBe(true);
		const view = (await board(host)).details as BoardView;
		expect(branch(view, "b1")?.status).toBe("covered");
		expect(branch(view, "b2")?.status).toBe("crosscheck");
		expect(branch(view, "b2")?.crosscheck?.agreement).toBeTruthy();
		expect(branch(view, "b2")?.attempts.some(attempt => attempt.outcome === "covered")).toBe(false);
		expect(branch(view, "b2")?.claim).toBeUndefined();
	});

	test("a conflicting crosscheck is a warning and does not unverify the winner", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await open(host, "b2", "a", { angle: "angle-b2" });
		await host.fs.write("proof.txt", "proof");
		await report(host, "b1", "covered", { evidence: ["path:proof.txt"] });
		await host.runTool("verify", { id: "b1" });
		await report(host, "b2", "refuted", { summary: "counterexample", evidence: ["cmd:counterexample"] });

		const view = (await board(host)).details as BoardView;
		expect(branch(view, "b1")?.status).toBe("covered");
		expect(branch(view, "b2")?.crosscheck?.agreement).toBe("conflict");
		const sealed = await host.runTool("seal", {});
		const sealedDetails = sealed.details as SealView;
		expect(sealedDetails.warnings.map(item => item.code)).toContain("CROSSCHECK_CONFLICT");
	});

	test("the crosscheck window alerts without cancelling a sibling", async () => {
		const host = await makeHost({ crosscheckWindowMs: 50 });
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await open(host, "b2", "a", { angle: "angle-b2" });
		await host.fs.write("proof.txt", "proof");
		await report(host, "b1", "covered", { evidence: ["path:proof.txt"] });
		await host.runTool("verify", { id: "b1" });
		host.advance(60);
		await host.tick();
		expect(host.kills).toEqual([]);
		expect(
			host.notifications.some(item => item.text.includes("CROSSCHECK")) ||
				host.sentUserMessages.some(item => item.includes("CROSSCHECK")),
		).toBe(true);
		const view = (await board(host)).details as BoardView;
		expect(branch(view, "b2")?.status).not.toBe("canceled");
	});

	test("resume closes the old branch and opens a new branch from its checkpoint", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await report(host, "b1", "progress", {
			stage: "map",
			nextStep: "inspect the service",
			evidence: ["cmd:scan"],
		});
		const resumed = await host.runTool("resume", {
			id: "b1",
			newId: "b1r",
			checkpointPath: "checkpoints/b1.md",
		});
		expect(resumed.isError).not.toBe(true);
		const view = (await board(host)).details as BoardView;
		expect(branch(view, "b1")?.status).toBe("canceled");
		expect(branch(view, "b1r")?.status).toBe("open");
		expect(branch(view, "b1r")?.parentId).toBe("b1");
		const resumedDetails = resumed.details as { brief?: string };
		expect(resumedDetails.brief).toContain("checkpoints/b1.md");
		const sealedDetails = (await host.runTool("seal", {})).details as SealView;
		expect(sealedDetails.blockers.length).toBeGreaterThan(0);
	});

	test("owned and running are separate counts", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await open(host, "b2");
		await report(host, "b2", "progress", { stage: "map", nextStep: "inspect" });
		const status = host.status.get("ariadne") ?? "";
		expect(status).toContain("owned");
		expect(status).toContain("running");
		const view = (await board(host)).details as BoardView;
		expect(view.coverage.counts["owned"]).toBe(2);
		expect(view.coverage.counts["running"]).toBeGreaterThanOrEqual(0);
	});
});
