import { ARIADNE_TOOL_NAMES, TOOL_CATALOG } from "./catalog";
import { DEFAULT_CONFIG, type AriadneConfig, type Autonomy } from "./config";

interface CommandHelp {
	usage: string;
	description: string;
}

interface AutonomyHelp {
	value: Autonomy;
	description: string;
}

interface ConfigHelpEntry {
	description: string;
	special?: string;
}

const COMMANDS: readonly CommandHelp[] = [
	{
		usage: "/ariadne [<goal>]",
		description: "Enter Ariadne; an optional goal becomes the Director's opening directive.",
	},
	{ usage: "/ariadne help", description: "Show this reference, whether Ariadne is on or off." },
	{
		usage: "/ariadne board [overlay]",
		description: "Render the campaign digest; overlay opens the read-only view when available.",
	},
	{ usage: "/ariadne retro", description: "Render attempts by key with angle, model, outcome, and review." },
	{
		usage: "/ariadne export board|retro|seal",
		description: "Write Markdown and JSON under the campaign's exports directory; seal needs a receipt.",
	},
	{ usage: "/ariadne hint <text>", description: "Append durable chair guidance carried into later briefs." },
	{ usage: "/ariadne tell <branch> <text>", description: "Send steering text to the branch's live worker." },
	{ usage: "/ariadne stop", description: "Cancel every live branch atomically." },
	{
		usage: "/ariadne done [note]",
		description: "Run the seal and post the report; the optional note is journaled.",
	},
	{
		usage: "/ariadne new [--template <name>]",
		description: "Start a new session and enter Ariadne, optionally from a contract template.",
	},
	{
		usage: "/ariadne autonomy <chair|autopilot|observer> [directive]",
		description: "Set the posture, entering Ariadne with it when Ariadne is off.",
	},
	{
		usage: "/ariadne override <action>",
		description: "Arm a one-shot chair override for a worker-reserved tool action.",
	},
	{ usage: "/ariadne off", description: "Leave Ariadne; workers stay alive." },
];

const AUTONOMY: readonly AutonomyHelp[] = [
	{
		value: "autopilot",
		description:
			"The Director fixes the Contract without confirmation and journals each skipped confirmation. This is the default.",
	},
	{
		value: "chair",
		description:
			"Manual posture: the Contract and every revision wait for chair confirmation, and a denial blocks.",
	},
	{
		value: "observer",
		description:
			"Reports only: the Director cannot fix a Contract, open Branches, dispatch tasks, steer, or kill workers.",
	},
];

export const CONFIG_HELP: Record<keyof AriadneConfig, ConfigHelpEntry> = {
	autonomy: { description: "Default Autonomy for a new campaign.", special: "autopilot | chair | observer" },
	authorization: {
		description: "Inject the authorized-campaign block into Director and Worker prompts.",
		special: "true | false; false removes the block",
	},
	authorizationStatement: {
		description: "Replace only the authorization premise carried into prompts.",
		special: "empty = built-in premise",
	},
	minAttempts: { description: "Floor on attempts recorded for a required key.", special: "0 = unset" },
	maxAttemptsPerKey: { description: "Cap on attempts recorded for one coverage key.", special: "0 = unset" },
	maxBranches: { description: "Cap on branches in the campaign.", special: "0 = unset" },
	maxActiveBranches: { description: "Cap on simultaneously live branches.", special: "0 = unset" },
	maxWallClockMs: { description: "Wall-clock budget for the campaign.", special: "0 = unset" },
	maxCandidateIntents: { description: "Cap on observed items awaiting promotion.", special: "0 = unset" },
	staleAfterMs: { description: "Age after which a claim or worker is stale.", special: "0 = unset" },
	autoReclaim: { description: "Reclaim stale branches automatically." },
	boardCompactTokens: { description: "Token budget for the compact board digest.", special: "minimum 1" },
	retroRecentAttempts: { description: "Recent attempts shown per key in retro.", special: "minimum 1" },
	evidenceMaxBytes: { description: "Largest evidence artifact read in full.", special: "0 = unset" },
	evidenceTtlMs: { description: "How long evidence stays fresh before rehash.", special: "0 = unset" },
	rehashEvidence: { description: "Rehash path evidence when it is read." },
	briefMaxTokens: { description: "Token budget for a branch brief.", special: "0 = unset" },
	artifactRoot: {
		description: "Directory for reports, exports, snapshots, templates, and lessons.",
	},
	sealReport: { description: "Write a report file when seal runs." },
	boardSnapshot: { description: "Write the board snapshot on campaign updates." },
	compactionDigest: { description: "Inject the board digest during session compaction." },
	lessons: { description: "Write lessons.md when a campaign seals." },
	defaultTier: { description: "Default model tier for dispatched workers.", special: "unset | fast | good" },
	isolationPreset: {
		description: "Named host isolation preset for task dispatch.",
		special: "name, or empty = unset",
	},
	readOnlyTools: {
		description: "Tool allowlist usable without approval metadata.",
		special: "comma-separated; empty = none",
	},
	maxParallelPerKey: { description: "Live branches allowed per coverage key.", special: "0 = no per-key cap" },
	patrolIntervalMs: {
		description: "Patrol wake interval in milliseconds.",
		special: "0 = disabled; non-zero below 60000 falls back to 600000",
	},
	crosscheckWindowMs: { description: "Window for a sibling to crosscheck a verified cover.", special: "0 = unset" },
	effortMs: { description: "Advisory effort window carried into a brief.", special: "0 = unset" },
	checkpointEveryMs: {
		description: "Advisory checkpoint interval carried into a brief.",
		special: "0 = unset",
	},
};

function firstSentence(text: string): string {
	const match = /^(.*?[.!?])(?:\s|$)/.exec(text.trim());
	return (match?.[1] ?? text).trim();
}

export function renderHelp(config: AriadneConfig): string {
	const root = config.artifactRoot;
	const directorNames = ARIADNE_TOOL_NAMES.filter(name => !TOOL_CATALOG[name].workerOnly);
	const workerNames = ARIADNE_TOOL_NAMES.filter(name => TOOL_CATALOG[name].workerOnly);
	return [
		"Ariadne reference",
		"",
		"Commands",
		...COMMANDS.map(command => `  ${command.usage}\n      ${command.description}`),
		"",
		"Autonomy",
		...AUTONOMY.map(item => `  ${item.value} — ${item.description}`),
		"",
		"Director tools",
		...directorNames.map(name => `  ${name} — ${firstSentence(TOOL_CATALOG[name].description)}`),
		"",
		"Worker-only tool",
		...workerNames.map(name => `  ${name} — ${firstSentence(TOOL_CATALOG[name].description)}`),
		"",
		"Configuration",
		"  Defaults are built in; 0 clears an optional positive integer, except where a minimum applies.",
		...Object.entries(CONFIG_HELP).map(([key, entry]) => {
			const fallback = DEFAULT_CONFIG[key as keyof AriadneConfig];
			const value = fallback === undefined ? "unset" : String(fallback);
			const special = entry.special === undefined ? "" : ` (${entry.special})`;
			return `  ${key}=${value} — ${entry.description}${special}`;
		}),
		"",
		"Artifacts",
		`  Files are written under ${root}:`,
		`  report: ${root}/<campaign-id>/report-<timestamp>.md`,
		`  exports: ${root}/<campaign-id>/exports/{board,retro,seal}.{md,json}`,
		`  board snapshot: ${root}/<campaign-id>/board.md`,
		`  templates: ${root}/templates/<name>.json`,
		`  lessons: ${root}/lessons.md`,
	].join("\n");
}
