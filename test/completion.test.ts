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
	test("completes the subcommands while Ariadne is off with full prefix values and descriptions", async () => {
		const host = await makeHost();
		const top = complete(host, "");
		expect(top?.map(item => item.label)).toEqual([
			"on",
			"off",
			"help",
			"config",
			"board",
			"retro",
			"export",
			"hint",
			"steer",
			"cancel",
			"seal",
			"new",
			"autonomy",
		]);
		expect(values(top)).toEqual([
			"on",
			"off",
			"help",
			"config",
			"board",
			"retro",
			"export ",
			"hint ",
			"steer ",
			"cancel",
			"seal",
			"new",
			"autonomy ",
		]);
		expect(top?.every(item => (item.description?.length ?? 0) > 0)).toBe(true);
		expect(top?.find(item => item.label === "board")?.description).toContain("Ariadne mode on");
		expect(complete(host, "override ")).toBeNull();
		expect(values(complete(host, "bo"))).toEqual(["board"]);
	});

	test("completes the second-token values with the complete argument prefix", async () => {
		const host = await makeHost();

		expect(values(complete(host, "board "))).toEqual(["board --overlay"]);
		expect(values(complete(host, "board --"))).toEqual(["board --overlay"]);
		expect(complete(host, "board o")).toBeNull();
		expect(values(complete(host, "config "))).toEqual(["config reset"]);
		expect(values(complete(host, "config r"))).toEqual(["config reset"]);
		expect(complete(host, "config reset ")).toBeNull();
		expect(values(complete(host, "export "))).toEqual([
			"export board",
			"export retro",
			"export seal",
		]);
		expect(values(complete(host, "autonomy "))).toEqual([
			"autonomy chair",
			"autonomy autopilot",
			"autonomy observer",
		]);
		expect(values(complete(host, "new "))).toEqual(["new --template "]);
	});

	test("completes template names with the prefix and a trailing space", async () => {
		const host = await makeHost();
		await host.fs.write(artifactRootPath(".omp/ariadne", "templates", "alpha.json"), "{}");
		await host.fs.write(artifactRootPath(".omp/ariadne", "templates", "beta.json"), "{}");

		expect(values(complete(host, "new --template "))).toEqual([
			"new --template alpha ",
			"new --template beta ",
		]);
		expect(values(complete(host, "new --template b"))).toEqual(["new --template beta "]);
	});

	test("completes live Branch ids for steer with coverage and status descriptions", async () => {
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
		await host.runTool("open_branch_for_intent", {
			id: "x2",
			role: "explore",
			scope: "Probe x2",
			covers: "a",
			angle: "angle-x2",
		});
		await host.runTool("report", { id: "x2", outcome: "blocked", summary: "blocked" });

		const entries = complete(host, "steer ") ?? [];
		expect(entries.map(item => item.value)).toEqual(["steer x1 "]);
		expect(entries[0]?.description).toContain("Coverage key a");
		expect(entries[0]?.description).toContain("status open");

		const typed = "steer x";
		const completed = complete(host, typed)?.[0];
		expect(completed?.value).toBe("steer x1 ");
		const replaced = completed?.value ?? "";
		expect(`/ariadne ${replaced}`).toBe("/ariadne steer x1 ");

		expect(complete(host, "steer x1 ")).toBeNull();
		expect(complete(host, "steer x1 Check the parser.")).toBeNull();
	});

	test("completion values replace the typed prefix to form valid invocations", async () => {
		const host = await makeHost();
		const configReset = complete(host, "config r")?.[0];
		expect(configReset?.value).toBe("config reset");
		const boardOverlay = complete(host, "board --")?.[0];
		expect(boardOverlay?.value).toBe("board --overlay");
		const nestedHelp = complete(host, "help config r")?.[0];
		expect(nestedHelp?.value).toBe("help config reset");
		expect(`/ariadne ${nestedHelp?.value ?? ""}`).toBe("/ariadne help config reset");

		await host.runCommand("ariadne", nestedHelp?.value ?? "");
		expect(host.sentMessages.at(-1)?.customType).toBe("ariadne.help");
		expect(host.sentMessages.at(-1)?.content).toContain("Usage: /ariadne config reset");

		await host.runCommand("ariadne", configReset?.value ?? "");
		expect(host.notifications.at(-1)?.text).toContain("session-only");
	});

	test("help completion lists every command path with full replacement values", async () => {
		const host = await makeHost();
		const all = complete(host, "help ") ?? [];
		expect(all.map(item => item.label)).toEqual([
			"on",
			"off",
			"help",
			"config",
			"config reset",
			"board",
			"retro",
			"export",
			"hint",
			"steer",
			"cancel",
			"seal",
			"new",
			"autonomy",
		]);
		expect(all.map(item => item.value)).toEqual([
			"help on",
			"help off",
			"help help",
			"help config",
			"help config reset",
			"help board",
			"help retro",
			"help export",
			"help hint",
			"help steer",
			"help cancel",
			"help seal",
			"help new",
			"help autonomy",
		]);
		expect(values(complete(host, "help c"))).toEqual([
			"help config",
			"help config reset",
			"help cancel",
		]);
		expect(values(complete(host, "help config "))).toEqual(["help config reset"]);
	});

	test("completion values reconstruct strict invocations for every completion surface", async () => {
		const host = await makeHost();
		await host.fs.write(artifactRootPath(".omp/ariadne", "templates", "alpha.json"), "{}");
		await enter(host);
		await setContract(host);
		await host.runTool("open_branch_for_intent", {
			id: "x1",
			role: "explore",
			scope: "Probe x1",
			covers: "a",
			angle: "angle-x1",
		});

		const cases: readonly { typed: string; expected: string; invocation: string }[] = [
			{ typed: "config r", expected: "config reset", invocation: "/ariadne config reset" },
			{ typed: "board --", expected: "board --overlay", invocation: "/ariadne board --overlay" },
			{ typed: "new --template ", expected: "new --template alpha ", invocation: "/ariadne new --template alpha " },
			{ typed: "steer x", expected: "steer x1 ", invocation: "/ariadne steer x1 " },
			{ typed: "export ", expected: "export board", invocation: "/ariadne export board" },
			{ typed: "autonomy ", expected: "autonomy chair", invocation: "/ariadne autonomy chair" },
			{ typed: "help config r", expected: "help config reset", invocation: "/ariadne help config reset" },
		];
		for (const value of cases) {
			const completed = complete(host, value.typed)?.[0];
			expect(completed?.value).toBe(value.expected);
			expect(`/ariadne ${completed?.value ?? ""}`).toBe(value.invocation);
		}
	});

	test("returns null in free-text and unknown positions", async () => {
		const host = await makeHost();

		expect(complete(host, "hint ")).toBeNull();
		expect(complete(host, "hint some words")).toBeNull();
		expect(complete(host, "steer b1 ")).toBeNull();
		expect(complete(host, "steer b1 Check the parser.")).toBeNull();
		expect(complete(host, "cancel ")).toBeNull();
		expect(complete(host, "cancel extra")).toBeNull();
		expect(complete(host, "board overlay ")).toBeNull();
		expect(complete(host, "board --overlay ")).toBeNull();
		expect(complete(host, "export board ")).toBeNull();
		expect(complete(host, "on ")).toBeNull();
		expect(complete(host, "on some words")).toBeNull();
		expect(complete(host, "done note")).toBeNull();
		expect(complete(host, "seal ")).toBeNull();
		expect(complete(host, "seal note")).toBeNull();
		expect(complete(host, "new --template alpha ")).toBeNull();
		expect(complete(host, "new extra")).toBeNull();
		expect(complete(host, "autonomy chair directive")).toBeNull();
		expect(complete(host, "zz")).toBeNull();
	});

	test("export completion lists sources with descriptions and state notes in every state", async () => {
		const off = await makeHost();
		const offItems = complete(off, "export ") ?? [];
		expect(offItems.map(item => item.value)).toEqual(["export board", "export retro", "export seal"]);
		for (const item of offItems) expect(item.description?.length ?? 0).toBeGreaterThan(0);
		expect(offItems.find(item => item.label === "board")?.description).toContain("Ariadne mode on");
		expect(offItems.find(item => item.label === "retro")?.description).toContain("active Campaign");
		expect(offItems.find(item => item.label === "seal")?.description).toContain("Seal receipt");

		const on = await makeHost();
		await enter(on);
		await setContract(on);
		const onItems = complete(on, "export ") ?? [];
		expect(onItems.map(item => item.value)).toEqual(["export board", "export retro", "export seal"]);
		expect(onItems.find(item => item.label === "board")?.description).not.toContain("Requires");
		expect(onItems.find(item => item.label === "seal")?.description).toContain("Seal receipt");
	});

	test("guidance and worker control completions remain visible with state notes", async () => {
		const host = await makeHost();
		const offSteer = complete(host, "")?.find(item => item.label === "steer");
		expect(offSteer?.value).toBe("steer ");
		expect(offSteer?.description).toContain("Ariadne mode on");
		const offCancel = complete(host, "")?.find(item => item.label === "cancel");
		expect(offCancel?.value).toBe("cancel");
		expect(offCancel?.description).toContain("Ariadne mode on");

		await enter(host);
		await setContract(host);
		const onSteer = complete(host, "")?.find(item => item.label === "steer");
		expect(onSteer?.description).not.toContain("Requires Ariadne mode on");
		const onCancel = complete(host, "")?.find(item => item.label === "cancel");
		expect(onCancel?.description).not.toContain("Requires Ariadne mode on");

		await host.runCommand("ariadne", "autonomy observer");
		const observerSteer = complete(host, "")?.find(item => item.label === "steer");
		expect(observerSteer?.description).toContain("Observer");
		expect(observerSteer?.description).toContain("Steer");
		const observerCancel = complete(host, "")?.find(item => item.label === "cancel");
		expect(observerCancel?.description).toContain("Observer");
		expect(observerCancel?.description).toContain("cancel");
	});

	test("campaign lifecycle completions offer template flags and names, seam-free seal notes, and autonomy presets with state notes", async () => {
		const host = await makeHost({ artifactRoot: ".custom-ariadne" });
		await host.fs.write(".custom-ariadne/templates/gamma.json", "{}");

		const templateFlag = complete(host, "new --")?.[0];
		expect(templateFlag?.label).toBe("--template");
		expect(templateFlag?.value).toBe("new --template ");
		expect(templateFlag?.description?.length ?? 0).toBeGreaterThan(0);

		const templates = complete(host, "new --template ") ?? [];
		expect(templates.map(item => item.value)).toEqual(["new --template gamma "]);
		expect(templates[0]?.label).toBe("gamma");
		expect(templates[0]?.description).toContain("gamma");
		expect(complete(host, "new --template g")?.[0]?.value).toBe("new --template gamma ");
		expect(complete(host, "new --template gamma ")).toBeNull();

		expect(complete(host, "seal ")).toBeNull();
		expect(complete(host, "seal note")).toBeNull();
		const offSeal = complete(host, "")?.find(item => item.label === "seal");
		expect(offSeal?.value).toBe("seal");
		expect(offSeal?.description).toContain("Ariadne mode on");
		await enter(host);
		const onSeal = complete(host, "")?.find(item => item.label === "seal");
		expect(onSeal?.description).not.toContain("Requires Ariadne mode on");

		const offAutonomy = complete(host, "autonomy ") ?? [];
		expect(offAutonomy.map(item => item.value)).toEqual([
			"autonomy chair",
			"autonomy autopilot",
			"autonomy observer",
		]);
		for (const item of offAutonomy) expect(item.description?.length ?? 0).toBeGreaterThan(0);
		const offObserver = offAutonomy.find(item => item.label === "observer");
		expect(offObserver?.description).toContain("Requires an existing Contract");
		expect(offObserver?.description).toContain("OBSERVER_NEEDS_CONTRACT");
		expect(offAutonomy.find(item => item.label === "chair")?.description).toContain("Confirm the Contract");
		expect(complete(host, "autonomy c")?.[0]?.value).toBe("autonomy chair");
		expect(complete(host, "autonomy chair ")).toBeNull();
		expect(complete(host, "autonomy chair directive")).toBeNull();

		await setContract(host);
		const onAutonomy = complete(host, "autonomy ") ?? [];
		const onObserver = onAutonomy.find(item => item.label === "observer");
		expect(onObserver?.description).not.toContain("Requires an existing Contract");
		expect(onObserver?.description).toContain("Reports only");
	});
});
