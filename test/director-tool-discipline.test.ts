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

const DEFAULT_BLOCKED = [
	"bash",
	"eval",
	"debug",
	"edit",
	"write",
	"ast_edit",
	"security_scan",
] as const;

async function expectDirectorBlocked(
	host: FakeHost,
	toolName: string,
	input: Record<string, unknown> = {},
	agent: AgentIdentity = MAIN,
): Promise<void> {
	const result = await call(host, toolName, input, agent);
	expect(result?.block).toBe(true);
	const reason = result?.reason ?? "";
	expect(reason.startsWith("DIRECTOR_TOOL_BLOCKED")).toBe(true);
	expect(reason).toContain(toolName);
	expect(reason).toContain("refused to the Director under the configured tool policy");
	expect(reason).toContain("Open a Branch and dispatch a Worker");
	expect(reason).toContain("/ariadne off");
}

describe("director tool policy guard", () => {
	test("allows read-only, planning, Campaign, and unlisted tools for the main director", async () => {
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
			"task",
			"lsp",
			"browser",
			"board",
			"retro",
			"contract",
			"mcp__analysis__inspect",
			"custom_tool",
			"unknown_tool",
		]) {
			expect((await call(host, toolName))?.block).not.toBe(true);
		}
		expect((await call(host, "lsp", { action: "rename" }))?.block).not.toBe(true);
	});

	test("blocks every default blocked tool and write path for the main director", async () => {
		const host = await makeHost();
		await enter(host);

		for (const toolName of DEFAULT_BLOCKED) {
			await expectDirectorBlocked(host, toolName);
		}
		for (const path of ["notes.txt", "local://x", "out://report", "agent://b1", "proc://b1/kill"]) {
			await expectDirectorBlocked(host, "write", { path });
		}
	});

	test("a visible policy-blocked tool call is refused without a Ledger write", async () => {
		const host = await makeHost();
		await enter(host);
		await host.setActiveTools([...host.getActiveTools(), "bash"]);
		expect(host.getActiveTools()).toContain("bash");
		const entriesBefore = host.entries.length;

		const result = await call(host, "bash");

		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("DIRECTOR_TOOL_BLOCKED");
		expect(result?.reason).toContain("bash");
		expect(host.getActiveTools()).toContain("bash");
		expect(host.entries).toHaveLength(entriesBefore);
	});

	test("a custom block list replaces defaults and blocks listed tools only", async () => {
		const host = await makeHost({ directorBlockedTools: ["lsp", "ghost_tool"] });
		await enter(host);

		await expectDirectorBlocked(host, "lsp", { action: "hover" });
		expect((await call(host, "bash"))?.block).not.toBe(true);
		expect((await call(host, "write", { path: "notes.txt" }))?.block).not.toBe(true);
		expect((await call(host, "read"))?.block).not.toBe(true);
	});

	test("allow mode blocks non-Campaign tools outside the allowed list and passes allowed plus Campaign tools", async () => {
		const host = await makeHost({
			directorToolMode: "allow",
			directorAllowedTools: ["read", "lsp", "task"],
		});
		await enter(host);

		for (const toolName of ["read", "lsp", "task", "contract", "board"]) {
			expect((await call(host, toolName))?.block).not.toBe(true);
		}
		for (const toolName of ["bash", "edit", "write", "browser", "custom_tool", "mcp__server__tool"]) {
			await expectDirectorBlocked(host, toolName);
		}
	});

	test("allow mode with an explicit empty list leaves only Campaign tools", async () => {
		const host = await makeHost({
			directorToolMode: "allow",
			directorAllowedTools: [],
		});
		await enter(host);

		for (const toolName of ["read", "lsp", "bash", "custom_tool"]) {
			await expectDirectorBlocked(host, toolName);
		}
		for (const toolName of ["contract", "board", "report", "suggest"]) {
			expect((await call(host, toolName))?.block).not.toBe(true);
		}
	});

	test("Campaign tools pass even when listed in the blocked configuration", async () => {
		const host = await makeHost({
			directorBlockedTools: ["contract", "open_branch", "bash"],
		});
		await enter(host);

		expect((await call(host, "contract"))?.block).not.toBe(true);
		expect((await call(host, "open_branch"))?.block).not.toBe(true);
		await expectDirectorBlocked(host, "bash");
	});

	test("a worker is unaffected by the director tool policy", async () => {
		const host = await makeHost();
		await enter(host);

		for (const toolName of DEFAULT_BLOCKED) {
			expect((await call(host, toolName, { path: "notes.txt" }, SUB))?.block).not.toBe(true);
		}
		const allowHost = await makeHost({
			directorToolMode: "allow",
			directorAllowedTools: [],
		});
		await enter(allowHost);
		expect((await call(allowHost, "bash", {}, SUB))?.block).not.toBe(true);
		expect((await call(allowHost, "edit", { path: "notes.txt" }, SUB))?.block).not.toBe(true);
	});

	test("mode off allows non-Campaign tools and refuses Campaign tools without a Ledger write", async () => {
		const host = await makeHost();
		const entriesBefore = host.entries.length;

		for (const toolName of ["bash", "write", "edit", "custom_tool"]) {
			expect((await call(host, toolName, { path: "notes.txt" }))?.block).not.toBe(true);
		}
		for (const toolName of ["contract", "board", "open_branch"]) {
			const decision = await call(host, toolName);
			expect(decision?.block).toBe(true);
			expect(decision?.reason).toContain("MODE_NOT_ACTIVE");
		}
		expect(host.entries.length).toBe(entriesBefore);
	});
});

describe("guard invariants", () => {
	test("observer autonomy keeps observer blocks before the Director surface policy", async () => {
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
			"record",
			"task",
		]) {
			const decision = await call(host, toolName);
			expect(decision?.block).toBe(true);
			expect(decision?.reason).toContain("OBSERVER_BLOCKED");
		}
		for (const path of ["agent://b1", "agent://b1/steer", "proc://b1/kill"]) {
			const decision = await call(host, "write", { path });
			expect(decision?.block).toBe(true);
			expect(decision?.reason).toContain("OBSERVER_BLOCKED");
		}
		await expectDirectorBlocked(host, "write", { path: "out://report" });
		await expectDirectorBlocked(host, "bash");
	});

	test("observer autonomy uses the same Director surface under allow mode", async () => {
		const host = await makeHost({
			directorToolMode: "allow",
			directorAllowedTools: ["read", "write"],
		});
		await enter(host);
		await setContract(host);
		await host.runCommand("ariadne", "autonomy observer");

		expect((await call(host, "write", { path: "out://report" }))?.block).not.toBe(true);
		const steering = await call(host, "write", { path: "agent://b1" });
		expect(steering?.block).toBe(true);
		expect(steering?.reason).toContain("OBSERVER_BLOCKED");
		await expectDirectorBlocked(host, "bash");
		await expectDirectorBlocked(host, "lsp");
	});

	test("the Director policy check runs before isolated task validation", async () => {
		const host = await makeHost({
			directorBlockedTools: ["task"],
			isolationPreset: "worktree",
		});
		await enter(host);

		await expectDirectorBlocked(host, "task", { isolated: true });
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
