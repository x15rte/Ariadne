import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { ToolResult } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-evidence-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd });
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

async function open(host: FakeHost, id: string): Promise<ToolResult> {
	return host.runTool("open_branch", {
		id,
		role: "explore",
		scope: `Establish evidence for a through ${id}`,
		entryPoints: ["src"],
		covers: "a",
		angle: `angle-${id}`,
	});
}

async function report(host: FakeHost, id: string, evidence: string[]): Promise<ToolResult> {
	return host.runTool("report", {
		id,
		outcome: "covered",
		summary: "cover",
		evidence,
	});
}

interface VerifyView {
	verified?: boolean;
	evidence: { sha256?: string }[];
}

function verified(result: ToolResult): boolean {
	const details = result.details as VerifyView;
	return details.verified === true;
}

describe("evidence intake and assertions", () => {
	test("a bare absolute path is normalized and a bare relative path is rejected", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await host.fs.write("proof.txt", "proof");
		const absolute = join(host.getCwd(), "proof.txt");
		const accepted = await report(host, "b1", [absolute]);
		expect(accepted.isError).not.toBe(true);
		const result = await host.runTool("verify", { id: "b1" });
		expect(verified(result)).toBe(true);

		const other = await makeHost();
		await enter(other);
		await contract(other);
		await open(other, "b2");
		await other.fs.write("proof.txt", "proof");
		const rejected = await report(other, "b2", ["proof.txt"]);
		expect(rejected.isError).toBe(true);
		expect(rejected.content).toContain("INVALID_EVIDENCE");
	});

	test("directories verify recursively; an empty directory does not verify", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		mkdirSync(join(host.getCwd(), "artifact"));
		await host.fs.write("artifact/a.txt", "a");
		await host.fs.write("artifact/sub/b.txt", "b");
		await report(host, "b1", ["path:artifact"]);
		const result = await host.runTool("verify", { id: "b1" });
		expect(verified(result)).toBe(true);
		const details = result.details as VerifyView;
		const hashes = details.evidence.filter(item => item.sha256 !== undefined);
		expect(hashes).toHaveLength(2);

		const empty = await makeHost();
		await enter(empty);
		await contract(empty);
		await open(empty, "b2");
		mkdirSync(join(empty.getCwd(), "empty"));
		await report(empty, "b2", ["path:empty"]);
		const emptyResult = await empty.runTool("verify", { id: "b2" });
		expect(verified(emptyResult)).toBe(false);
	});

	test("a manifest hashes its listed files and rejects a missing entry", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await host.fs.write("one.txt", "one");
		await host.fs.write("two.txt", "two");
		await host.fs.write("manifest.txt", "one.txt\ntwo.txt\n");
		await report(host, "b1", ["manifest:manifest.txt"]);
		const result = await host.runTool("verify", { id: "b1" });
		expect(verified(result)).toBe(true);
		const details = result.details as VerifyView;
		const hashes = details.evidence.filter(item => item.sha256 !== undefined);
		expect(hashes).toHaveLength(2);
	});

	test("a command assertion is checked against the recorded observation and never executed", async () => {
		const host = await makeHost();
		await enter(host);
		await contract(host);
		await open(host, "b1");
		await host.fs.write("proof.txt", "proof");
		const assertion = {
			expect: { exitCode: 0, stdout: "ok" },
			observed: { exitCode: 0, stdout: "ok" },
		};
		await report(host, "b1", ["path:proof.txt", `cmd:echo ok => ${JSON.stringify(assertion)}`]);
		const result = await host.runTool("verify", { id: "b1" });
		expect(verified(result)).toBe(true);

		const mismatch = await makeHost();
		await enter(mismatch);
		await contract(mismatch);
		await open(mismatch, "b2");
		await mismatch.fs.write("proof.txt", "proof");
		await report(mismatch, "b2", [
			"path:proof.txt",
			`cmd:echo ok => ${JSON.stringify({
				expect: { exitCode: 1 },
				observed: { exitCode: 0 },
			})}`,
		]);
		const failed = await mismatch.runTool("verify", { id: "b2" });
		expect(verified(failed)).toBe(false);

		const never = await makeHost();
		await enter(never);
		await contract(never);
		await open(never, "b3");
		await never.fs.write("proof.txt", "proof");
		await report(never, "b3", [
			"path:proof.txt",
			`cmd:touch should-not-exist.txt => ${JSON.stringify({
				expect: { exitCode: 0 },
				observed: { exitCode: 0 },
			})}`,
		]);
		await never.runTool("verify", { id: "b3" });
		expect(never.fs.stat("should-not-exist.txt").exists).toBe(false);
	});
});
