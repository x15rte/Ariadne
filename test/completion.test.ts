import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import { artifactRootPath } from "../src/ariadne/artifacts";
import type { AriadneConfig } from "../src/ariadne/config";
import type { CommandCompletion } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(config: Partial<AriadneConfig> = {}): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-completion-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: ["read"], cwd, config });
	await createAriadne(host);
	return host;
}

function complete(host: FakeHost, args: string): readonly CommandCompletion[] | null {
	const command = host.commands.get("ariadne");
	if (command?.getArgumentCompletions === undefined) throw new Error("ariadne has no argument completions");
	return command.getArgumentCompletions(args);
}

function values(result: readonly CommandCompletion[] | null): string[] {
	return result?.map(item => item.value) ?? [];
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

describe("/ariadne argument completion", () => {
	test("completes the subcommands while Ariadne is off", async () => {
		const host = await makeHost();

		expect(values(complete(host, ""))).toEqual([
			"help",
			"config",
			"board",
			"retro",
			"export",
			"hint",
			"tell",
			"stop",
			"done",
			"new",
			"autonomy",
			"off",
		]);
		expect(complete(host, "override ")).toBeNull();
		expect(values(complete(host, "bo"))).toEqual(["board"]);
	});

	test("completes the second-token values", async () => {
		const host = await makeHost();

		expect(values(complete(host, "board "))).toEqual(["overlay"]);
		expect(values(complete(host, "board o"))).toEqual(["overlay"]);
		expect(values(complete(host, "config "))).toEqual(["reset"]);
		expect(values(complete(host, "config r"))).toEqual(["reset"]);
		expect(complete(host, "config reset ")).toBeNull();
		expect(values(complete(host, "export "))).toEqual(["board", "retro", "seal"]);
		expect(values(complete(host, "autonomy "))).toEqual(["chair", "autopilot", "observer"]);
	});

	test("completes template names", async () => {
		const host = await makeHost();
		await host.fs.write(artifactRootPath(".omp/ariadne", "templates", "alpha.json"), "{}");
		await host.fs.write(artifactRootPath(".omp/ariadne", "templates", "beta.json"), "{}");

		expect(values(complete(host, "new --template "))).toEqual(["alpha", "beta"]);
		expect(values(complete(host, "new --template b"))).toEqual(["beta"]);
	});

	test("completes live Branch ids for tell", async () => {
		const host = await makeHost();
		await enter(host);
		await setContract(host);
		await host.runTool("open_branch_for_intent", {
			id: "x1",
			role: "explore",
			scope: "Probe x1",
			covers: "a",
			angle: "angle-x1",
		});

		expect(values(complete(host, "tell "))).toEqual(["x1"]);
	});

	test("returns null in free-text and unknown positions", async () => {
		const host = await makeHost();

		expect(complete(host, "hint ")).toBeNull();
		expect(complete(host, "hint some words")).toBeNull();
		expect(complete(host, "tell b1 ")).toBeNull();
		expect(complete(host, "board overlay ")).toBeNull();
		expect(complete(host, "zz")).toBeNull();
	});
});
