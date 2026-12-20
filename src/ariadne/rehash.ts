import type { AriadneConfig } from "./config";
import { createFindingCollector, type SealFinding } from "./findings";
import type { AriadneHost } from "./host";
import type { AriadneState, Attempt, Branch, Evidence } from "./ledger";

interface HashedEvidence {
	evidence: Evidence;
	attemptAt?: number;
}

function owningAttempt(branch: Branch, evidence: Evidence): Attempt | undefined {
	let owner: Attempt | undefined;
	for (const attempt of branch.attempts) {
		const inAttempt =
			attempt.evidence.some(item => item.kind === evidence.kind && item.value === evidence.value) ||
			attempt.facts.some(fact =>
				fact.evidence.some(item => item.kind === evidence.kind && item.value === evidence.value),
			);
		if (inAttempt) owner = attempt;
	}
	return owner;
}

/** Path evidence was hashed by verify; the attempt that supplied it starts the TTL clock. */
function attemptAtFor(branch: Branch, evidence: Evidence): number {
	const owner = owningAttempt(branch, evidence);
	if (owner !== undefined) return owner.at;
	const covering = [...branch.attempts].reverse().find(attempt => attempt.outcome === "covered");
	return covering?.at ?? branch.updatedAt;
}

/**
 * Recomputes stored path Evidence hashes without mutating the ledger. Findings are
 * advisory Seal warnings: a verified branch is never downgraded here.
 */
export async function rehashEvidence(
	host: AriadneHost,
	state: AriadneState,
	config: AriadneConfig,
	now: number,
): Promise<SealFinding[]> {
	const findings = createFindingCollector();
	const branches = Object.values(state.branches).sort(
		(a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
	);
	for (const branch of branches) {
		const hashed = new Map<string, HashedEvidence>();
		const remember = (evidence: Evidence, attemptAt?: number): void => {
			// Verify expands directories and manifests into hashed path entries; command
			// assertions are not executable evidence and are skipped.
			if (evidence.kind !== "path" || evidence.sha256 === undefined) return;
			const id = `${evidence.kind}\u0000${evidence.value}`;
			if (hashed.has(id)) return;
			hashed.set(id, { evidence, ...(attemptAt === undefined ? {} : { attemptAt }) });
		};
		for (const evidence of branch.evidence) remember(evidence, attemptAtFor(branch, evidence));
		for (const attempt of branch.attempts) {
			for (const evidence of attempt.evidence) remember(evidence, attempt.at);
			for (const fact of attempt.facts) {
				for (const evidence of fact.evidence) remember(evidence, attempt.at);
			}
		}
		for (const { evidence, attemptAt } of hashed.values()) {
			const where = `branch "${branch.id}" (key "${branch.covers}")`;
			const stat = host.fs.stat(evidence.value);
			if (!stat.exists || !stat.isFile) {
				findings.add({
					code: "EVIDENCE_MISSING",
					message: `Path evidence "${evidence.value}" on ${where} is missing.`,
					key: branch.covers,
					branchId: branch.id,
				});
				continue;
			}
			const ttl = config.evidenceTtlMs;
			if (ttl !== undefined && attemptAt !== undefined && now - attemptAt > ttl) {
				findings.add({
					code: "EVIDENCE_EXPIRED",
					message: `Path evidence "${evidence.value}" on ${where} expired: attempt age ${now - attemptAt}ms exceeds the ${ttl}ms TTL.`,
					key: branch.covers,
					branchId: branch.id,
				});
				continue;
			}
			let current: string;
			try {
				current = await host.fs.hash(evidence.value);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				findings.add({
					code: "EVIDENCE_UNREADABLE",
					message: `Path evidence "${evidence.value}" on ${where} could not be hashed: ${message}.`,
					key: branch.covers,
					branchId: branch.id,
				});
				continue;
			}
			if (current !== evidence.sha256) {
				findings.add({
					code: "EVIDENCE_CHANGED",
					message: `Path evidence "${evidence.value}" on ${where} changed: sha256 ${evidence.sha256} is now ${current}.`,
					key: branch.covers,
					branchId: branch.id,
				});
			}
		}
	}
	return findings.findings;
}
