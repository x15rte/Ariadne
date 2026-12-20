import { writeArtifactAtomically } from "./artifacts";
import type { SealResult } from "./gate";
import type { AriadneHost } from "./host";
import type { AriadneState, Attempt, Branch } from "./ledger";
import { renderUntrusted } from "./untrusted";

const INCLUDED_STATUSES: Record<string, true> = {
	covered: true,
	refuted: true,
	exhausted: true,
	blocked: true,
};

export function lessonsPathFor(artifactRoot: string): string {
	const root = artifactRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "");
	return root === "" ? "lessons.md" : `${root}/lessons.md`;
}

function oneLine(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

function lessonBranches(state: AriadneState): Branch[] {
	return Object.values(state.branches)
		.filter(branch => INCLUDED_STATUSES[branch.status] === true)
		.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

function terminalAttempt(branch: Branch, status: string): Attempt | undefined {
	const exact = [...branch.attempts].reverse().find(attempt => attempt.outcome === status);
	return exact ?? branch.attempts[branch.attempts.length - 1];
}

export function renderLesson(state: AriadneState, result: SealResult): string {
	const goal = state.contract === undefined ? "no contract" : oneLine(state.contract.goal);
	const verdict = result.verdict === "closed_with_gaps" ? "closed with gaps" : result.verdict;
	const counts = result.details.counts;
	const lines = [
		`## ${new Date(result.details.generatedAt).toISOString()} · ${state.campaignId}`,
		`Campaign id: ${state.campaignId}`,
		`Goal: ${goal}`,
		`Verdict: ${verdict}`,
		`Coverage: ${counts["covered"] ?? 0}/${counts["required"] ?? 0} required covered · branches ${counts["branches"] ?? 0} · refuted ${counts["refuted"] ?? 0} · blocked ${counts["blocked"] ?? 0} · exhausted ${counts["exhausted"] ?? 0}`,
		"Guidance only; a Lesson is never evidence.",
	];
	const branches = lessonBranches(state);
	if (branches.length === 0) {
		lines.push("", "Branches: none.");
		return lines.join("\n");
	}
	lines.push("", "Branches:");
	for (const branch of branches) {
		const attempt = terminalAttempt(branch, branch.status);
		const model = attempt?.model ?? branch.spawn?.model ?? "none";
		const tier = attempt?.tier ?? branch.spawn?.tier ?? branch.tier ?? "none";
		const rawReason =
			attempt?.summary ?? branch.disposition ?? branch.pausedReason ?? branch.status;
		const reason = oneLine(rawReason === "" ? "none" : rawReason);
		lines.push(
			"",
			`- Branch id: ${branch.id}`,
			`  Coverage key: ${branch.covers === "" ? "(none)" : branch.covers}`,
			`  Status: ${branch.status}`,
			`  Outcome: ${attempt?.outcome ?? "none"}`,
			`  Model/tier: ${model} / ${tier}`,
			"  Angle:",
			renderUntrusted("branch-angle", oneLine(branch.angle)),
			"  Terminal reason:",
			renderUntrusted("terminal-reason", reason),
		);
	}
	return lines.join("\n");
}

export function parseLessonBlocks(existing: string): string[] {
	const blocks: string[] = [];
	let header: string | undefined;
	let body: string[] = [];
	const finish = (): void => {
		if (header === undefined) return;
		const content = body.join("\n").trim();
		if (content !== "") blocks.push(`${header}\n${content}`);
		header = undefined;
		body = [];
	};
	for (const line of existing.split(/\r?\n/)) {
		if (line.startsWith("## ")) {
			finish();
			header = line.trimEnd();
		} else if (header !== undefined) {
			body.push(line);
		}
	}
	finish();
	return blocks;
}

export interface LessonLimits {
	maxBlocks: number;
	maxBytes: number;
}

export async function appendLesson(
	host: AriadneHost,
	path: string,
	state: AriadneState,
	result: SealResult,
	limits: LessonLimits,
): Promise<void> {
	if (!Object.values(state.branches).some(branch => branch.attempts.length > 0)) return;
	const existing = host.fs.stat(path).exists ? await host.fs.read(path) : "";
	const block = renderLesson(state, result);
	const blocks = [...parseLessonBlocks(existing), block];
	const maxBlocks = Math.max(1, Math.floor(limits.maxBlocks));
	const maxBytes = Math.max(1, Math.floor(limits.maxBytes));
	let content = `${blocks.join("\n\n")}\n`;
	while (blocks.length > 1 && (blocks.length > maxBlocks || Buffer.byteLength(content, "utf8") > maxBytes)) {
		blocks.shift();
		content = `${blocks.join("\n\n")}\n`;
	}
	await writeArtifactAtomically(host, path, content);
}
