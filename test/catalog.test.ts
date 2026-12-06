import { describe, expect, test } from "bun:test";
import { createAriadne } from "../src/ariadne/app";
import {
	ARIADNE_TOOL_NAMES,
	TOOL_CATALOG,
	type AriadneToolName,
} from "../src/ariadne/catalog";
import { decideToolCall, type GuardFacts } from "../src/ariadne/guard";
import type { AriadneSchemaBuilder } from "../src/ariadne/host";
import { FakeHost } from "./fake-host";

const minimalSchema: AriadneSchemaBuilder = {
	object: (shape) => shape,
	string: () => ({ type: "string" }),
	number: () => ({ type: "number" }),
	boolean: () => ({ type: "boolean" }),
	array: (item) => ({ type: "array", items: item }),
	optional: (value) => ({ optional: true, value }),
	describe: (value, text) => ({ description: text, value }),
	default: (value, fallback) => ({ default: fallback, value }),
};

const TOOL_ORDER: readonly AriadneToolName[] = [
	"contract",
	"add_intents",
	"open_attempt",
	"open_branch",
	"open_wave",
	"report",
	"verify",
	"hint",
	"board",
	"retro",
	"attach",
	"adopt",
	"cancel",
	"correct",
	"resume",
	"seal",
	"suggest",
];

const OBSERVER_BLOCKED: readonly AriadneToolName[] = [
	"contract",
	"add_intents",
	"open_attempt",
	"open_branch",
	"open_wave",
	"resume",
	"cancel",
	"correct",
	"attach",
	"adopt",
];

const OBSERVER_ALLOWED: readonly AriadneToolName[] = [
	"report",
	"verify",
	"hint",
	"board",
	"retro",
	"seal",
	"suggest",
];

const SUGGEST_SENTENCE =
	"Worker tool: record an advisory Intent suggestion for the director under the current Branch.";

const DIRECTOR_HELP_LINES: readonly (readonly [AriadneToolName, string])[] = [
	[
		"contract",
		"Fix the campaign frame: one falsifiable goal, coverage keys (each may declare a parallel bound), constraints, optional budget.",
	],
	[
		"add_intents",
		"Promote observed items into Intents in one batch, retire Intents or observations with a reason, or declare a validated wait.",
	],
	[
		"open_attempt",
		"Claim one Intent and open its Branch in one call; without an intentId, create the Intent first.",
	],
	["open_branch", "Open one branch for one coverage key and one angle."],
	["open_wave", "Open several one-angle branches as one wave in a single atomic call."],
	["report", "Record one result for a branch."],
	[
		"verify",
		"Hash the covering attempt's path evidence; set verified when at least one regular file hashes and no path in that attempt is missing.",
	],
	["hint", "Append durable chair guidance; every later brief carries it."],
	[
		"board",
		"Return the compact campaign digest: contract, coverage, both frontiers, branch states, Intents, observed items, blockers, owned/running counts.",
	],
	[
		"retro",
		"Return attempts by key with angle, model/tier, outcome, evidence, review, and terminal reason.",
	],
	[
		"attach",
		"Bind a revived idle or parked agent to its live Branch, refresh the claim, and set it running.",
	],
	["adopt", "Bind an untracked agent to a live Branch, give it a fresh claim, and set it running."],
	[
		"cancel",
		"Stop one live Branch atomically: kill the worker, record a canceled Attempt with the reason, release the claim, clear the lease, and resolve its Intent.",
	],
	[
		"correct",
		"Send one compact correction to a live Branch's worker inside its existing objective and boundary, and append a correction note.",
	],
	[
		"resume",
		"Close an interrupted Branch as canceled with its Checkpoint as evidence, then open a new Branch for the same Intent with a fresh claim and a brief that continues from the checkpoint.",
	],
	[
		"seal",
		"Run the seal and return a short verdict plus the report path: proven, closed with gaps, or incomplete.",
	],
];

const GUARD_FACTS: GuardFacts = {
	autonomy: "observer",
	toolName: "board",
	input: {},
	approval: "read",
	lspReadOnlyActions: new Set(),
	readOnlyTools: undefined,
	isolationPreset: undefined,
	branches: [],
	overrides: [],
	now: 0,
};

describe("Ariadne tool catalog", () => {
	test("registers exactly seventeen unique tools", () => {
		expect(ARIADNE_TOOL_NAMES).toHaveLength(17);
		expect(new Set(ARIADNE_TOOL_NAMES).size).toBe(17);
		expect(Object.keys(TOOL_CATALOG).sort()).toEqual([...ARIADNE_TOOL_NAMES].sort());
	});

	test("keeps the registration order", () => {
		expect(TOOL_ORDER).toHaveLength(17);
		expect([...ARIADNE_TOOL_NAMES]).toEqual([...TOOL_ORDER]);
	});

	test("every tool describes itself and builds its parameters", () => {
		for (const name of ARIADNE_TOOL_NAMES) {
			const entry = TOOL_CATALOG[name];
			expect(entry.description.trim().length).toBeGreaterThan(0);
			expect(entry.approval).toBe("read");
			expect(() => entry.parameters(minimalSchema)).not.toThrow();
			expect(entry.parameters(minimalSchema)).toBeDefined();
		}
	});

	test("suggest is the only worker tool and the only active one", () => {
		const workerOnly = ARIADNE_TOOL_NAMES.filter((name) => TOOL_CATALOG[name].workerOnly);
		expect(workerOnly).toEqual(["suggest"]);
		expect(TOOL_CATALOG.suggest.defaultInactive).toBe(false);
		for (const name of ARIADNE_TOOL_NAMES) {
			if (name === "suggest") continue;
			expect(TOOL_CATALOG[name].defaultInactive).toBe(true);
		}
	});

	test("blocks exactly the director-only tools for observers", () => {
		const blocked = ARIADNE_TOOL_NAMES.filter((name) => TOOL_CATALOG[name].observerBlocked);
		expect([...blocked].sort()).toEqual([...OBSERVER_BLOCKED].sort());
	});
});

describe("tool registration seam", () => {
	test("registers every catalog entry with the documented metadata", async () => {
		const host = new FakeHost();
		await createAriadne(host);

		const registered = [...host.tools.values()];
		expect(registered.map((tool) => tool.name)).toEqual([...TOOL_ORDER]);
		expect(registered.map((tool) => tool.approval)).toEqual(TOOL_ORDER.map(() => "read"));
		expect(registered.map((tool) => tool.defaultInactive)).toEqual(
			TOOL_ORDER.map((name) => name !== "suggest"),
		);

		expect(host.tools.get("hint")?.description).toBe(
			"Append durable chair guidance; every later brief carries it. Done when appended.",
		);
		expect(host.tools.get("hint")?.parameters).toEqual({ text: "string" });
		expect(host.tools.get("suggest")?.description).toBe(
			`${SUGGEST_SENTENCE} It never writes an Intent, Branch, or Attempt. Send a scope, an angle, and optional evidence; the director promotes, marks duplicate, or ignores it. Done when the suggestion is recorded.`,
		);
	});
});

describe("help seam", () => {
	test("/ariadne help renders every catalog description and the worker-only section", async () => {
		const host = new FakeHost();
		await createAriadne(host);
		await host.runCommand("ariadne", "help");

		const content = host.sentMessages[0]?.content ?? "";
		const [directorSection = "", workerSection = ""] = content.split("Worker-only tool");
		for (const [name, sentence] of DIRECTOR_HELP_LINES) {
			expect(directorSection).toContain(`  ${name} — ${sentence}`);
		}
		expect(directorSection).not.toContain("  suggest — ");
		expect(workerSection).toContain(`  suggest — ${SUGGEST_SENTENCE}`);
	});
});

describe("observer policy seam", () => {
	test("blocks the documented tool set and allows the rest", () => {
		const reason = "OBSERVER_BLOCKED: observer autonomy reports only.";
		for (const name of [...OBSERVER_BLOCKED, "task"]) {
			expect(decideToolCall({ ...GUARD_FACTS, toolName: name }).outcome).toEqual({
				kind: "block",
				reason,
			});
		}
		for (const name of OBSERVER_ALLOWED) {
			expect(decideToolCall({ ...GUARD_FACTS, toolName: name }).outcome).toEqual({ kind: "allow" });
		}
	});
});
