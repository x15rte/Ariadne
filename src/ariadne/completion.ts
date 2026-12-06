import type { CommandCompletion } from "./host";
import { isLive, type AriadneState } from "./ledger";

const SUBCOMMANDS = [
	"help",
	"board",
	"retro",
	"export",
	"hint",
	"tell",
	"stop",
	"done",
	"new",
	"autonomy",
	"override",
	"off",
] as const;

const EXPORT_SOURCES = ["board", "retro", "seal"] as const;
const AUTONOMY_VALUES = ["chair", "autopilot", "observer"] as const;
const OVERRIDE_ACTIONS = ["bash", "edit", "eval", "browser", "ast_edit", "write", "lsp", "task"] as const;

/** Complete `/ariadne` arguments. The editor passes the text after the command name. */
export function completeAriadneArguments(
	args: string,
	state: AriadneState,
	templateNames: () => readonly string[],
): readonly CommandCompletion[] | null {
	const tokens = args.trimStart().split(/\s+/).filter(token => token !== "");
	const trailingSpace = /\s$/.test(args);
	const settled = trailingSpace ? tokens : tokens.slice(0, -1);
	const current = trailingSpace || tokens.length === 0 ? "" : (tokens[tokens.length - 1] ?? "");
	const command = settled[0] ?? "";

	const pick = (values: readonly string[]): CommandCompletion[] | null => {
		const prefix = current.toLowerCase();
		const matches = values.filter(value => value.toLowerCase().startsWith(prefix));
		return matches.length === 0 ? null : matches.map(value => ({ label: value, value }));
	};

	if (settled.length === 0) return pick(SUBCOMMANDS);
	if (command === "board" && settled.length === 1) return pick(["overlay"]);
	if (command === "export" && settled.length === 1) return pick(EXPORT_SOURCES);
	if (command === "autonomy" && settled.length === 1) return pick(AUTONOMY_VALUES);
	if (command === "new" && settled[1] === "--template" && settled.length === 2) return pick(templateNames());
	if (command === "tell" && settled.length === 1) {
		return pick(Object.values(state.branches).filter(isLive).map(branch => branch.id));
	}
	if (command === "override" && settled.length === 1) return pick(OVERRIDE_ACTIONS);
	return null;
}
