import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AgentIdentity, ToolResult } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-e2e-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read", "bash"], cwd });
	await createAriadne(host);
	return host;
}

async function ok(host: FakeHost, name: string, params: Record<string, unknown> = {}): Promise<ToolResult> {
	const result = await host.runTool(name, params, MAIN);
	if (result.isError === true) throw new Error(`${name} failed: ${result.content}`);
	return result;
}

interface IntentView {
	id: string;
	key?: string;
	status: string;
}

interface AddIntentsView {
	intents: IntentView[];
}

interface BoardView {
	intents: Record<string, IntentView>;
	observations: { id: string; text: string; status: string }[];
	branches: { id: string; status: string; crosscheck?: { agreement: string } }[];
	coverage: { counts: Record<string, number> };
}

interface SealView {
	passed: boolean;
	verdict: string;
	blockers: { code: string }[];
	warnings: { code: string }[];
	reportText: string;
}

describe("end-to-end fan-out and convergence", () => {
	test("recon observations become Intents, parallel branches converge, and seal reports proven", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await ok(host, "contract", {
			goal: "Prove both services",
			covers: [
				{ id: "a", description: "Service a is reachable", required: true },
				{ id: "b", description: "Service b is reachable", required: true },
			],
			constraints: ["read-only"],
			budget: { maxAttemptsPerKey: 1 },
		});

		const read = await host.fire("tool_call", { agent: MAIN, toolName: "read", input: { path: "x" } });
		expect(read?.block).not.toBe(true);
		const bash = await host.fire("tool_call", { agent: MAIN, toolName: "bash", input: {} });
		expect(bash?.block).toBe(true);
		expect(bash?.reason).toContain("DIRECTOR_TOOL_BLOCKED");

		await ok(host, "open_branch_for_intent", {
			id: "recon",
			role: "recon",
			scope: "Recon the surface",
			angle: "recon",
		});
		await ok(host, "report", {
			id: "recon",
			outcome: "exhausted",
			summary: "surface mapped",
			candidateIntents: ["probe service a", "probe service b"],
		});
		const observed = (await ok(host, "board", { detail: "full" })).details as BoardView;
		expect(observed.observations.map(item => item.text)).toEqual(["probe service a", "probe service b"]);

		const firstObservation = observed.observations[0];
		const secondObservation = observed.observations[1];
		if (firstObservation === undefined || secondObservation === undefined) {
			throw new Error("missing observations");
		}
		const promotedResult = await ok(host, "add_intents", {
			intents: [
				{
					scope: "Probe service a",
					key: "a",
					provenance: "fact",
					angle: "probe-a",
					observationId: firstObservation.id,
				},
			],
		});
		const promoted = promotedResult.details as AddIntentsView;

		expect(promoted.intents).toHaveLength(1);
		const intentA = promoted.intents[0];
		if (intentA === undefined) throw new Error("missing Intent a");
		const secondResult = await ok(host, "add_intents", {
			intents: [
				{ scope: "Probe service a from TLS", key: "a", provenance: "fact", angle: "probe-a-tls" },
				{
					scope: "Probe service b",
					key: "b",
					provenance: "fact",
					angle: "probe-b",
					observationId: secondObservation.id,
				},
			],
		});
		const second = secondResult.details as AddIntentsView;
		const intentA2 = second.intents[0];
		const intentB = second.intents[1];
		if (intentA2 === undefined || intentB === undefined) throw new Error("missing Intent");

		await ok(host, "open_branch_for_intent", { id: "a1", role: "explore", intentId: intentA.id });
		await ok(host, "open_branch_for_intent", { id: "a2", role: "explore", intentId: intentA2.id });
		await ok(host, "open_branch_for_intent", { id: "b1", role: "explore", intentId: intentB.id });

		await host.fs.write("a.txt", "proof a");
		await ok(host, "report", { id: "a1", outcome: "covered", summary: "a proven", evidence: ["path:a.txt"] });
		await ok(host, "verify", { id: "a1" });
		await ok(host, "report", {
			id: "a2",
			outcome: "progress",
			summary: "independent check agrees",
			evidence: ["cmd:check-a"],
		});
		await host.fs.write("b.txt", "proof b");
		await ok(host, "report", { id: "b1", outcome: "covered", summary: "b proven", evidence: ["path:b.txt"] });
		await ok(host, "verify", { id: "b1" });

		const boardResult = await ok(host, "board", { detail: "full" });
		const board = boardResult.details as BoardView;
		expect(boardResult.content).toContain("crosscheck=");
		expect(board.intents[intentA.id]?.status).toBe("resolved");
		expect(Object.values(board.intents).every(item => item.status === "resolved" || item.status === "retired")).toBe(true);
		expect(board.branches.find(item => item.id === "a2")?.crosscheck?.agreement).toBeTruthy();
		expect(board.observations.every(item => item.status !== "open")).toBe(true);
		expect(board.coverage.counts["covered"]).toBe(2);

		const retro = await ok(host, "retro", {});
		expect(retro.content).toContain("## a (required)");
		expect(retro.content).toContain("## b (required)");
		expect(retro.content).toContain('<ariadne-untrusted label="branch-summary">');
		expect(retro.content).toContain('"summary":"a proven"');
		expect(retro.content).toContain("## Crosschecks");

		const seal = (await ok(host, "seal", {})).details as SealView;
		expect(seal.verdict).toBe("proven");
		expect(seal.passed).toBe(true);
		expect(seal.blockers).toEqual([]);
		expect(seal.warnings.map(item => item.code)).toContain("BUDGET_OVERRUN");
		for (const section of ["## Intents", "## Observed items", "## Crosschecks", "## Claims"]) {
			expect(seal.reportText).toContain(section);
		}
	});

	test("a waiting required key blocks seal until it is retired and the key is covered", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await ok(host, "contract", {
			goal: "Cover two services",
			covers: [
				{ id: "a", description: "Service a is reachable", required: true },
				{ id: "b", description: "Service b is reachable", required: true },
			],
			constraints: [],
		});

		await host.fs.write("a.txt", "proof a");
		await ok(host, "open_branch_for_intent", { id: "a1", role: "explore", scope: "Probe service a", angle: "probe-a", covers: "a" });
		await ok(host, "report", { id: "a1", outcome: "covered", summary: "a proven", evidence: ["path:a.txt"] });
		await ok(host, "verify", { id: "a1" });

		const waiting = await ok(host, "add_intents", {
			intents: [
				{
					scope: "Wait for service b",
					key: "b",
					provenance: "fact",
					status: "waiting",
					reason: "service b is offline",
					revisit: "when service b responds",
				},
			],
		});
		const waitingIntent = (waiting.details as AddIntentsView).intents[0];
		if (waitingIntent === undefined) throw new Error("missing waiting Intent");
		expect(waitingIntent.status).toBe("waiting");

		const blocked = (await ok(host, "seal", {})).details as SealView;
		expect(blocked.passed).toBe(false);
		expect(blocked.verdict).toBe("incomplete");
		expect(blocked.blockers.map(item => item.code)).toContain("WAITING_INTENT");

		await ok(host, "add_intents", {
			retireIntents: [{ id: waitingIntent.id, reason: "service b is reachable again" }],
		});
		const recovered = (await ok(host, "seal", {})).details as SealView;
		expect(recovered.passed).toBe(false);
		expect(recovered.blockers.map(item => item.code)).toContain("UNCOVERED_KEY");

		await host.fs.write("b.txt", "proof b");
		await ok(host, "open_branch_for_intent", {
			id: "b1",
			role: "explore",
			scope: "Probe service b after the wait",
			angle: "probe-b-retry",
			covers: "b",
		});
		await ok(host, "report", { id: "b1", outcome: "covered", summary: "b proven", evidence: ["path:b.txt"] });
		await ok(host, "verify", { id: "b1" });

		const sealed = (await ok(host, "seal", {})).details as SealView;
		expect(sealed.verdict).toBe("proven");
		expect(sealed.passed).toBe(true);
		expect(sealed.blockers).toEqual([]);
	});
});
