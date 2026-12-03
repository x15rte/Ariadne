import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AriadneConfig } from "../src/ariadne/config";
import type { AgentIdentity, AriadneHostResult, AriadneTool } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(config: Partial<AriadneConfig> = {}): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-read-approved-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd, config });
	await createAriadne(host);
	return host;
}

function registeredTool(name: string, approval?: "read" | "write" | "exec"): AriadneTool {
	const tool: AriadneTool = {
		name,
		description: `${name} test tool`,
		parameters: {},
		execute: async () => ({ content: `${name} result` }),
	};
	if (approval !== undefined) tool.approval = approval;
	return tool;
}

async function call(
	host: FakeHost,
	toolName: string,
	input: Record<string, unknown> = {},
): Promise<AriadneHostResult<"tool_call">> {
	return host.fire("tool_call", { agent: MAIN, toolName, input });
}

describe("read-approved director tools", () => {
	test("allows read approval and blocks write and exec approval", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		host.registerTool(registeredTool("analysis_read", "read"));
		host.registerTool(registeredTool("analysis_write", "write"));
		host.registerTool(registeredTool("analysis_exec", "exec"));

		expect((await call(host, "analysis_read"))?.block).not.toBe(true);
		const writeResult = await call(host, "analysis_write");
		expect(writeResult?.block).toBe(true);
		expect(writeResult?.reason).toContain("POLICY_BLOCKED");
		expect(writeResult?.reason).toContain("/ariadne override");
		expect((await call(host, "analysis_exec"))?.block).toBe(true);
	});

	test("keeps execution tools blocked and lsp writes blocked", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		for (const name of ["bash", "edit", "eval", "browser", "ast_edit"]) {
			host.registerTool(registeredTool(name, "read"));
			expect((await call(host, name))?.block).toBe(true);
		}
		expect((await call(host, "lsp", { action: "rename" }))?.block).toBe(true);
		expect((await call(host, "lsp", { action: "hover" }))?.block).not.toBe(true);
		expect((await call(host, "write", { path: "notes.txt" }))?.block).toBe(true);
		expect((await call(host, "write", { path: "out://report" }))?.block).not.toBe(true);
	});

	test("allows read-safe built-ins and campaign tools", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		for (const name of ["read", "grep", "glob", "find", "web_search"]) {
			expect((await call(host, name))?.block).not.toBe(true);
		}
		expect((await call(host, "task", {}))?.block).not.toBe(true);
		expect((await call(host, "board", {}))?.block).not.toBe(true);
	});

	test("admits an allowlisted tool without approval metadata", async () => {
		const host = await makeHost({ readOnlyTools: ["mcp__analysis__inspect"] });
		await host.runCommand("ariadne");
		host.registerTool(registeredTool("mcp__analysis__inspect"));
		host.registerTool(registeredTool("mcp__analysis__other"));

		expect((await call(host, "mcp__analysis__inspect"))?.block).not.toBe(true);
		const blocked = await call(host, "mcp__analysis__other");
		expect(blocked?.block).toBe(true);
		expect(blocked?.reason).toContain("readOnlyTools");
		expect(blocked?.reason).toContain("/ariadne override");
	});

	test("the allowlist does not admit write-approved tools", async () => {
		const host = await makeHost({ readOnlyTools: ["mcp__analysis__write"] });
		await host.runCommand("ariadne");
		host.registerTool(registeredTool("mcp__analysis__write", "write"));

		expect((await call(host, "mcp__analysis__write"))?.block).toBe(true);
	});

	test("chair override allows exactly one unknown tool call", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		host.registerTool(registeredTool("mcp__analysis__unknown"));

		expect((await call(host, "mcp__analysis__unknown"))?.block).toBe(true);
		await host.runCommand("ariadne", "override mcp__analysis__unknown");
		expect((await call(host, "mcp__analysis__unknown"))?.block).not.toBe(true);
		expect((await call(host, "mcp__analysis__unknown"))?.block).toBe(true);

		const consumed = host.entries.some(entry => {
			const data = entry.data;
			if (typeof data !== "object" || data === null) return false;
			if (!("type" in data) || data.type !== "override") return false;
			const override = "override" in data ? data.override : undefined;
			if (typeof override !== "object" || override === null) return false;
			return "consumedAt" in override && typeof override.consumedAt === "number";
		});
		expect(consumed).toBe(true);
	});
});
