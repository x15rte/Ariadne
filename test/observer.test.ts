import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AriadneConfig } from "../src/ariadne/config";
import type { AgentIdentity, SessionEntryLike } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(config: Partial<AriadneConfig> = {}): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-observer-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd, config });
	await createAriadne(host);
	return host;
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

interface BoardDetails {
	autonomy: string;
}

async function autonomyOf(host: FakeHost): Promise<string> {
	const result = await host.runTool("board", {});
	if (result.isError === true) throw new Error(result.content);
	const details = result.details as BoardDetails;
	return details.autonomy;
}

function legacyEvent(seq: number, type: string, payload: Record<string, unknown>): SessionEntryLike {
	return {
		type: "custom",
		customType: "dev.ariadne.event",
		data: {
			v: 2,
			campaignId: "legacy-campaign",
			seq,
			at: 1_700_000_000_000 + seq,
			sessionId: "legacy-session",
			directorAgentId: "Main",
			type,
			...payload,
		},
	};
}

function modeEvent(seq: number, autonomy: string): SessionEntryLike {
	return legacyEvent(seq, "mode", { mode: true, autonomy });
}

function contractEvent(seq: number): SessionEntryLike {
	return legacyEvent(seq, "contract", {
		contract: {
			goal: "Legacy goal",
			covers: [{ id: "a", description: "A", required: true }],
			constraints: [],
			rev: 1,
			at: 1_700_000_000_000,
		},
		retired: [],
	});
}

describe("observer autonomy", () => {
	test("refuses observer when no Contract exists", async () => {
		const host = await makeHost({ autonomy: "observer" });
		const beforeTools = host.getActiveTools();
		const beforeEntries = host.entries.length;

		await host.runCommand("ariadne", "autonomy observer");

		expect(host.notifications.some(item => item.text.includes("OBSERVER_NEEDS_CONTRACT"))).toBe(true);
		expect(host.getActiveTools()).toEqual(beforeTools);
		expect(host.entries.length).toBe(beforeEntries);
	});

	test("coerces a configured observer default to autopilot for a new Campaign", async () => {
		const host = await makeHost({ autonomy: "observer" });

		await enter(host);

		expect(await autonomyOf(host)).toBe("autopilot");
		expect(host.notifications.some(item => item.text.toLowerCase().includes("observer needs a contract"))).toBe(true);
	});

	test("switches a Campaign with a Contract and keeps bookkeeping allowed", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);

		await host.runCommand("ariadne", "autonomy observer");

		expect(await autonomyOf(host)).toBe("observer");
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
		]) {
			const decision = await host.fire("tool_call", { agent: MAIN, toolName, input: {} });
			expect(decision?.block).toBe(true);
		}
		for (const toolName of ["report", "verify", "hint", "board", "retro", "recall", "seal"]) {
			const decision = await host.fire("tool_call", { agent: MAIN, toolName, input: {} });
			expect(decision?.block).toBeUndefined();
		}
	});

	test("a persisted observer Campaign replays as observer", async () => {
		const host = await makeHost();
		host.seedBranch([modeEvent(1, "observer"), contractEvent(2)]);

		await host.fire("session_start", { agent: MAIN });

		expect(await autonomyOf(host)).toBe("observer");
	});

	test("the help explains the switch and lists the allowed and refused sets", async () => {
		const host = await makeHost();

		await host.runCommand("ariadne", "help");

		const content = host.sentMessages.at(-1)?.content ?? "";
		expect(content).toContain("mid-Campaign switch");
		expect(content).toContain("report, verify, hint, board, retro, recall, seal");
		expect(content).toContain(
			"contract, add_intents, open_branch_for_intent, open_branch, open_wave, attach, adopt, cancel, correct, resume, record_decision, record",
		);
		expect(content).toContain(
			"chair and autopilot differ only in whether a Contract change waits for confirmation",
		);
		expect(content).toContain("CHAIR_ATTENTION — advisory");
		expect(content).toContain("does not stop Workers or gate the Seal");
		expect(content).toContain("Persist settings on /settings → Extensions");
		expect(content).toContain("ARIADNE_CONFIG is a one-process override");
		expect(content).not.toContain("posture");
	});
});
