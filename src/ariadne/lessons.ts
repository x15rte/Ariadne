import { writeArtifactAtomically } from "./artifacts";
import type { SealResult } from "./gate";
import type { AriadneHost } from "./host";
import type { AriadneState, Branch } from "./ledger";

const FAILED_STATUSES: Record<string, true> = { refuted: true, exhausted: true, blocked: true };

export function lessonsPathFor(artifactRoot: string): string {
	const root = artifactRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "");
	return root === "" ? "lessons.md" : `${root}/lessons.md`;
}

function oneLine(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

function failedBranches(state: AriadneState): Branch[] {
	return Object.values(state.branches)
		.filter(branch => FAILED_STATUSES[branch.status] === true)
		.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function renderLesson(state: AriadneState, result: SealResult): string {
	const counts = result.details.coverage.counts;
	const goal = state.contract === undefined ? "no contract" : oneLine(state.contract.goal);
	const lines = [
		`## ${new Date(result.details.generatedAt).toISOString()} · ${state.campaignId}`,
		`Goal: ${goal}`,
		`Verdict: ${result.verdict === "closed_with_gaps" ? "closed with gaps" : result.verdict} · coverage ${counts.covered}/${counts.required} required`,
		"Guidance only; not evidence.",
	];
	const failed = failedBranches(state);
	if (failed.length === 0) {
		lines.push("Failed angles: none.");
	} else {
		lines.push("Failed angles:");
		for (const branch of failed) {
			const summary = oneLine(branch.disposition ?? branch.pausedReason ?? branch.status);
			lines.push(
				`- ${branch.id} · ${branch.covers} · ${oneLine(branch.angle)} · ${branch.status}: ${summary}`,
			);
		}
	}
	return lines.join("\n");
}

export async function appendLesson(
	host: AriadneHost,
	path: string,
	state: AriadneState,
	result: SealResult,
): Promise<void> {
	const existing = host.fs.stat(path).exists ? await host.fs.read(path) : "";
	const block = renderLesson(state, result);
	const content = existing.trim() === "" ? `${block}\n` : `${existing.trimEnd()}\n\n${block}\n`;
	await writeArtifactAtomically(host, path, content);
}
