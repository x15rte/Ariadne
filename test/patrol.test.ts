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

async function bindWorker(host: FakeHost, branchId: string, agentId = "worker-1"): Promise<void> {
	host.setAgents([
		{ id: agentId, name: branchId, kind: "sub", status: "running", running: true, parentId: "Main" },
	]);
	await host.fire("tool_result", {
		agent: MAIN,
		toolName: "task",
		input: { name: branchId },
		details: { results: [{ id: agentId, status: "running" }] },
		isError: false,
	});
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
		for (const row of [
			"coverage=",
			"frontier=",
			"Intent open=",
			"owned=",
			"running=",
			"stalled=",
			"recent=",
			"budget=",
			"recovery=",
			"attention=",
		]) {
			expect(digest).toContain(row);
		}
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

	test("healthy running live work sends no digest, notification, ledger append, or kill", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		await bindWorker(host, "b1");
		const messagesBefore = host.sentUserMessages.length;
		const notificationsBefore = host.notifications.length;
		const entriesBefore = host.entries.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(messagesBefore);
		expect(host.notifications.length).toBe(notificationsBefore);
		expect(host.entries.length).toBe(entriesBefore);
		expect(host.kills).toEqual([]);
	});

	test("an open Intent without a live Branch wakes on every idle interval", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await host.runTool("add_intents", {
			intents: [{ scope: "Enumerate web services", key: "a", angle: "map" }],
		});
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		const first = host.sentUserMessages.at(-1) ?? "";
		expect(first).toContain("coverage=");
		expect(first).toContain("Intent open=1");
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 2);
		expect(host.sentUserMessages.at(-1) ?? "").toContain("coverage=");
		expect(host.sentUserMessageAttributions.every(item => item === "agent")).toBe(true);
		expect(host.kills).toEqual([]);
	});

	test("a validated waiting Intent alone sends nothing", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		const waiting = await host.runTool("add_intents", {
			intents: [
				{
					scope: "Wait for access",
					key: "a",
					angle: "wait",
					status: "waiting",
					reason: "credentials are not ready",
					revisit: "credentials arrive",
				},
			],
		});
		expect(waiting.isError).not.toBe(true);
		const messagesBefore = host.sentUserMessages.length;
		const notificationsBefore = host.notifications.length;
		const entriesBefore = host.entries.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(messagesBefore);
		expect(host.notifications.length).toBe(notificationsBefore);
		expect(host.entries.length).toBe(entriesBefore);
	});

	test("an open Observed item wakes the idle Director", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await host.runTool("open_branch", {
			id: "b1",
			role: "recon",
			scope: "Map services",
			entryPoints: ["src"],
			covers: "a",
			angle: "map",
		});
		const report = await host.runTool("report", {
			id: "b1",
			outcome: "progress",
			summary: "mapped the service surface",
			candidateIntents: ["check the admin port"],
		});
		expect(report.isError).not.toBe(true);
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		const digest = host.sentUserMessages.at(-1) ?? "";
		expect(digest).toContain("coverage=");
		expect(digest).toContain("observed=1");
		expect(host.sentUserMessageAttributions.at(-1)).toBe("agent");
	});

	test("an open Suggestion wakes the idle Director", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		const suggested = await host.runTool(
			"suggest",
			{ id: "b1", scope: "Inspect admin", angle: "port 8443", evidence: ["path:scan.txt"] },
			SUB,
		);
		expect(suggested.isError).not.toBe(true);
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		const digest = host.sentUserMessages.at(-1) ?? "";
		expect(digest).toContain("coverage=");
		expect(digest).toContain("suggestions=1");
		expect(host.sentUserMessageAttributions.at(-1)).toBe("agent");
	});

	test("an orphaned live Branch wakes the idle Director", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		await bindWorker(host, "b1");
		host.setAgents([]);
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		expect(host.sentUserMessages.at(-1) ?? "").toContain("coverage=");
		expect(host.kills).toEqual([]);
	});

	test("a quiet live Branch wakes the idle Director", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		await bindWorker(host, "b1");
		host.setAgents([
			{ id: "worker-1", name: "b1", kind: "sub", status: "idle", parentId: "Main" },
		]);
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		expect(host.sentUserMessages.at(-1) ?? "").toContain("coverage=");
		expect(host.kills).toEqual([]);
	});

	test("a stalled running Branch wakes when staleAfterMs is configured", async () => {
		const host = await makeHost({ staleAfterMs: 100 });
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		await bindWorker(host, "b1");
		host.advance(150);
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		const digest = host.sentUserMessages.at(-1) ?? "";
		expect(digest).toContain("coverage=");
		expect(digest).toContain("stalled=1");
		expect(host.kills).toEqual([]);
	});

	test("a budget overrun wakes the idle Director", async () => {
		const host = await makeHost({ maxWallClockMs: 100 });
		await host.runCommand("ariadne");
		await contract(host);
		await open(host, "b1");
		await bindWorker(host, "b1");
		host.advance(150);
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		const digest = host.sentUserMessages.at(-1) ?? "";
		expect(digest).toContain("coverage=");
		expect(digest).toContain("budget=wall<=100ms");
		expect(host.kills).toEqual([]);
	});

	test("token and cost overruns wake the idle Director and the digest carries every budget field", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await host.runTool("contract", {
			goal: "Prove the campaign",
			covers: [{ id: "a", description: "Property a", required: true }],
			constraints: ["read-only"],
			budget: {
				maxBranches: 4,
				maxAttemptsPerKey: 2,
				maxWallClockMs: 1000,
				maxActiveBranches: 2,
				maxTokens: 50,
				maxCost: 0.25,
			},
		});
		await open(host, "b1");
		await bindWorker(host, "b1");
		await host.fire("tool_result", {
			agent: MAIN,
			toolName: "task",
			input: { name: "b1" },
			details: {
				results: [
					{
						id: "b1-2",
						status: "completed",
						tokens: 60,
						usage: { cost: { total: 0.3 } },
					},
				],
			},
			isError: false,
		});
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		const digest = lastUserMessage(host);
		expect(digest).toContain(
			"budget=branches<=4,delivered/key<=2,wall<=1000ms,active<=2,tokens<=50,cost<=$0.25",
		);
		expect(host.kills).toEqual([]);
	});

	test("an advisory Contract active-branch cap wakes the idle Director", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await host.runTool("contract", {
			goal: "Prove the campaign",
			covers: [
				{ id: "a", description: "Property a", required: true },
				{ id: "b", description: "Property b", required: false },
			],
			constraints: ["read-only"],
			budget: { maxActiveBranches: 1 },
		});
		await open(host, "b1", "a");
		await open(host, "b2", "b");
		const before = host.sentUserMessages.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(before + 1);
		expect(lastUserMessage(host)).toContain("budget=active<=1");
		expect(host.kills).toEqual([]);
	});

	test("backed-off recovery alone sends nothing while another actionable condition sends a digest without recovery messages", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await contract(host, ["a", "b"]);
		await prove(host, "b1", "a");
		await host.tick();
		await host.tick();
		await host.tick();
		expect(
			host.entries.some(entry => JSON.stringify(entry.data).includes("CHAIR_ATTENTION")),
		).toBe(true);
		const messagesAfterAttention = host.sentUserMessages.length;
		const notificationsAfterAttention = host.notifications.length;
		const entriesAfterAttention = host.entries.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(messagesAfterAttention);
		expect(host.notifications.length).toBe(notificationsAfterAttention);
		expect(host.entries.length).toBe(entriesAfterAttention);

		await host.runTool("add_intents", { intents: [{ scope: "Probe DNS", angle: "dns" }] });
		const messagesAfterIntent = host.sentUserMessages.length;
		const notificationsAfterIntent = host.notifications.length;
		const entriesAfterIntent = host.entries.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(messagesAfterIntent + 1);
		expect(host.sentUserMessages.at(-1) ?? "").toContain("coverage=");
		expect(
			host.sentUserMessages
				.slice(messagesAfterIntent)
				.some(item => item.includes("Recovery for coverage key b")),
		).toBe(false);
		expect(host.notifications.length).toBe(notificationsAfterIntent);
		expect(host.entries.length).toBe(entriesAfterIntent);
	});

	test("an expired soft effort window alerts once without killing and is no longer actionable by itself", async () => {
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
		await bindWorker(host, "b1");
		host.advance(60);
		await host.tick();
		expect(host.sentUserMessages.some(item => item.includes("EFFORT_WINDOW"))).toBe(true);
		expect(host.sentUserMessages.some(item => item.includes("coverage="))).toBe(true);
		expect(host.kills).toEqual([]);
		const messagesAfterAlert = host.sentUserMessages.length;
		const notificationsAfterAlert = host.notifications.length;
		await host.tick();
		expect(host.sentUserMessages.length).toBe(messagesAfterAlert);
		expect(host.notifications.length).toBe(notificationsAfterAlert);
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
		expect(host.sentUserMessages.some(item => item.includes("coverage="))).toBe(true);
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
