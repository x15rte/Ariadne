import type { AriadneConfig, Tier } from "./config";
import type { AgentLiveness } from "./types";
import type {
	AriadneEventInput,
	AriadneState,
	Attempt,
	AttemptOutcome,
	Branch,
	Checkpoint,
	Crosscheck,
	Entity,
	EntityInput,
	EntityProvenance,
	Evidence,
	Fact,
	FactKind,
	FactProvenance,
	FactStatus,
	Intent,
	LifecycleChange,
	ObservedItem,
	ReviewVerdict,
} from "./ledger";
import {
	AriadneError,
	FACT_KINDS,
	isClaimExpired,
	isLive,
	isVerified,
	newClaim,
	renewClaim,
} from "./ledger";
import {
	cloneEntityProps,
	entityRefMatchesEntity,
	mergeEntityProps,
	parseEntityFields,
	sortEntityConflicts,
	unionEntityEvidence,
	type EntityConflict,
} from "./entities";
import { parseEvidenceLine } from "./evidence";
import type { VerifyEvidenceOptions, VerifyEvidenceResult } from "./evidence";
import { recallEntryIds } from "./recall";
import { branchLiveness } from "./coverage";
import { optionalText, requiredText } from "./input";
import { hasAttemptUsage } from "./usage";

const OUTCOMES: Record<AttemptOutcome, true> = {
	progress: true,
	covered: true,
	refuted: true,
	blocked: true,
	exhausted: true,
	paused: true,
	canceled: true,
	crosscheck: true,
};

export interface ReportRequest {
	acceptDraft: boolean;
	outcome?: unknown;
	summary?: unknown;
	evidence?: unknown;
	facts?: unknown;
	debrief?: unknown;
	entities?: unknown;
	candidateIntents?: unknown;
	review?: unknown;
	nextAngle?: unknown;
	stage?: unknown;
	nextStep?: unknown;
	claimToken?: unknown;
}

export interface ReportContext {
	state: AriadneState;
	config: AriadneConfig;
	now: number;
	agents: readonly AgentLiveness[];
	newId: () => string;
	append: (event: AriadneEventInput) => void;
}

export interface ReportCrosscheckResult {
	kind: "crosscheck";
	branch: Branch;
	crosscheck: Crosscheck;
	winnerId: string;
	intent?: Intent;
	entities: Entity[];
	conflicts: EntityConflict[];
}

export interface ReportCheckpointResult {
	kind: "checkpoint";
	branch: Branch;
	attempt: Attempt;
	checkpoint: Checkpoint;
	observations: ObservedItem[];
	entities: Entity[];
	conflicts: EntityConflict[];
}

export interface ReportAttemptResult {
	kind: "attempt";
	branch: Branch;
	attempt: Attempt;
	intent?: Intent;
	observations: ObservedItem[];
	entities: Entity[];
	conflicts: EntityConflict[];
}

export type ReportIntakeResult =
	| ReportCrosscheckResult
	| ReportCheckpointResult
	| ReportAttemptResult;

export interface VerifyRequest {
	evidence?: unknown;
}

export interface VerifyContext {
	state: () => AriadneState;
	config: AriadneConfig;
	now: () => number;
	append: (event: AriadneEventInput) => void;
	verify: (
		evidence: readonly Evidence[],
		options: VerifyEvidenceOptions,
	) => Promise<VerifyEvidenceResult>;
}

export interface VerifyUnverifiedResult {
	kind: "unverified";
	evidence: Evidence[];
}

export interface VerifyVerifiedResult {
	kind: "verified";
	branch: Branch;
	evidence: Evidence[];
	siblings: Branch[];
}

export type VerifyIntakeResult = VerifyUnverifiedResult | VerifyVerifiedResult;

function parseEvidence(value: unknown, field: string): Evidence[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", `${field} must be an array.`);
	return value.map((item, index) => {
		const line = requiredText(item, `${field}[${index}]`);
		return parseEvidenceLine(line, `${field}[${index}]`);
	});
}

function parseReportEntities(
	value: unknown,
	reportEvidence: readonly Evidence[],
	field: string,
): EntityInput[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) {
		throw new AriadneError("ENTITY_INVALID", `${field} must be an array.`);
	}
	return value.map((item, index) => {
		const fields = parseEntityFields(item, `${field}[${index}]`);
		const record = item as Record<string, unknown>;
		const own = parseEvidence(record["evidence"], `${field}[${index}].evidence`);
		return {
			type: fields.type,
			key: fields.key,
			identity: fields.identity,
			props: fields.props,
			evidence: own.length > 0 ? own : [...reportEvidence],
		};
	});
}

interface PlannedEntityResult {
	entities: Entity[];
	created: Entity[];
	merged: Entity[];
	conflicts: EntityConflict[];
}

function planEntities(
	state: AriadneState,
	inputs: readonly EntityInput[],
	provenance: EntityProvenance,
	newId: () => string,
): PlannedEntityResult {
	const working = new Map<string, Entity>();
	for (const entity of state.entities) working.set(entity.identity, entity);
	const initial = new Set(working.keys());
	const order: string[] = [];
	const latest = new Map<string, Entity>();
	const conflicts: EntityConflict[] = [];
	for (const input of inputs) {
		const existing = working.get(input.identity);
		let next: Entity;
		if (existing === undefined) {
			next = {
				id: newId(),
				type: input.type,
				key: input.key,
				identity: input.identity,
				props: cloneEntityProps(input.props),
				provenance: { ...provenance },
				...(input.evidence.length === 0 ? {} : { evidence: input.evidence }),
			};
		} else {
			const merged = mergeEntityProps(existing.props, input.props, input.identity);
			conflicts.push(...merged.conflicts);
			const evidence = unionEntityEvidence(existing.evidence, input.evidence);
			next = {
				id: existing.id,
				type: existing.type,
				key: existing.key,
				identity: existing.identity,
				props: merged.props,
				provenance: { ...provenance },
				...(evidence.length === 0 ? {} : { evidence }),
			};
		}
		working.set(next.identity, next);
		if (!latest.has(next.identity)) order.push(next.identity);
		latest.set(next.identity, next);
	}
	const entities = order
		.map(identity => latest.get(identity))
		.filter((entity): entity is Entity => entity !== undefined);
	return {
		entities,
		created: entities.filter(entity => !initial.has(entity.identity)),
		merged: entities.filter(entity => initial.has(entity.identity)),
		conflicts: sortEntityConflicts(conflicts),
	};
}

function sameEntitySnapshot(left: Entity, right: Entity): boolean {
	return (
		left.type === right.type &&
		left.key === right.key &&
		JSON.stringify(left.props) === JSON.stringify(right.props) &&
		JSON.stringify(left.evidence ?? []) === JSON.stringify(right.evidence ?? [])
	);
}

function sameEntityInputSnapshot(left: EntityInput, right: EntityInput): boolean {
	return (
		left.type === right.type &&
		left.key === right.key &&
		JSON.stringify(left.props) === JSON.stringify(right.props) &&
		JSON.stringify(left.evidence) === JSON.stringify(right.evidence)
	);
}

function parseFactKind(value: unknown, field: string): FactKind {
	if (value === undefined || value === null) return "fact";
	if (typeof value !== "string" || !(FACT_KINDS as readonly string[]).includes(value)) {
		throw new AriadneError("INVALID_INPUT", `${field} must be fact, negative, or delta.`);
	}
	return value as FactKind;
}

function parseNormalizedList(
	value: unknown,
	field: string,
	lowercase: boolean,
): string[] | undefined {
	if (value === undefined || value === null) return undefined;
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", `${field} must be an array.`);
	const items: string[] = [];
	for (const [index, item] of value.entries()) {
		if (typeof item !== "string" || item.trim() === "") {
			throw new AriadneError("INVALID_INPUT", `${field}[${index}] must be non-empty.`);
		}
		const normalized = lowercase ? item.trim().toLowerCase() : item.trim();
		if (!items.includes(normalized)) items.push(normalized);
	}
	return items.length === 0 ? undefined : items;
}

function parseFacts(
	value: unknown,
	reportEvidence: readonly Evidence[],
	provenance: FactProvenance,
	keyId: string | undefined,
	newId: () => string,
): Fact[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", "facts must be an array.");
	return value.map((item, index) => {
		if (typeof item === "string") {
			const factText = requiredText(item, `facts[${index}]`);
			if (reportEvidence.length === 0) {
				throw new AriadneError("FACT_EVIDENCE", `facts[${index}] needs evidence in the same report.`);
			}
			return {
				id: newId(),
				text: factText,
				status: "observed",
				kind: "fact",
				...(keyId === undefined ? {} : { keyId }),
				evidence: [...reportEvidence],
				provenance,
			};
		}
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			throw new AriadneError("INVALID_INPUT", `facts[${index}] must be an object.`);
		}
		const fact = item as Record<string, unknown>;
		const factText = requiredText(fact["text"], `facts[${index}].text`);
		const own = parseEvidence(fact["evidence"], `facts[${index}].evidence`);
		const evidence = own.length > 0 ? own : [...reportEvidence];
		if (evidence.length === 0) {
			throw new AriadneError("FACT_EVIDENCE", `facts[${index}] needs at least one evidence line.`);
		}
		const kind = parseFactKind(fact["kind"], `facts[${index}].kind`);
		const tags = parseNormalizedList(fact["tags"], `facts[${index}].tags`, true);
		const entityRefs = parseNormalizedList(
			fact["entityRefs"],
			`facts[${index}].entityRefs`,
			false,
		);
		return {
			id: newId(),
			text: factText,
			status: "observed",
			kind,
			...(keyId === undefined ? {} : { keyId }),
			...(tags === undefined ? {} : { tags }),
			...(entityRefs === undefined ? {} : { entityRefs }),
			evidence,
			provenance,
		};
	});
}

type DebriefKind = Exclude<FactKind, "fact">;

function parseDebriefItems(
	value: unknown,
	field: string,
	kind: DebriefKind,
	reportEvidence: readonly Evidence[],
	provenance: FactProvenance,
	keyId: string | undefined,
	newId: () => string,
): Fact[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", `${field} must be an array.`);
	return value.map((item, index) => {
		let text: string;
		let own: Evidence[];
		if (typeof item === "string") {
			text = requiredText(item, `${field}[${index}]`);
			own = [];
		} else if (typeof item === "object" && item !== null && !Array.isArray(item)) {
			const record = item as Record<string, unknown>;
			text = requiredText(record["text"], `${field}[${index}].text`);
			own = parseEvidence(record["evidence"], `${field}[${index}].evidence`);
		} else {
			throw new AriadneError("INVALID_INPUT", `${field}[${index}] must be a string or object.`);
		}
		const evidence = own.length > 0 ? own : [...reportEvidence];
		const status: FactStatus =
			evidence.length === 0 ? "inferred" : kind === "negative" ? "refuted" : "observed";
		return {
			id: newId(),
			text,
			status,
			kind,
			...(keyId === undefined ? {} : { keyId }),
			evidence,
			provenance,
		};
	});
}

function parseDebrief(
	value: unknown,
	reportEvidence: readonly Evidence[],
	provenance: FactProvenance,
	keyId: string | undefined,
	newId: () => string,
): Fact[] {
	if (value === undefined || value === null) return [];
	if (typeof value !== "object" || Array.isArray(value)) {
		throw new AriadneError("INVALID_INPUT", "debrief must be an object.");
	}
	const record = value as Record<string, unknown>;
	return [
		...parseDebriefItems(
			record["falsifiedClaims"],
			"debrief.falsifiedClaims",
			"negative",
			reportEvidence,
			provenance,
			keyId,
			newId,
		),
		...parseDebriefItems(
			record["observedDeltas"],
			"debrief.observedDeltas",
			"delta",
			reportEvidence,
			provenance,
			keyId,
			newId,
		),
	];
}

function derivedRefutedFact(
	summary: string,
	evidence: readonly Evidence[],
	provenance: FactProvenance,
	keyId: string | undefined,
	newId: () => string,
): Fact {
	return {
		id: newId(),
		text: summary,
		status: evidence.length > 0 ? "refuted" : "inferred",
		kind: "negative",
		...(keyId === undefined ? {} : { keyId }),
		evidence: [...evidence],
		provenance,
	};
}

function parseCandidates(value: unknown, cap: number | undefined): string[] {
	if (value !== undefined && value !== null && !Array.isArray(value)) {
		throw new AriadneError("INVALID_INPUT", "candidateIntents must be an array.");
	}
	const items =
		value === undefined || value === null
			? []
			: value.map((item, index) => requiredText(item, `candidateIntents[${index}]`));
	return cap === undefined ? items : items.slice(0, cap);
}

function sortedBranches(state: AriadneState): Branch[] {
	return Object.values(state.branches).sort(
		(a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
	);
}

function observationsFor(
	branch: Branch,
	candidates: readonly string[],
	now: number,
	newId: () => string,
): ObservedItem[] {
	if (branch.role !== "recon") return [];
	return candidates.map(candidate => ({
		id: newId(),
		text: candidate,
		branchId: branch.id,
		attemptAt: now,
		status: "open",
	}));
}

function resolvedIntent(state: AriadneState, branch: Branch, now: number): Intent | undefined {
	if (branch.intentId === undefined) return undefined;
	const intent = state.intents[branch.intentId];
	return intent === undefined ? undefined : { ...intent, status: "resolved", updatedAt: now };
}

export function reportIntake(
	branch: Branch,
	request: ReportRequest,
	context: ReportContext,
): ReportIntakeResult {
	if (branch.verified) throw new AriadneError("FROZEN", `Branch ${branch.id} is verified and frozen.`);
	const acceptedDraft = request.acceptDraft ? branch.draft : undefined;
	if (request.acceptDraft && acceptedDraft === undefined) {
		throw new AriadneError("DRAFT_NOT_FOUND", `Branch ${branch.id} has no report draft to accept.`);
	}
	const outcome = (
		acceptedDraft === undefined ? requiredText(request.outcome, "outcome") : acceptedDraft.outcome
	) as AttemptOutcome;
	if (OUTCOMES[outcome] !== true) throw new AriadneError("OUTCOME_INVALID", `Invalid outcome: ${outcome}`);
	const summary =
		acceptedDraft === undefined ? requiredText(request.summary, "summary") : acceptedDraft.summary;
	const downgrade =
		branch.status === "covered" &&
		!branch.verified &&
		(outcome === "blocked" || outcome === "exhausted");
	if (!isLive(branch) && !downgrade) {
		throw new AriadneError(
			"TERMINAL_BRANCH",
			`Branch ${branch.id} is ${branch.status}; later reports are rejected.`,
		);
	}
	const now = context.now;
	const suppliedToken = optionalText(request.claimToken, "claimToken");
	if (
		suppliedToken !== undefined &&
		(branch.claim === undefined ||
			branch.claim.token !== suppliedToken ||
			branch.claim.lostAt !== undefined ||
			isClaimExpired(branch.claim, now))
	) {
		context.append({
			type: "note",
			note: {
				at: now,
				kind: "correction",
				text: `CLAIM_LOST: a late result for ${branch.id} was discarded.`,
				author: "director",
			},
		});
		throw new AriadneError("CLAIM_LOST", `The claim for ${branch.id} is lost; the result was discarded.`);
	}
	const winner =
		branch.covers === ""
			? undefined
			: sortedBranches(context.state).find(
					item => item.id !== branch.id && item.covers === branch.covers && isVerified(item),
				);
	const evidence =
		acceptedDraft === undefined
			? parseEvidence(request.evidence, "evidence")
			: parseEvidence(acceptedDraft.evidence, "draft.evidence");
	const entityInputs =
		acceptedDraft === undefined
			? parseReportEntities(request.entities, evidence, "entities")
			: parseReportEntities(acceptedDraft.entities ?? [], evidence, "draft.entities");
	const plannedEntities = planEntities(
		context.state,
		entityInputs,
		{ author: "worker", branchId: branch.id, attemptAt: now, at: now },
		context.newId,
	);
	const factProvenance: FactProvenance = { branchId: branch.id, attemptAt: now };
	const factKeyId = branch.covers === "" ? undefined : branch.covers;
	const reportedFacts =
		acceptedDraft === undefined
			? parseFacts(request.facts, evidence, factProvenance, factKeyId, context.newId)
			: parseFacts(acceptedDraft.facts, evidence, factProvenance, factKeyId, context.newId);
	const debrief =
		acceptedDraft === undefined ? request.debrief : acceptedDraft.debrief;
	const facts = [
		...reportedFacts,
		...parseDebrief(debrief, evidence, factProvenance, factKeyId, context.newId),
		...(outcome === "refuted"
			? [derivedRefutedFact(summary, evidence, factProvenance, factKeyId, context.newId)]
			: []),
	];
	if (
		outcome === "covered" &&
		winner === undefined &&
		!evidence.some(item => item.kind === "path" || item.kind === "manifest")
	) {
		throw new AriadneError(
			"COVER_NEEDS_PATH",
			"A covered outcome needs at least one path: or manifest: evidence line.",
		);
	}
	if (outcome === "refuted" && evidence.length === 0) {
		throw new AriadneError("REFUTE_NEEDS_EVIDENCE", "A refuted outcome needs evidence.");
	}
	const candidateIntents =
		acceptedDraft === undefined
			? parseCandidates(request.candidateIntents, context.config.maxCandidateIntents)
			: parseCandidates(acceptedDraft.candidateIntents, context.config.maxCandidateIntents);
	const review = optionalText(request.review, "review") as ReviewVerdict | undefined;
	if (review !== undefined && review !== "thin" && review !== "solid") {
		throw new AriadneError("REVIEW_INVALID", `Invalid review: ${review}`);
	}
	const nextAngle = optionalText(request.nextAngle, "nextAngle");
	const duplicate = branch.attempts.some(attempt => {
		const sameEvidence =
			attempt.evidence.length === evidence.length &&
			attempt.evidence.every((item, index) => {
				const other = evidence[index];
				return other !== undefined && item.kind === other.kind && item.value === other.value;
			});
		const sameFacts =
			attempt.facts.length === facts.length &&
			attempt.facts.every((fact, index) => {
				const other = facts[index];
				return (
					other !== undefined &&
					fact.text === other.text &&
					JSON.stringify(fact.evidence) === JSON.stringify(other.evidence)
				);
			});
		const sameEntities =
			attempt.entityInputs !== undefined
				? entityInputs.length === attempt.entityInputs.length &&
					entityInputs.every((input, index) => {
						const other = attempt.entityInputs?.[index];
						return other !== undefined && sameEntityInputSnapshot(input, other);
					})
				: plannedEntities.entities.length === (attempt.entities?.length ?? 0) &&
					plannedEntities.entities.every((entity, index) => {
						const other = attempt.entities?.[index];
						return other !== undefined && sameEntitySnapshot(other, entity);
					});
		return (
			attempt.outcome === outcome &&
			attempt.summary === summary &&
			attempt.angle === branch.angle &&
			attempt.review === review &&
			attempt.nextAngle === nextAngle &&
			sameEvidence &&
			sameFacts &&
			sameEntities &&
			JSON.stringify(attempt.candidateIntents) === JSON.stringify(candidateIntents)
		);
	});
	if (duplicate) {
		throw new AriadneError("DUPLICATE_DELIVERY", `An identical result is already recorded for ${branch.id}.`);
	}
	if (winner !== undefined) {
		const agreement: Crosscheck["agreement"] =
			outcome === "covered" ? "agree" : outcome === "refuted" ? "conflict" : "unknown";
		const crosscheck: Crosscheck = {
			at: now,
			siblingBranchId: winner.id,
			agreement,
			evidence,
			note: summary,
		};
		const remainingBranch: Branch = { ...branch };
		delete remainingBranch.claim;
		delete remainingBranch.draft;
		const nextBranch: Branch = {
			...remainingBranch,
			status: "crosscheck",
			updatedAt: now,
			leaseUntil: 0,
			evidence: [...branch.evidence, ...evidence],
			crosscheck,
			disposition: summary,
			...(outcome === "paused" ? { pausedReason: summary } : {}),
		};
		const nextIntent = resolvedIntent(context.state, branch, now);
		context.append({
			type: "crosscheck",
			branch: nextBranch,
			crosscheck,
			...(nextIntent === undefined ? {} : { intent: nextIntent }),
		});
		if (plannedEntities.entities.length > 0) {
			context.append({ type: "entity", entities: plannedEntities.entities });
		}
		return {
			kind: "crosscheck",
			branch: nextBranch,
			crosscheck,
			winnerId: winner.id,
			...(nextIntent === undefined ? {} : { intent: nextIntent }),
			entities: plannedEntities.entities,
			conflicts: plannedEntities.conflicts,
		};
	}
	if (outcome === "paused" && branch.spawn !== undefined) {
		const worker = context.agents.find(item => item.id === branch.spawn?.agentId);
		if (worker !== undefined && worker.status !== "aborted") {
			throw new AriadneError(
				"PAUSE_REQUIRES_KILL",
				`Kill worker ${branch.spawn.agentId} before reporting paused.`,
			);
		}
	}
	const attempt: Attempt = {
		at: now,
		angle: branch.angle,
		outcome,
		summary,
		facts,
		evidence,
		candidateIntents,
		...(plannedEntities.entities.length === 0 ? {} : { entities: plannedEntities.entities }),
		...(entityInputs.length === 0 ? {} : { entityInputs }),
		...(nextAngle === undefined ? {} : { nextAngle }),
		...(branch.spawn?.model === undefined ? {} : { model: branch.spawn.model }),
		...((branch.spawn?.tier ?? branch.tier) === undefined
			? {}
			: { tier: (branch.spawn?.tier ?? branch.tier) as Tier }),
		...(branch.spawn?.usage !== undefined && !hasAttemptUsage(branch)
			? { usage: branch.spawn.usage }
			: {}),
		...(review === undefined ? {} : { review }),
	};
	const terminal = outcome !== "progress";
	const remainingBranch: Branch = { ...branch };
	if (acceptedDraft !== undefined) delete remainingBranch.draft;
	if (!terminal) {
		const stage = optionalText(request.stage, "stage") ?? summary;
		const nextStep =
			optionalText(request.nextStep, "nextStep") ?? nextAngle ?? summary;
		const previous = branch.checkpoint;
		const checkpoint: Checkpoint = {
			at: now,
			stage,
			stageChangedAt:
				previous !== undefined && previous.stage === stage ? previous.stageChangedAt : now,
			evidence,
			facts,
			nextStep,
		};
		const ownerAgentId = branch.claim?.ownerAgentId;
		const claim =
			branch.claim === undefined
				? newClaim(context.newId(), now, context.config.staleAfterMs)
				: renewClaim(branch.claim, now, context.config.staleAfterMs, ownerAgentId);
		const running = branchLiveness(branch, context.agents) === "running";
		const nextBranch: Branch = {
			...remainingBranch,
			status: running ? "running" : "checkpointed",
			updatedAt: now,
			leaseUntil: claim.expiresAt,
			claim,
			attempts: [...branch.attempts, attempt],
			evidence: [...branch.evidence, ...evidence],
			checkpoint,
		};
		context.append({ type: "checkpoint", branch: nextBranch, checkpoint });
		const observations = observationsFor(branch, candidateIntents, now, context.newId);
		if (observations.length > 0) {
			context.append({ type: "observation", observations });
		}
		if (plannedEntities.entities.length > 0) {
			context.append({ type: "entity", entities: plannedEntities.entities });
		}
		return {
			kind: "checkpoint",
			branch: nextBranch,
			attempt,
			checkpoint,
			observations,
			entities: plannedEntities.entities,
			conflicts: plannedEntities.conflicts,
		};
	}
	const nextBranch: Branch = {
		...remainingBranch,
		status: outcome,
		updatedAt: now,
		leaseUntil: 0,
		attempts: [...branch.attempts, attempt],
		evidence: [...branch.evidence, ...evidence],
		disposition: summary,
		...(outcome === "paused" ? { pausedReason: summary } : {}),
	};
	delete nextBranch.claim;
	const nextIntent = resolvedIntent(context.state, branch, now);
	const observations = observationsFor(branch, candidateIntents, now, context.newId);
	context.append({
		type: "attempt",
		branch: nextBranch,
		...(nextIntent === undefined ? {} : { intent: nextIntent }),
	});
	if (observations.length > 0) {
		context.append({ type: "observation", observations });
	}
	if (plannedEntities.entities.length > 0) {
		context.append({ type: "entity", entities: plannedEntities.entities });
	}
	return {
		kind: "attempt",
		branch: nextBranch,
		attempt,
		...(nextIntent === undefined ? {} : { intent: nextIntent }),
		observations,
		entities: plannedEntities.entities,
		conflicts: plannedEntities.conflicts,
	};
}

export interface RecordRequest {
	items?: unknown;
	supersede?: unknown;
	retire?: unknown;
}

export interface RecordContext {
	state: AriadneState;
	now: number;
	newId: () => string;
	append: (event: AriadneEventInput) => void;
}

export interface RecordResult {
	created: Fact[];
	entities: Entity[];
	createdEntities: Entity[];
	mergedEntities: Entity[];
	conflicts: EntityConflict[];
	superseded: LifecycleChange[];
	retired: LifecycleChange[];
}

interface PendingFact {
	field: string;
	kind: FactKind;
	text: string;
	status: FactStatus;
	evidence: Evidence[];
	keyId?: string;
	tags?: string[];
	entityRefs?: string[];
	branchId?: string;
	intentId?: string;
}

export function recordIntake(request: RecordRequest, context: RecordContext): RecordResult {
	const { state, now, newId } = context;
	const rawItems = request.items;
	const rawSupersede = request.supersede;
	const rawRetire = request.retire;
	if (rawItems !== undefined && rawItems !== null && !Array.isArray(rawItems)) {
		throw new AriadneError("INVALID_INPUT", "items must be an array.");
	}
	if (rawSupersede !== undefined && rawSupersede !== null && !Array.isArray(rawSupersede)) {
		throw new AriadneError("INVALID_INPUT", "supersede must be an array.");
	}
	if (rawRetire !== undefined && rawRetire !== null && !Array.isArray(rawRetire)) {
		throw new AriadneError("INVALID_INPUT", "retire must be an array.");
	}
	const itemInputs = rawItems ?? [];
	const supersedeInputs = rawSupersede ?? [];
	const retireInputs = rawRetire ?? [];
	if (itemInputs.length === 0 && supersedeInputs.length === 0 && retireInputs.length === 0) {
		throw new AriadneError("INVALID_INPUT", "Pass at least one item, supersede, or retire.");
	}

	const entityInputs: EntityInput[] = [];
	const pendingFacts: PendingFact[] = [];
	for (const [index, rawItem] of itemInputs.entries()) {
		const field = `items[${index}]`;
		if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) {
			throw new AriadneError("INVALID_INPUT", `${field} must be an object.`);
		}
		const item = rawItem as Record<string, unknown>;
		const kind = requiredText(item["kind"], `${field}.kind`);
		if (kind === "entity") {
			const entityValue = item["entity"];
			const fields = parseEntityFields(entityValue, `${field}.entity`);
			const entityRecord = entityValue as Record<string, unknown>;
			const evidence = parseEvidence(entityRecord["evidence"], `${field}.entity.evidence`);
			entityInputs.push({
				type: fields.type,
				key: fields.key,
				identity: fields.identity,
				props: fields.props,
				evidence,
			});
			continue;
		}
		if (kind !== "fact" && kind !== "negative" && kind !== "delta") {
			throw new AriadneError(
				"INVALID_INPUT",
				`${field}.kind must be fact, negative, delta, or entity.`,
			);
		}
		const text = requiredText(item["text"], `${field}.text`);
		const evidence = parseEvidence(item["evidence"], `${field}.evidence`);
		const rawStatus = optionalText(item["status"], `${field}.status`);
		let status: "observed" | "inferred" | "refuted";
		if (rawStatus === "verified") {
			throw new AriadneError(
				"VERIFIED_REJECTED",
				`${field}.status cannot be verified; verified comes only from the Cover verify path.`,
			);
		}
		if (rawStatus !== undefined) {
			if (rawStatus !== "observed" && rawStatus !== "inferred" && rawStatus !== "refuted") {
				throw new AriadneError(
					"STATUS_INVALID",
					`${field}.status must be observed, inferred, or refuted.`,
				);
			}
			status = rawStatus;
		} else if (evidence.length > 0) {
			status = "observed";
		} else {
			throw new AriadneError(
				"INFERRED_REQUIRED",
				`${field} needs evidence or explicit status inferred.`,
			);
		}
		if (evidence.length === 0) {
			if (status === "refuted") {
				throw new AriadneError(
					"REFUTED_REQUIRES_EVIDENCE",
					`${field} status refuted needs evidence.`,
				);
			}
			if (status === "observed") {
				throw new AriadneError(
					"INFERRED_REQUIRED",
					`${field} has no evidence; declare status inferred instead of observed.`,
				);
			}
		}
		const keyId = optionalText(item["keyId"], `${field}.keyId`);
		if (keyId !== undefined) {
			const known =
				state.contract?.covers.some(key => key.id === keyId) === true ||
				state.retiredKeys.includes(keyId);
			if (!known) throw new AriadneError("UNKNOWN_KEY", `Coverage key ${keyId} is not in the contract.`);
		}
		const branchId = optionalText(item["branchId"], `${field}.branchId`);
		if (branchId !== undefined && state.branches[branchId] === undefined) {
			throw new AriadneError("UNKNOWN_BRANCH", `Branch ${branchId} does not exist.`);
		}
		const intentId = optionalText(item["intentId"], `${field}.intentId`);
		if (intentId !== undefined && state.intents[intentId] === undefined) {
			throw new AriadneError("UNKNOWN_INTENT", `Intent ${intentId} does not exist.`);
		}
		const tags = parseNormalizedList(item["tags"], `${field}.tags`, true);
		const entityRefs = parseNormalizedList(item["entityRefs"], `${field}.entityRefs`, false);
		pendingFacts.push({
			field,
			kind,
			text,
			status,
			evidence,
			...(keyId === undefined ? {} : { keyId }),
			...(tags === undefined ? {} : { tags }),
			...(entityRefs === undefined ? {} : { entityRefs }),
			...(branchId === undefined ? {} : { branchId }),
			...(intentId === undefined ? {} : { intentId }),
		});
	}

	const plannedEntities = planEntities(
		state,
		entityInputs,
		{ author: "director", at: now },
		newId,
	);
	const entitiesForRefs = [...state.entities, ...plannedEntities.created];
	for (const pending of pendingFacts) {
		for (const [index, ref] of (pending.entityRefs ?? []).entries()) {
			if (!entitiesForRefs.some(entity => entityRefMatchesEntity(ref, entity))) {
				throw new AriadneError(
					"UNKNOWN_ENTITY",
					`${pending.field}.entityRefs[${index}] ${ref} does not match an existing or same-call Entity.`,
				);
			}
		}
	}

	const created: Fact[] = pendingFacts.map(pending => ({
		id: newId(),
		text: pending.text,
		status: pending.status,
		kind: pending.kind,
		...(pending.keyId === undefined ? {} : { keyId: pending.keyId }),
		...(pending.entityRefs === undefined ? {} : { entityRefs: pending.entityRefs }),
		...(pending.tags === undefined ? {} : { tags: pending.tags }),
		evidence: pending.evidence,
		provenance: {
			author: "director",
			at: now,
			...(pending.branchId === undefined ? {} : { branchId: pending.branchId }),
			...(pending.intentId === undefined ? {} : { intentId: pending.intentId }),
		},
	}));

	const knownIds = recallEntryIds(state);
	for (const fact of created) {
		if (fact.id !== undefined) knownIds.add(fact.id);
	}
	for (const entity of plannedEntities.created) knownIds.add(entity.id);

	const superseded: LifecycleChange[] = [];
	for (const [index, raw] of supersedeInputs.entries()) {
		const field = `supersede[${index}]`;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
			throw new AriadneError("INVALID_INPUT", `${field} must be an object.`);
		}
		const entry = raw as Record<string, unknown>;
		const id = requiredText(entry["id"], `${field}.id`);
		const byId = optionalText(entry["byId"], `${field}.byId`);
		const reason = optionalText(entry["reason"], `${field}.reason`);
		if (byId === undefined && reason === undefined) {
			throw new AriadneError(
				"SUPERSEDE_REQUIRES_BY_OR_REASON",
				`${field} needs at least one of byId or reason.`,
			);
		}
		if (!knownIds.has(id)) {
			throw new AriadneError("UNKNOWN_ENTRY", `${field}.id ${id} does not match a Recall entry.`);
		}
		if (byId !== undefined) {
			if (byId === id) {
				throw new AriadneError("SUPERSEDE_SELF", `${field}.byId cannot reference the same entry.`);
			}
			if (!knownIds.has(byId)) {
				throw new AriadneError("UNKNOWN_ENTRY", `${field}.byId ${byId} does not match a Recall entry.`);
			}
		}
		superseded.push({
			id,
			status: "superseded",
			at: now,
			author: "director",
			...(byId === undefined ? {} : { byId }),
			...(reason === undefined ? {} : { reason }),
		});
	}

	const retired: LifecycleChange[] = [];
	for (const [index, raw] of retireInputs.entries()) {
		const field = `retire[${index}]`;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
			throw new AriadneError("INVALID_INPUT", `${field} must be an object.`);
		}
		const entry = raw as Record<string, unknown>;
		const id = requiredText(entry["id"], `${field}.id`);
		const reason = optionalText(entry["reason"], `${field}.reason`);
		if (reason === undefined) {
			throw new AriadneError("RETIRE_REASON", `${field}.reason must be non-empty.`);
		}
		if (!knownIds.has(id)) {
			throw new AriadneError("UNKNOWN_ENTRY", `${field}.id ${id} does not match a Recall entry.`);
		}
		retired.push({
			id,
			status: "retired",
			at: now,
			author: "director",
			reason,
		});
	}

	const lifecycle = [...superseded, ...retired];
	context.append({
		type: "record",
		facts: created,
		entities: plannedEntities.entities,
		lifecycle,
	});
	return {
		created,
		entities: plannedEntities.entities,
		createdEntities: plannedEntities.created,
		mergedEntities: plannedEntities.merged,
		conflicts: plannedEntities.conflicts,
		superseded,
		retired,
	};
}

export async function verifyIntake(
	branch: Branch,
	request: VerifyRequest,
	context: VerifyContext,
): Promise<VerifyIntakeResult> {
	if (branch.status !== "covered") {
		throw new AriadneError("NOT_COVERED", `Branch ${branch.id} is ${branch.status}, not covered.`);
	}
	if (branch.verified) throw new AriadneError("FROZEN", `Branch ${branch.id} is verified and frozen.`);
	const winner = sortedBranches(context.state()).find(
		item => item.id !== branch.id && item.covers === branch.covers && isVerified(item),
	);
	if (winner !== undefined) {
		throw new AriadneError(
			"KEY_COVERED",
			`Key ${branch.covers} already has a verified cover at ${winner.id}; record a crosscheck instead.`,
		);
	}
	const covering = [...branch.attempts].reverse().find(attempt => attempt.outcome === "covered");
	if (covering === undefined) {
		throw new AriadneError("NOT_COVERED", `Branch ${branch.id} has no covering attempt.`);
	}
	const explicit = parseEvidence(request.evidence, "evidence");
	const all = [...covering.evidence, ...explicit];
	const unique = [...new Map(all.map(item => [`${item.kind}:${item.value}`, item])).values()];
	const maxBytes = context.config.evidenceMaxBytes;
	const result = await context.verify(unique, maxBytes === undefined ? {} : { maxBytes });
	const now = context.now();
	const resolved = result.evidence;
	if (result.oversized !== undefined) {
		const message = `${result.oversized.path} is ${result.oversized.size} bytes; the cap is ${result.oversized.maxBytes}.`;
		context.append({
			type: "note",
			note: {
				at: now,
				kind: "correction",
				text: `EVIDENCE_TOO_LARGE: ${message}`,
				author: "director",
			},
		});
		throw new AriadneError("EVIDENCE_TOO_LARGE", message);
	}
	if (!result.verified) {
		return { kind: "unverified", evidence: resolved };
	}
	const nextBranch: Branch = {
		...branch,
		verified: true,
		updatedAt: now,
		leaseUntil: 0,
		evidence: [...branch.evidence, ...resolved],
	};
	delete nextBranch.claim;
	context.append({ type: "verify", branch: nextBranch });
	const siblings = sortedBranches(context.state()).filter(
		item => item.id !== branch.id && item.covers === branch.covers && isLive(item),
	);
	return { kind: "verified", branch: nextBranch, evidence: resolved, siblings };
}
