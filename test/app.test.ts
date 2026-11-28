import { describe, expect, test } from "bun:test";
import { createAriadne } from "../src/ariadne/app";
import type { AgentIdentity } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const SUB: AgentIdentity = { kind: "sub", id: "0-worker", name: "task", depth: 1, parentId: "Main" };

function setup(): FakeHost {
	const host = new FakeHost(["read", "bash"]);
	createAriadne(host);
	return host;
}

describe("Ariadne mode shell", () => {
	test("registers the command and the board tool without activating them", () => {
		const host = setup();

		expect(host.commands.has("ariadne")).toBe(true);
		expect(host.tools.has("board")).toBe(true);
		expect(host.getActiveTools()).toEqual(["read", "bash"]);
	});

	test("entering adds only Ariadne tools, writes status and widget, and journals the mode", async () => {
		const host = setup();

		await host.runCommand("ariadne");

		expect(host.getActiveTools()).toEqual(["read", "bash", "board"]);
		expect(host.status.get("ariadne")).toContain("no contract");
		expect((host.widgets.get("ariadne") ?? []).join("\n")).toContain("no contract");

		expect(host.entries).toHaveLength(1);
		const entry = host.entries[0];
		expect(entry?.customType).toBe("dev.ariadne.event");
		const event = entry?.data as Record<string, unknown>;
		expect(event["v"]).toBe(2);
		expect(event["type"]).toBe("mode");
		expect(event["mode"]).toBe(true);
		expect(typeof event["campaignId"]).toBe("string");
		expect(event["campaignId"]).not.toBe("");
		expect(event["seq"]).toBe(1);
		expect(typeof event["at"]).toBe("number");
	});

	test("board reports no contract", async () => {
		const host = setup();
		await host.runCommand("ariadne");

		const result = await host.runTool("board", {}, MAIN);

		expect(result.isError).not.toBe(true);
		expect(result.content).toContain("no contract");
	});

	test("board rejects a non-director caller without journaling", async () => {
		const host = setup();
		await host.runCommand("ariadne");

		const result = await host.runTool("board", {}, SUB);

		expect(result.isError).toBe(true);
		expect(result.content).toContain("DIRECTOR_ONLY");
		expect(host.entries).toHaveLength(1);
	});

	test("leaving removes Ariadne tools that were already active", async () => {
		const host = new FakeHost(["read", "board"]);
		createAriadne(host);
		await host.runCommand("ariadne");

		await host.runCommand("ariadne", "off");

		expect(host.getActiveTools()).toEqual(["read"]);
	});

	test("appends the director prompt to the main prompt only", async () => {
		const host = setup();
		await host.runCommand("ariadne");

		const main = await host.fire("before_agent_start", {
			agent: MAIN,
			reason: "prompt",
			systemPrompt: ["base prompt"],
		});
		const sub = await host.fire("before_agent_start", {
			agent: SUB,
			reason: "prompt",
			systemPrompt: ["base prompt"],
		});
		const revive = await host.fire("before_agent_start", {
			agent: MAIN,
			reason: "revive",
			systemPrompt: ["base prompt"],
		});

		expect(main?.systemPrompt?.[0]).toBe("base prompt");
		expect(main?.systemPrompt).toHaveLength(2);
		expect(main?.systemPrompt?.[1]).toContain("<ariadne-director>");
		expect(sub).toBeUndefined();
		expect(revive).toBeUndefined();
	});

	test("leaving removes only Ariadne tools and clears status and widget", async () => {
		const host = setup();
		await host.runCommand("ariadne");

		await host.runCommand("ariadne", "off");

		expect(host.getActiveTools()).toEqual(["read", "bash"]);
		expect(host.status.has("ariadne")).toBe(false);
		expect(host.widgets.has("ariadne")).toBe(false);

		const first = host.entries[0]?.data as Record<string, unknown>;
		const last = host.entries[1]?.data as Record<string, unknown>;
		expect(last["type"]).toBe("mode");
		expect(last["mode"]).toBe(false);
		expect(last["campaignId"]).toBe(first["campaignId"]);
		expect(last["seq"]).toBe(2);
	});
});
