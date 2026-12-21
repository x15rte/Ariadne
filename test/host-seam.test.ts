import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AriadneConfig } from "../src/ariadne/config";
import type { AgentIdentity } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(config: Partial<AriadneConfig> = {}): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-host-seam-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd, config });
	await createAriadne(host);
	return host;
}

async function enter(host: FakeHost): Promise<void> {
	await host.runCommand("ariadne");
}

async function contract(host: FakeHost): Promise<void> {
	await host.runTool("contract", {
		goal: "Prove the campaign",
		covers: [{ id: "a", description: "Property a", required: true }],
		constraints: ["read-only"],
	});
}

async function openBranch(host: FakeHost, id: string): Promise<void> {
	await host.runTool(
		"open_branch",
		{
			id,
			role: "explore",
			scope: `Establish evidence for a through ${id}`,
			entryPoints: ["src"],
			covers: "a",
			angle: `angle-${id}`,
		},
		MAIN,
	);
}

async function startWorker(host: FakeHost, id: string, name = id): Promise<void> {
	await host.fire("subagent_lifecycle", {
		agent: { kind: "sub", id, name, depth: 1, parentId: "Main" },
		status: "started",
	});
}

async function linkWorker(host: FakeHost, id: string, status = "running"): Promise<void> {
	await host.fire("tool_result", {
		agent: MAIN,
		toolName: "task",
		input: { name: id },
		details: { results: [{ id, status }] },
		isError: false,
	});
}

describe("host seam activity and idle", () => {
	test("idle state is observable and a wake records agent attribution", async () => {
		const host = await makeHost();

		expect(host.isIdle()).toBe(true);
		host.setDirectorBusy(true);
		expect(host.isIdle()).toBe(false);

		await host.sendUserMessage("patrol digest", { attribution: "agent" });
		await host.sendUserMessage("chair directive");

		expect(host.sentUserMessages).toEqual(["patrol digest", "chair directive"]);
		expect(host.sentUserMessageAttributions).toEqual(["agent", "user"]);
	});

	test("file metadata reports directory-ness and modification time", async () => {
		const host = await makeHost();
		await host.fs.write("nested/leaf.txt", "proof");

		const file = host.fs.stat("nested/leaf.txt");
		expect(file).toMatchObject({ exists: true, isFile: true, isDirectory: false });
		expect(file.mtimeMs).toBeGreaterThan(0);

		const directory = host.fs.stat("nested");
		expect(directory).toMatchObject({ exists: true, isFile: false, isDirectory: true });
		expect(directory.mtimeMs).toBeGreaterThan(0);

		expect(host.fs.stat("absent")).toEqual({
			exists: false,
			isFile: false,
			isDirectory: false,
			size: 0,
			mtimeMs: 0,
		});
	});

	test("recursive listing is sorted and cwd-relative", async () => {
		const host = await makeHost();
		await host.fs.write("b.txt", "");
		await host.fs.write("dir/z.txt", "");
		await host.fs.write("dir/sub/a.txt", "");

		expect(host.fs.list(".")).toEqual([
			"b.txt",
			"dir",
			"dir/sub",
			"dir/sub/a.txt",
			"dir/z.txt",
		]);
		expect(host.fs.list("dir")).toEqual(["dir/sub", "dir/sub/a.txt", "dir/z.txt"]);
		expect(host.fs.list("b.txt")).toEqual([]);
	});

	test("clearing a managed interval removes it from the host", async () => {
		const host = await makeHost();
		const clear = host.setInterval(() => undefined, 50);
		expect(host.intervalCount()).toBe(1);

		clear();
		expect(host.intervalCount()).toBe(0);
	});

	test("status and widget show a live branch's last activity without a model call", async () => {
		const host = await makeHost();
		await enter(host);
		expect(host.status.get("ariadne")).toBe(
			"ARIADNE · 0/0 covered · owned 0 · running 0 · 0 orphaned · 0 quiet",
		);
		await contract(host);
		await openBranch(host, "b1");
		host.setAgents([
			{
				id: "b1",
				name: "b1",
				kind: "sub",
				status: "running",
				running: true,
				parentId: "Main",
				activity: "reading  src/app.ts",
				lastActivity: host.now() - 12_000,
			},
		]);
		await linkWorker(host, "b1");

		const widget = (host.widgets.get("ariadne") ?? []).join("\n");
		expect(widget).toMatch(/^b1 · running/m);
		expect(widget).not.toContain("covered · owned");
		expect(widget).toContain("last=12s");
		expect(widget).toContain("activity=reading src/app.ts");

		const status = host.status.get("ariadne") ?? "";
		expect(status).toContain("0/1 covered");
		expect(status).not.toContain("last=");
		expect(status).not.toContain("activity=");
	});
});

describe("live status refresh", () => {
	function statusOf(host: FakeHost): string {
		return host.status.get("ariadne") ?? "";
	}

	function widgetOf(host: FakeHost): string {
		return (host.widgets.get("ariadne") ?? []).join("\n");
	}

	const runningWorker = (id: string, name: string, host: FakeHost) => ({
		id,
		name,
		kind: "sub" as const,
		status: "running" as const,
		running: true,
		parentId: "Main",
		activity: "reading src/app.ts",
		lastActivity: host.now(),
	});

	test("a tick advances the activity age and moves the count from owned to running", async () => {
		const host = await makeHost({ patrolIntervalMs: 0 });
		await enter(host);
		expect(host.intervalCount()).toBe(1);
		await contract(host);
		await openBranch(host, "b1");
		expect(statusOf(host)).toContain("owned 1 · running 0");

		host.setAgents([runningWorker("worker-1", "b1", host)]);
		await startWorker(host, "worker-1", "b1");
		expect(statusOf(host)).toContain("owned 0 · running 1");

		const entries = host.branchEntries.length;
		const messages = host.sentUserMessages.length;
		host.advance(5000);
		await host.tick();

		expect(statusOf(host)).toContain("running 1");
		expect(statusOf(host)).not.toContain("last=");
		expect(widgetOf(host)).toContain("last=5s");
		expect(host.branchEntries.length).toBe(entries);
		expect(host.sentUserMessages.length).toBe(messages);
	});

	test("the widget shows the stale marker once the lease expires", async () => {
		const host = await makeHost({ patrolIntervalMs: 0, staleAfterMs: 1000 });
		await enter(host);
		await contract(host);
		await openBranch(host, "b1");
		host.setAgents([runningWorker("worker-1", "b1", host)]);
		await startWorker(host, "worker-1", "b1");
		expect(widgetOf(host)).not.toContain("stale");

		host.advance(1500);
		await host.tick();

		expect(widgetOf(host)).toContain("b1 · running stale");
	});

	test("CHAIR_ATTENTION stays in the status line across a refresh", async () => {
		const host = await makeHost({ patrolIntervalMs: 0 });
		await enter(host);
		await contract(host);
		await host.runCommand("ariadne", "seal CHAIR_ATTENTION: release gate");
		expect(statusOf(host)).toContain("CHAIR_ATTENTION");

		host.advance(1000);
		await host.tick();

		expect(statusOf(host)).toContain("CHAIR_ATTENTION");
	});

	test("the timer exists only while active and stops on off and shutdown", async () => {
		const host = await makeHost({ patrolIntervalMs: 0 });
		expect(host.intervalCount()).toBe(0);
		expect(host.status.has("ariadne")).toBe(false);

		await enter(host);
		expect(host.intervalCount()).toBe(1);
		await host.runCommand("ariadne", "off");
		expect(host.intervalCount()).toBe(0);
		expect(host.status.has("ariadne")).toBe(false);
		expect(host.widgets.has("ariadne")).toBe(false);

		await enter(host);
		expect(host.intervalCount()).toBe(1);
		await host.fire("session_shutdown", { agent: MAIN });
		expect(host.intervalCount()).toBe(0);
		expect(host.status.has("ariadne")).toBe(false);
		expect(host.widgets.has("ariadne")).toBe(false);
	});

	test("restoring an active campaign starts exactly one refresh timer", async () => {
		const host = await makeHost({ patrolIntervalMs: 0 });
		await enter(host);
		await contract(host);
		const entries = host.branchEntries.map(entry => ({ ...entry }));

		const restarted = await makeHost({ patrolIntervalMs: 0 });
		restarted.seedBranch(entries);
		restarted.setSessionId("session-2");
		await restarted.fire("session_start", { agent: MAIN });

		expect(restarted.intervalCount()).toBe(1);
		await restarted.tick();
		expect(statusOf(restarted)).toContain("ARIADNE");
	});

	test("a tick redraws without a ledger append, agent message, or user message", async () => {
		const host = await makeHost({ patrolIntervalMs: 0 });
		await enter(host);
		await contract(host);
		await openBranch(host, "b1");
		host.setAgents([runningWorker("worker-1", "b1", host)]);
		await startWorker(host, "worker-1", "b1");

		const entries = host.branchEntries.length;
		const userMessages = host.sentUserMessages.length;
		const messages = host.sentMessages.length;
		const deliveries = host.deliveries.length;
		await host.tick();

		expect(host.branchEntries.length).toBe(entries);
		expect(host.sentUserMessages.length).toBe(userMessages);
		expect(host.sentMessages.length).toBe(messages);
		expect(host.deliveries.length).toBe(deliveries);
	});

	test("idle workers count as quiet, missing workers as orphaned, and no active label returns", async () => {
		const host = await makeHost({ patrolIntervalMs: 0 });
		await enter(host);
		await contract(host);
		await openBranch(host, "b1");
		await openBranch(host, "b2");
		host.setAgents([
			{
				id: "idle-1",
				name: "b1",
				kind: "sub",
				status: "idle",
				parentId: "Main",
			},
		]);
		await startWorker(host, "idle-1", "b1");
		await startWorker(host, "gone-1", "b2");
		await host.tick();

		const status = statusOf(host);
		expect(status).toContain("owned 0 · running 0 · 1 orphaned · 1 quiet");
		expect(status).not.toMatch(/\bactive\b/);
	});
});
