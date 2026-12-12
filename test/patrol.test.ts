import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AriadneConfig } from "../src/ariadne/config";
import type { AgentIdentity, ToolResult } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const SUB: AgentIdentity = { kind: "sub", id: "worker-1", name: "task", depth: 1, parentId: "Main" };
const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(config: Partial<AriadneConfig> = {}): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-patrol-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd, config });
	await createAriadne(host);
	return host;
}

async function contract(host: FakeHost, ids = ["a"]): Promise<void> {
	await host.runTool("contract", {
		goal: "Prove the campaign",
		covers: ids.map(id => ({ id, description: `Property ${id}`, required: true })),
		constraints: ["read-only"],
	});
}

async function open(host: FakeHost, id: string, covers = "a", angle = `angle-${id}`): Promise<ToolResult> {
	return host.runTool("open_branch", {
		id,
		role: "explore",
		scope: `Establish evidence for ${covers} through ${id}`,
		entryPoints: ["src"],
		covers,
		angle,
	});
}

async function prove(host: FakeHost, id: string, covers = "a"): Promise<void> {
	await open(host, id, covers);
	await host.fs.write(`${id}.txt`, "proof");
	await host.runTool("report", { id, outcome: "covered", summary: "proof", evidence: [`path:${id}.txt`] });
	await host.runTool("verify", { id });
}

function lastUserMessage(host: FakeHost): string {
	return host.sentUserMessages.at(-1) ?? "";
}

describe("patrol digest", () => {
	test("the main patrol starts after the contract, wakes an idle director with agent attribution, and carries a compact digest", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		expect(host.intervalCount()).toBe(1);
		await contract(host, ["a", "b"]);
		expect(host.intervalCount()).toBe(2);

		await host.tick();
		const digest = host.sentUserMessages.find(item => item.includes("coverage=")) ?? "";
		expect(host.sentUserMessageAttributions.every(item => item === "agent")).toBe(true);
		expect(digest).toContain("coverage=");
		expect(digest).toContain("frontier=");
		expect(digest).toContain("owned=");
		expect(digest).toContain("running=");
		expect(digest).toContain("Intent");
		expect(digest).not.toContain("Candidate ranking");
		expect(digest).not.toContain("## Coverage");
	});

	test("a busy director is skipped and a disabled patrol registers no timer", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		host.setDirectorBusy(true);
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before);

		const disabled = await makeHost({ patrolIntervalMs: 0 });
		await disabled.runCommand("ariadne");
		await contract(disabled);
		expect(disabled.intervalCount()).toBe(1);
	});

	test("the patrol wakes while live work exists with no new attempt and never kills the worker", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		host.setAgents([{ id: "worker-1", name: "b1", kind: "sub", status: "running", running: true, parentId: "Main" }]);
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "worker-1", status: "running" }] },
			isError: false,
		});
		const attemptsBefore = host.entries.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBeGreaterThan(0);
		expect(host.kills).toEqual([]);
		expect(host.entries.length).toBe(attemptsBefore);
	});

	test("an exhausted soft effort window alerts without killing the worker", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await host.runTool("open_branch", {
			id: "b1",
			role: "explore",
			scope: "Probe service a",
			entryPoints: ["src"],
			covers: "a",
			angle: "angle-b1",
			effortMs: 50,
		});
		host.setAgents([{ id: "worker-1", name: "b1", kind: "sub", status: "running", running: true, parentId: "Main" }]);
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "worker-1", status: "running" }] },
			isError: false,
		});
		host.advance(60);
		await host.tick();
		expect(host.sentUserMessages.some(item => item.includes("EFFORT_WINDOW"))).toBe(true);
		expect(host.kills).toEqual([]);
	});

	test("an empty required-key frontier produces a recovery message with prior paths", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host, ["a", "b"]);
		await prove(host, "b1", "a");
		await open(host, "b2", "b", "angle-b2");
		await host.runTool("report", {
			id: "b2",
			outcome: "exhausted",
			summary: "no further angle",
			candidateIntents: ["inspect the admin port"],
		});
		await host.tick();
		const message = lastUserMessage(host);
		expect(message).toContain("Recovery for coverage key b");
		expect(message).toContain("Prior angles:");
		expect(message).toContain('<ariadne-untrusted label="prior-angles">');
		expect(message).toContain('<ariadne-untrusted label="candidate-intent">');
		expect(message).toContain("inspect the admin port");
		expect(message).toContain("Done when the key has a live Intent");
		expect(host.kills).toEqual([]);
	});

	test("three unchanged recovery rounds surface chair attention", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host, ["a", "b"]);
		await prove(host, "b1", "a");
		await host.tick();
		await host.tick();
		await host.tick();
		const attention =
			host.notifications.some(item => item.text.includes("CHAIR_ATTENTION")) ||
			host.sentUserMessages.some(item => item.includes("CHAIR_ATTENTION"));
		expect(attention).toBe(true);
		const board = await host.runTool("board", {});
		expect(board.content).toContain("CHAIR_ATTENTION");
		expect(host.status.get("ariadne") ?? "").toContain("CHAIR_ATTENTION");
	});
});

describe("worker suggestions", () => {
	test("suggest is advisory, writes no ledger entry, and wakes an idle director", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		const before = host.entries.length;
		const suggested = await host.runTool(
			"suggest",
			{ id: "b1", scope: "inspect the admin service", angle: "port 8443", evidence: ["path:scan.txt"] },
			SUB,
		);
		expect(suggested.isError).not.toBe(true);
		expect(host.entries.length).toBe(before);
		const message = host.sentUserMessages.find(item => item.includes("inspect the admin service"));
		expect(message).toContain('<ariadne-untrusted label="suggestion">');
		expect(message).toContain('"scope":"inspect the admin service"');
	});

	test("a duplicate suggestion sends a correction and keeps the worker brief unchanged", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		host.setAgents([{ id: "worker-1", name: "b1", kind: "sub", status: "running", running: true, parentId: "Main" }]);
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: { results: [{ id: "worker-1", status: "running" }] },
			isError: false,
		});
		await host.runTool(
			"suggest",
			{ id: "b1", scope: "inspect the admin service", angle: "port 8443", evidence: ["path:scan.txt"] },
			SUB,
		);
		const duplicate = await host.runTool("add_intents", {
			intents: [{ scope: "inspect the admin service", key: "a", angle: "port 8443" }],
			duplicateSuggestions: [{ id: "b1" }],
		});
		expect(duplicate.isError).not.toBe(true);
		expect(host.deliveries.some(item => item.agentId === "worker-1" && /stay/i.test(item.text))).toBe(true);
		expect(host.entries.some(entry => JSON.stringify(entry.data).includes("DUPLICATE_INTENT"))).toBe(true);
	});
});
