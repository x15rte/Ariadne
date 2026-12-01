import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AgentIdentity } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeHost(): FakeHost {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-host-seam-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd });
	createAriadne(host);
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
		const host = makeHost();

		expect(host.isIdle()).toBe(true);
		host.setDirectorBusy(true);
		expect(host.isIdle()).toBe(false);

		await host.sendUserMessage("patrol digest", { attribution: "agent" });
		await host.sendUserMessage("chair directive");

		expect(host.sentUserMessages).toEqual(["patrol digest", "chair directive"]);
		expect(host.sentUserMessageAttributions).toEqual(["agent", "user"]);
	});

	test("file metadata reports directory-ness and modification time", async () => {
		const host = makeHost();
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
		const host = makeHost();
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
		const host = makeHost();
		const clear = host.setInterval(() => undefined, 50);
		expect(host.intervalCount()).toBe(1);

		clear();
		expect(host.intervalCount()).toBe(0);
	});

	test("status and widget show a live branch's last activity without a model call", async () => {
		const host = makeHost();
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
		expect(widget).toContain("b1");
		expect(widget).toContain("last=12s");
		expect(widget).toContain("activity=reading src/app.ts");

		const status = host.status.get("ariadne") ?? "";
		expect(status).toContain("0/1 covered");
		expect(status).toContain("last=12s");
		expect(status).toContain("activity=reading src/app.ts");
	});
});
