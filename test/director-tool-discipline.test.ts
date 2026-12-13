import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AriadneConfig } from "../src/ariadne/config";
import type { AgentIdentity, AriadneHostResult } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const SUB: AgentIdentity = { kind: "sub", id: "worker-1", name: "task", depth: 1, parentId: "Main" };
const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(config: Partial<AriadneConfig> = {}): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-discipline-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd, config });
	await createAriadne(host);
	return host;
}

async function call(
	host: FakeHost,
	toolName: string,
	input: Record<string, unknown> = {},
	agent: AgentIdentity = MAIN,
): Promise<AriadneHostResult<"tool_call">> {
	return host.fire("tool_call", { agent, toolName, input });
}

async function enter(host: FakeHost): Promise<void> {
	await host.runCommand("ariadne");
}

async function setContract(host: FakeHost): Promise<void> {
	const result = await host.runTool("contract", {
		goal: "Prove the campaign",
		covers: [{ id: "a", description: "Description for a", required: true }],
	});
	if (result.isError === true) throw new Error(result.content);
}

describe("prompt-level tool discipline", () => {
	test("allows read-only, planning, and unclassified tools for the main director", async () => {
		const host = await makeHost();
		await enter(host);

		for (const toolName of [
			"read",
			"grep",
			"glob",
			"find",
			"ast_grep",
			"web_search",
			"wait",
			"todo",
			"board",
			"retro",
			"mcp__analysis__inspect",
			"custom_tool",
			"unknown_tool",
		]) {
			expect((await call(host, toolName))?.block).not.toBe(true);
		}
		expect((await call(host, "lsp", { action: "hover" }))?.block).not.toBe(true);
	});

	test("allows execution and file edits for the main director", async () => {
		const host = await makeHost();
		await enter(host);

		for (const toolName of ["bash", "edit", "eval", "browser", "ast_edit"]) {
			expect((await call(host, toolName))?.block).not.toBe(true);
		}
		expect((await call(host, "lsp", { action: "rename" }))?.block).not.toBe(true);
		for (const path of ["notes.txt", "local://x", "out://report", "agent://b1", "proc://b1/kill"]) {
			expect((await call(host, "write", { path }))?.block).not.toBe(true);
		}
	});

	test("a worker is unaffected by director discipline", async () => {
		const host = await makeHost();
		await enter(host);

		expect((await call(host, "bash", {}, SUB))?.block).not.toBe(true);
		expect((await call(host, "write", { path: "notes.txt" }, SUB))?.block).not.toBe(true);
	});

});

describe("guard invariants", () => {
	test("observer autonomy still blocks its tool set and steering", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		await host.runCommand("ariadne", "autonomy observer");

		for (const toolName of [
			"contract",
			"add_intents",
			"open_branch_for_intent",
			"open_branch",
			"open_wave",
			"attach",
			"adopt",
			"cancel",
			"correct",
			"resume",
			"record_decision",
			"task",
		]) {
			expect((await call(host, toolName))?.block).toBe(true);
		}
		for (const path of ["agent://b1", "agent://b1/steer", "proc://b1/kill"]) {
			expect((await call(host, "write", { path }))?.block).toBe(true);
		}
		expect((await call(host, "write", { path: "out://report" }))?.block).not.toBe(true);
		expect((await call(host, "bash"))?.block).not.toBe(true);
	});

	test("isolated task dispatch still requires a live branch under the preset", async () => {
		const host = await makeHost({ isolationPreset: "worktree" });
		await enter(host);
		await setContract(host);

		const blocked = await call(host, "task", { isolated: true });
		expect(blocked?.block).toBe(true);
		expect(blocked?.reason).toContain("ISOLATED_TASK_BLOCKED");

		await host.runTool("open_branch", {
			id: "b1",
			role: "explore",
			scope: "Establish evidence for a",
			covers: "a",
			angle: "angle-b1",
		});
		expect((await call(host, "task", { name: "b1", isolated: true }))?.block).not.toBe(true);
		expect((await call(host, "task", { name: "b2", isolated: true }))?.block).toBe(true);
	});

	test("chair autonomy still confirms the contract and a denial blocks", async () => {
		const host = await makeHost({ autonomy: "chair" });
		await enter(host);

		expect((await call(host, "contract"))?.block).not.toBe(true);
		expect(host.confirmMessages).toHaveLength(1);

		host.setConfirm(false);
		const denied = await call(host, "contract");
		expect(denied?.block).toBe(true);
		expect(denied?.reason).toContain("CHAIR_DENIED");
	});
});
