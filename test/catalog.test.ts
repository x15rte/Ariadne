import { describe, expect, test } from "bun:test";
import { createAriadne } from "../src/ariadne/app";
import { REPORT_OUTPUT_SCHEMA } from "../src/ariadne/brief";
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
	"open_branch_for_intent",
	"open_branch",
	"open_wave",
	"report",
	"verify",
	"hint",
	"board",
	"retro",
	"recall",
	"record",
	"attach",
	"adopt",
	"cancel",
	"correct",
	"resume",
	"record_decision",
	"seal",
	"suggest",
];

const OBSERVER_BLOCKED: readonly AriadneToolName[] = [
	"contract",
	"add_intents",
	"open_branch_for_intent",
	"open_branch",
	"open_wave",
	"resume",
	"cancel",
	"correct",
	"attach",
	"adopt",
	"record_decision",
	"record",
];

const OBSERVER_ALLOWED: readonly AriadneToolName[] = [
	"report",
	"verify",
	"hint",
	"board",
	"retro",
	"recall",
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
		"Promote observed items into Intents in one batch, retire Intents or observed items with a reason, or declare a validated wait.",
	],
	[
		"open_branch_for_intent",
		"Claim one Intent and open its Branch; when intentId is absent, scope and angle are required, and the call creates and claims the Intent from them and the Coverage key.",
	],
	["open_branch", "Open one branch for one coverage key and one angle."],
	["open_wave", "Open several one-angle branches as one Wave in a single atomic call."],
	["report", "Record one Attempt for a Branch."],
	[
		"verify",
		'Verify the covering Attempt\'s evidence: hash path: and manifest: entries and re-check recorded cmd:<command> => {"expect":{...},"observed":{...}} assertions without executing a command.',
	],
	["hint", "Append durable chair guidance; every later brief carries it."],
	[
		"board",
		"Return the compact campaign digest: contract, coverage, both frontiers, branch states, Intents, observed items, blockers, owned/running counts.",
	],
	[
		"retro",
		"Return Attempts by key with angle, model/tier, outcome, evidence, review, and terminal reason.",
	],
	[
		"recall",
		"Read-only normalized recall over Facts, Negative results, Observed deltas, Entities, Decisions, and Hints across the Campaign.",
	],
	[
		"record",
		"Director-only record tool for Facts, Negative results, Observed deltas, and Entities, plus supersede and retire lifecycle transitions.",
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
		"record_decision",
		"Record one crosscheck or chair decision for the campaign audit trail.",
	],
	[
		"seal",
		"Run the seal and return a short verdict plus the report path: proven, closed_with_gaps, or incomplete.",
	],
];

const GUARD_FACTS: GuardFacts = {
	mode: true,
	autonomy: "observer",
	agentKind: "main",
	toolName: "board",
	input: {},
	isolationPreset: undefined,
	branches: [],
	policy: {
		mode: "block",
		blockedTools: ["bash", "eval", "debug", "edit", "write", "ast_edit", "security_scan"],
	},
	campaignTools: ARIADNE_TOOL_NAMES,
};

describe("Ariadne tool catalog", () => {
	test("registers exactly twenty unique tools", () => {
		expect(ARIADNE_TOOL_NAMES).toHaveLength(20);
		expect(new Set(ARIADNE_TOOL_NAMES).size).toBe(20);
		expect(Object.keys(TOOL_CATALOG).sort()).toEqual([...ARIADNE_TOOL_NAMES].sort());
	});

	test("keeps the registration order", () => {
		expect(TOOL_ORDER).toHaveLength(20);
		expect([...ARIADNE_TOOL_NAMES]).toEqual([...TOOL_ORDER]);
	});

	test("exposes the renamed tool with no old alias", () => {
		expect(ARIADNE_TOOL_NAMES).toContain("open_branch_for_intent");
		expect(ARIADNE_TOOL_NAMES as readonly string[]).not.toContain("open_attempt");
		expect(Object.keys(TOOL_CATALOG)).not.toContain("open_attempt");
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

	test("the report description names structured fields and no envelope labels", () => {
		const description = TOOL_CATALOG.report.description;
		for (const field of ["status", "summary", "facts", "debrief", "evidence", "candidateIntents", "acceptDraft"]) {
			expect(description).toContain(field);
		}
		for (const label of ["STATUS", "HYPOTHESIS", "SUMMARY", "FACTS", "EVIDENCE", "COVERS"]) {
			expect(description).not.toContain(label);
		}
		expect(description).toContain("path or manifest");
		expect(description).toContain("names the falsifier");
	});

	test("the report schema and report tool share field descriptions and manifest locators", () => {
		type Described = { description?: string; value?: unknown; optional?: boolean };
		const params = TOOL_CATALOG.report.parameters(minimalSchema) as Record<string, Described>;
		const facts = params["facts"]?.value as { value?: { items?: Record<string, Described> } } | undefined;
		const factProperties = facts?.value?.items ?? {};
		expect(params["summary"]?.description).toBe(REPORT_OUTPUT_SCHEMA.properties.summary.description);
		expect(params["facts"]?.description).toBe(REPORT_OUTPUT_SCHEMA.properties.facts.description);
		expect(params["debrief"]?.description).toBe(REPORT_OUTPUT_SCHEMA.properties.debrief.description);
		expect(params["candidateIntents"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.candidateIntents.description,
		);
		expect(params["evidence"]?.description).toBe(REPORT_OUTPUT_SCHEMA.properties.evidence.description);
		const debrief = params["debrief"]?.value as { value?: Record<string, Described> } | undefined;
		const falsifiedClaims = debrief?.value?.["falsifiedClaims"] as
			| { description?: string; value?: { optional?: boolean; value?: { items?: Record<string, Described> } } }
			| undefined;
		expect(falsifiedClaims?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.debrief.properties.falsifiedClaims.description,
		);
		expect(falsifiedClaims?.value?.optional).toBe(true);
		expect(falsifiedClaims?.value?.value?.items?.["text"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.debrief.properties.falsifiedClaims.items.properties.text.description,
		);
		expect(falsifiedClaims?.value?.value?.items?.["evidence"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.debrief.properties.falsifiedClaims.items.properties.evidence.description,
		);
		expect(factProperties["text"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.facts.items.properties.text.description,
		);
		expect(factProperties["evidence"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.facts.items.properties.evidence.description,
		);
		expect(factProperties["kind"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.facts.items.properties.kind.description,
		);
		expect(factProperties["tags"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.facts.items.properties.tags.description,
		);
		expect(factProperties["entityRefs"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.facts.items.properties.entityRefs.description,
		);
		const entities = params["entities"]?.value as
			| { value?: { items?: Record<string, Described> } }
			| undefined;
		const entityItems = entities?.value?.items ?? {};
		expect(entityItems["type"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.entities.items.properties.type.description,
		);
		expect(entityItems["key"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.entities.items.properties.key.description,
		);
		expect(entityItems["props"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.entities.items.properties.props.description,
		);
		expect(entityItems["evidence"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.entities.items.properties.evidence.description,
		);
		expect(params["entities"]?.description).toBe(
			REPORT_OUTPUT_SCHEMA.properties.entities.description,
		);
		for (const description of [
			REPORT_OUTPUT_SCHEMA.properties.evidence.description,
			REPORT_OUTPUT_SCHEMA.properties.facts.items.properties.evidence.description,
			params["evidence"]?.description ?? "",
			factProperties["evidence"]?.description ?? "",
		]) {
			expect(description).toContain("path:");
			expect(description).toContain("manifest:");
			expect(description).toContain("cmd:");
		}
		expect(TOOL_CATALOG.report.description).toContain("Director-only");
		expect(TOOL_CATALOG.report.description).toContain("kill");
	});

	test("tool descriptions keep unique constraints without repeating loop completion", () => {
		for (const name of ARIADNE_TOOL_NAMES) {
			expect(TOOL_CATALOG[name].description).not.toContain("Done when");
		}
		expect(TOOL_CATALOG.contract.description).toContain("revise: true");
		expect(TOOL_CATALOG.report.description).toContain("A covered Attempt needs path or manifest evidence");
		expect(TOOL_CATALOG.verify.description).toContain("without executing a command");
		expect(TOOL_CATALOG.attach.description).toContain("Refuses a different live owner");
		expect(TOOL_CATALOG.cancel.description).toContain("A failed kill leaves the Branch live");
		expect(TOOL_CATALOG.resume.description).toContain("continues from the checkpoint");
	});

	test("the catalog uses observed item, Attempt, Wave, and the verdict literal", () => {
		expect(TOOL_CATALOG.add_intents.description).toContain("observed item");
		expect(TOOL_CATALOG.report.description).toContain("Attempt");
		expect(TOOL_CATALOG.retro.description).toContain("Attempts");
		expect(TOOL_CATALOG.open_wave.description).toContain("Wave");
		expect(TOOL_CATALOG.seal.description).toContain("closed_with_gaps");
		expect(TOOL_CATALOG.report.description).not.toContain("one result");
		for (const name of ARIADNE_TOOL_NAMES) {
			expect(TOOL_CATALOG[name].description).not.toContain("acceptance property");
		}
	});

	test("recall is a read-only director and worker query tool", () => {
		const entry = TOOL_CATALOG.recall;
		expect(entry.observerBlocked).toBe(false);
		expect(entry.workerOnly).toBe(false);
		expect(entry.defaultInactive).toBe(true);
		expect(entry.approval).toBe("read");
		expect(entry.description).toContain("Read-only normalized recall");
		const parameters = entry.parameters(minimalSchema) as Record<string, unknown>;
		expect(Object.keys(parameters)).toEqual([
			"kind",
			"status",
			"key",
			"entity",
			"branch",
			"q",
			"includeInactive",
			"before",
			"limit",
			"detail",
		]);
	});

	test("record is a director-only single-event write tool", () => {
		const entry = TOOL_CATALOG.record;
		expect(entry.observerBlocked).toBe(true);
		expect(entry.workerOnly).toBe(false);
		expect(entry.defaultInactive).toBe(true);
		expect(entry.approval).toBe("read");
		expect(entry.description).toContain("Director-only record tool");
		expect(entry.description).toContain("cannot edit text or delete entries");
		expect(entry.description).toContain("verified is rejected");
		expect(entry.description).toContain("evidence-less entries must declare inferred");
		expect(entry.description).toContain("status overlay");
		const parameters = entry.parameters(minimalSchema) as Record<string, unknown>;
		expect(Object.keys(parameters)).toEqual(["items", "supersede", "retire"]);
		const items = parameters["items"] as {
			value?: { value?: { items?: Record<string, unknown> } };
		};
		const itemFields = items.value?.value?.items ?? {};
		for (const field of [
			"kind",
			"text",
			"evidence",
			"status",
			"keyId",
			"entityRefs",
			"tags",
			"branchId",
			"intentId",
			"entity",
		]) {
			expect(itemFields).toHaveProperty(field);
		}
		const supersede = parameters["supersede"] as {
			value?: { value?: { items?: Record<string, unknown> } };
		};
		expect(Object.keys(supersede.value?.value?.items ?? {})).toEqual(["id", "byId", "reason"]);
		const retire = parameters["retire"] as {
			value?: { value?: { items?: Record<string, unknown> } };
		};
		expect(Object.keys(retire.value?.value?.items ?? {})).toEqual(["id", "reason"]);
	});

	test("record_decision is a director-only narrow note tool", () => {
		const entry = TOOL_CATALOG.record_decision;
		expect(entry.observerBlocked).toBe(true);
		expect(entry.workerOnly).toBe(false);
		expect(entry.defaultInactive).toBe(true);
		expect(entry.description).toContain("decision note");
		expect(entry.description).toContain("Branch, Intent, or Coverage key references");
		expect(entry.description).toContain("changes no coverage, claim, or verdict");
		const parameters = entry.parameters(minimalSchema) as Record<string, unknown>;
		expect(Object.keys(parameters)).toEqual(["text", "branchId", "intentId", "keyId"]);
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

	test("the Contract budget schema describes every budget field", () => {
		const parameters = TOOL_CATALOG.contract.parameters(minimalSchema) as Record<string, unknown>;
		const budget = parameters["budget"] as {
			description?: unknown;
			value?: { value?: Record<string, { description?: unknown }> };
		};
		expect(String(budget.description)).toContain("maxTokens");
		expect(String(budget.description)).toContain("maxCost");
		expect(String(budget.description)).toContain("fall back to config");
		const fields = budget.value?.value ?? {};
		for (const field of [
			"maxBranches",
			"maxAttemptsPerKey",
			"maxWallClockMs",
			"maxActiveBranches",
			"maxTokens",
			"maxCost",
		]) {
			expect(typeof fields[field]?.description).toBe("string");
			expect(String(fields[field]?.description).length).toBeGreaterThan(0);
		}
		expect(String(fields["maxTokens"]?.description)).toContain("Contract-only");
		expect(String(fields["maxCost"]?.description)).toContain("Contract-only");
		expect(String(fields["maxActiveBranches"]?.description)).toContain("advisory");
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
			"Append durable chair guidance; every later brief carries it.",
		);
		expect(host.tools.get("hint")?.parameters).toEqual({ text: "string" });
		expect(host.tools.get("suggest")?.description).toBe(
			`${SUGGEST_SENTENCE} It never writes an Intent, Branch, or Attempt. Send a scope, an angle, and optional evidence; the director promotes, marks duplicate, or ignores it.`,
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

describe("catalog promises", () => {
	const KEY = { id: "a", description: "Description for a", required: true };

	async function start(): Promise<FakeHost> {
		const host = new FakeHost();
		await createAriadne(host);
		await host.runCommand("ariadne");
		return host;
	}

	test("a contract revision without revise is rejected and succeeds with revise", async () => {
		const host = await start();
		const created = await host.runTool("contract", {
			goal: "Prove the campaign",
			covers: [KEY],
		});
		expect(created.isError).not.toBe(true);
		const missingRevise = await host.runTool("contract", {
			goal: "Prove the campaign",
			covers: [KEY],
		});
		expect(missingRevise.isError).toBe(true);
		expect(missingRevise.content).toContain("CONTRACT_REVISION_REQUIRED");
		const revised = await host.runTool("contract", {
			goal: "Prove the campaign",
			covers: [KEY],
			revise: true,
		});
		expect(revised.isError).not.toBe(true);
		expect(revised.content).toContain("Contract rev 2");
	});

	test("acceptDraft records a delivered structured report without retyping it", async () => {
		const host = await start();
		await host.runTool("contract", { goal: "Prove the campaign", covers: [KEY] });
		await host.runTool("open_branch_for_intent", {
			id: "b1",
			role: "explore",
			scope: "Probe service a",
			angle: "probe-a",
		});
		await host.fire("tool_result", {
			agent: { kind: "main", id: "Main", name: "main", depth: 0 },
			toolName: "task",
			input: { name: "b1" },
			details: {
				results: [
					{
						id: "b1-2",
						status: "completed",
						structuredOutput: {
							data: {
								status: "covered",
								summary: "Structured proof of a.",
								evidence: ["path:proof.txt"],
							},
						},
					},
				],
			},
			isError: false,
		});
		const accepted = await host.runTool("report", { id: "b1", acceptDraft: true });
		expect(accepted.isError).not.toBe(true);
		expect(accepted.content).toContain("Reported covered");
		// Tool details are produced by reportIntake; narrow the one field the test reads.
		const details = accepted.details as { attempt?: { outcome: string; summary: string } };
		expect(details.attempt?.outcome).toBe("covered");
		expect(details.attempt?.summary).toBe("Structured proof of a.");
	});

	test("open_branch_for_intent needs scope and angle when intentId is absent", async () => {
		const host = await start();
		await host.runTool("contract", { goal: "Prove the campaign", covers: [KEY] });
		const missingScope = await host.runTool("open_branch_for_intent", {
			id: "x1",
			role: "explore",
		});
		expect(missingScope.isError).toBe(true);
		expect(missingScope.content).toContain("scope must be non-empty");
		const missingAngle = await host.runTool("open_branch_for_intent", {
			id: "x1",
			role: "explore",
			scope: "Probe service x",
		});
		expect(missingAngle.isError).toBe(true);
		expect(missingAngle.content).toContain("angle must be non-empty");
		const opened = await host.runTool("open_branch_for_intent", {
			id: "x1",
			role: "explore",
			scope: "Probe service x",
			angle: "probe-x",
		});
		expect(opened.isError).not.toBe(true);
		// Tool details are produced by the open_branch_for_intent handler.
		const details = opened.details as { intent?: { status: string }; branch?: { intentId: string } };
		expect(details.intent?.status).toBe("claimed");
		expect(details.branch?.intentId).toBeDefined();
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
