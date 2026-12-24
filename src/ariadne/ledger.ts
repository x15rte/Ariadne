import type { AriadneConfig, Autonomy, Tier } from "./config";
import type { AgentLiveness, SessionEntryLike } from "./types";

export const EVENT_CUSTOM_TYPE = "dev.ariadne.event";
export const EVENT_VERSION = 4;

export type BranchRole = "recon" | "explore" | "verify" | "report" | "custom";
export type BranchStatus =
	| "open"
	| "running"
	| "checkpointed"
	| "covered"
	| "refuted"
	| "blocked"
	| "exhausted"
	| "paused"
	| "canceled"
	| "crosscheck";
export type AttemptOutcome =
	| "progress"
	| "covered"
	| "refuted"
	| "blocked"
	| "exhausted"
	| "paused"
	| "canceled"
	| "crosscheck";
export type ReviewVerdict = "thin" | "solid";

export type IntentStatus = "open" | "claimed" | "waiting" | "resolved" | "retired";
export type IntentProvenance = "fact" | "hint" | "director";
export type ObservationStatus = "open" | "promoted" | "retired";
export type CrosscheckAgreement = "agree" | "conflict" | "unknown";

export interface CoverageKey {
	id: string;
	description: string;
	required: boolean;
	evidenceHint?: string;
	minAttempts?: number;
	/** Director-declared parallel bound for this key; 0 means no per-key limit. */
	parallel?: number;
}

export interface Budget {
	maxBranches?: number;
	maxAttemptsPerKey?: number;
	maxWallClockMs?: number;
	maxActiveBranches?: number;
	maxTokens?: number;
	maxCost?: number;
}

const INTEGER_BUDGET_FIELDS = [
	"maxBranches",
	"maxAttemptsPerKey",
	"maxWallClockMs",
	"maxActiveBranches",
	"maxTokens",
] as const;
export const BUDGET_FIELDS = [...INTEGER_BUDGET_FIELDS, "maxCost"] as const;

export interface Contract {
	goal: string;
	covers: CoverageKey[];
	constraints: string[];
	budget?: Budget;
	rev: number;
	at: number;
}

export interface EvidenceAssertion {
	exitCode?: number;
	stdout?: string;
	stderr?: string;
}

export interface EvidenceCheck {
	expect: EvidenceAssertion;
	observed: EvidenceAssertion;
}

export interface Evidence {
	kind: "path" | "command" | "manifest";
	value: string;
	sha256?: string;
	note?: string;
	check?: EvidenceCheck;
}

export const FACT_STATUSES = [
	"observed",
	"inferred",
	"verified",
	"refuted",
	"superseded",
	"retired",
] as const;
export type FactStatus = (typeof FACT_STATUSES)[number];
export const FACT_KINDS = ["fact", "negative", "delta"] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type EntityProps = { [key: string]: JsonValue };

export type EntryAuthor = "worker" | "director";

export type LifecycleStatus = "superseded" | "retired";

/** A Director lifecycle transition stored in the top-level status overlay. */
export interface LifecycleChange {
	id: string;
	status: LifecycleStatus;
	at: number;
	author: "director";
	byId?: string;
	reason?: string;
}

/** Provenance for a reported or Director-recorded Entity; at is the record time. */
export interface EntityProvenance {
	author: EntryAuthor;
	branchId?: string;
	attemptAt?: number;
	intentId?: string;
	at: number;
}

export interface Entity {
	id: string;
	type: string;
	key: string;
	/** Normalized type:key identity used for merge and recall. */
	identity: string;
	props: EntityProps;
	provenance: EntityProvenance;
	evidence?: Evidence[];
}

/** The recorded activity a Fact was produced by; a Fact without it is context, not proof. */
export interface FactProvenance {
	author?: EntryAuthor;
	branchId?: string;
	attemptAt?: number;
	intentId?: string;
	at?: number;
}

export interface Fact {
	/** Stable entry identity; legacy Facts without one receive a deterministic fallback. */
	id?: string;
	text: string;
	status?: FactStatus;
	kind?: FactKind;
	keyId?: string;
	entityRefs?: string[];
	tags?: string[];
	evidence: Evidence[];
	provenance?: FactProvenance;
}

export interface UsageRecord {
	tokens?: number;
	requests?: number;
	durationMs?: number;
	model?: string;
	cost?: number;
}

/** Normalized Entity input carried by a report, kept for duplicate delivery detection. */
export interface EntityInput {
	type: string;
	key: string;
	identity: string;
	props: EntityProps;
	evidence: Evidence[];
}

export interface Attempt {
	at: number;
	angle: string;
	outcome: AttemptOutcome;
	summary: string;
	facts: Fact[];
	evidence: Evidence[];
	candidateIntents: string[];
	/** Entities merged by this Attempt; omitted when the report carried none. */
	entities?: Entity[];
	/** Normalized Entity inputs from this report; omitted when the report carried none. */
	entityInputs?: EntityInput[];
	nextAngle?: string;
	model?: string;
	tier?: Tier;
	review?: ReviewVerdict;
	usage?: UsageRecord;
}

export interface Spawn {
	at: number;
	agentId: string;
	model?: string;
	tier?: Tier;
	usage?: UsageRecord;
	patchPath?: string;
	branchName?: string;
}

export interface ReportDraftFact {
	text: string;
	evidence: string[];
	kind?: FactKind;
	tags?: string[];
	entityRefs?: string[];
}

export interface ReportDraftDebriefItem {
	text: string;
	evidence: string[];
}

export interface ReportDraftDebrief {
	falsifiedClaims: ReportDraftDebriefItem[];
	observedDeltas: ReportDraftDebriefItem[];
}

export interface ReportDraftEntity {
	type: string;
	key: string;
	props: EntityProps;
	evidence?: string[];
}

export interface ReportDraft {
	at: number;
	outcome: AttemptOutcome;
	summary: string;
	evidence: string[];
	facts: ReportDraftFact[];
	candidateIntents: string[];
	debrief?: ReportDraftDebrief;
	entities?: ReportDraftEntity[];
}

export interface Branch {
	id: string;
	role: BranchRole;
	scope: string;
	entryPoints: string[];
	covers: string;
	angle: string;
	tier?: Tier;
	contractRev: number;
	wave?: string;
	isolation?: string;
	parentId?: string;
	status: BranchStatus;
	createdAt: number;
	updatedAt: number;
	leaseUntil: number;
	attempts: Attempt[];
	evidence: Evidence[];
	spawn?: Spawn;
	draft?: ReportDraft;
	disposition?: string;
	verified: boolean;
	pausedReason?: string;
	intentId?: string;
	claim?: Claim;
	checkpoint?: Checkpoint;
	crosscheck?: Crosscheck;
	effortMs?: number;
	checkpointEveryMs?: number;
	cancelReason?: string;
}

export interface Intent {
	id: string;
	key?: string;
	scope: string;
	angle: string;
	provenance: IntentProvenance;
	parentId?: string;
	status: IntentStatus;
	reason?: string;
	revisit?: string;
	createdAt: number;
	updatedAt: number;
	branchId?: string;
}

export interface ObservedItem {
	id: string;
	text: string;
	branchId: string;
	attemptAt: number;
	status: ObservationStatus;
	intentId?: string;
	reason?: string;
}

export interface Claim {
	token: string;
	ownerAgentId?: string;
	acquiredAt: number;
	renewedAt: number;
	expiresAt: number;
	lostAt?: number;
	reason?: string;
}

export interface Checkpoint {
	at: number;
	stage: string;
	stageChangedAt: number;
	evidence: Evidence[];
	facts: Fact[];
	nextStep: string;
}

export interface Crosscheck {
	at: number;
	siblingBranchId?: string;
	agreement: CrosscheckAgreement;
	evidence: Evidence[];
	note?: string;
}

export interface Cancel {
	at: number;
	reason: string;
	agentId?: string;
}

export interface Resume {
	at: number;
	intentId: string;
	fromBranchId: string;
	toBranchId: string;
	checkpointPath?: string;
}

export interface Hint {
	id: string;
	text: string;
	at: number;
	author: "human";
}

export interface Steer {
	at: number;
	branchId: string;
	agentId: string;
	text: string;
	author: "human";
}

export type NoteKind =
	| "correction"
	| "self-operation"
	| "handoff"
	| "chair"
	| "decision";

export interface Note {
	at: number;
	kind: NoteKind;
	text: string;
	author: "director" | "human";
	branchId?: string;
	intentId?: string;
	keyId?: string;
}

export interface NoteReference {
	kind: "branch" | "intent" | "key";
	id: string;
}

export function noteReferences(note: Note): NoteReference[] {
	return [
		...(note.branchId === undefined ? [] : [{ kind: "branch" as const, id: note.branchId }]),
		...(note.intentId === undefined ? [] : [{ kind: "intent" as const, id: note.intentId }]),
		...(note.keyId === undefined ? [] : [{ kind: "key" as const, id: note.keyId }]),
	];
}

export interface RetiredKey {
	key: CoverageKey;
	reason: string;
	at: number;
}

export type SealVerdict = "proven" | "closed_with_gaps" | "incomplete";

export interface SealReceipt {
	verdict: SealVerdict;
	reportPath: string;
	reportHash: string;
	at: number;
}

export interface AriadneState {
	v: 4;
	campaignId: string;
	sessionId: string;
	directorAgentId: string;
	mode: boolean;
	autonomy: Autonomy;
	contract?: Contract;
	contractStartedAt?: number;
	retiredKeys: string[];
	retired: RetiredKey[];
	branches: Record<string, Branch>;
	intents: Record<string, Intent>;
	observations: ObservedItem[];
	entities: Entity[];
	/** Director-recorded top-level facts, negative results, and observed deltas. */
	facts: Fact[];
	/** Top-level status overlay for superseded and retired entries. */
	lifecycle: LifecycleChange[];
	hints: Hint[];
	steers: Steer[];
	notes: Note[];
	chairNote?: string;
	lastReceipt?: SealReceipt;
	seq: number;
	createdAt: number;
	updatedAt: number;
	replayWarnings: string[];
	corruption?: string;
}

export interface EventEnvelope {
	v: 4;
	campaignId: string;
	seq: number;
	at: number;
	sessionId: string;
	directorAgentId: string;
}

export interface ModeEventInput {
	type: "mode";
	mode: boolean;
	autonomy: Autonomy;
}

export interface ContractEventInput {
	type: "contract";
	contract: Contract;
	retired: RetiredKey[];
}

export interface OpenEventInput {
	type: "open";
	branch: Branch;
	intent?: Intent;
}

export interface SpawnEventInput {
	type: "spawn";
	branch: Branch;
}

export interface AttemptEventInput {
	type: "attempt";
	branch: Branch;
	intent?: Intent;
}

export interface ObservationEventInput {
	type: "observation";
	observations: ObservedItem[];
}

export interface EntityEventInput {
	type: "entity";
	entities: Entity[];
}

export interface RecordEventInput {
	type: "record";
	facts: Fact[];
	entities: Entity[];
	lifecycle: LifecycleChange[];
}

export interface VerifyEventInput {
	type: "verify";
	branch: Branch;
}

export interface HintEventInput {
	type: "hint";
	hint: Hint;
}

export interface SteerEventInput {
	type: "steer";
	steer: Steer;
}

export interface NoteEventInput {
	type: "note";
	note: Note;
}

export interface ReceiptEventInput {
	type: "receipt";
	receipt: SealReceipt;
}

export interface IntentEventInput {
	type: "intent";
	intent: Intent;
}

export interface ClaimEventInput {
	type: "claim";
	intent?: Intent;
	branch: Branch;
	claim: Claim;
}

export interface CheckpointEventInput {
	type: "checkpoint";
	intent?: Intent;
	branch: Branch;
	checkpoint: Checkpoint;
}

export interface CrosscheckEventInput {
	type: "crosscheck";
	intent?: Intent;
	branch: Branch;
	crosscheck: Crosscheck;
}

export interface CancelEventInput {
	type: "cancel";
	intent?: Intent;
	branch: Branch;
	cancel: Cancel;
}

export interface ResumeEventInput {
	type: "resume";
	intent: Intent;
	branch: Branch;
	resume: Resume;
}

export type AriadneEventInput =
	| ModeEventInput
	| ContractEventInput
	| OpenEventInput
	| SpawnEventInput
	| AttemptEventInput
	| ObservationEventInput
	| EntityEventInput
	| RecordEventInput
	| VerifyEventInput
	| HintEventInput
	| SteerEventInput
	| NoteEventInput
	| ReceiptEventInput
	| IntentEventInput
	| ClaimEventInput
	| CheckpointEventInput
	| CrosscheckEventInput
	| CancelEventInput
	| ResumeEventInput;

export type AriadneEvent =
	| (ModeEventInput & EventEnvelope)
	| (ContractEventInput & EventEnvelope)
	| (OpenEventInput & EventEnvelope)
	| (SpawnEventInput & EventEnvelope)
	| (AttemptEventInput & EventEnvelope)
	| (ObservationEventInput & EventEnvelope)
	| (EntityEventInput & EventEnvelope)
	| (RecordEventInput & EventEnvelope)
	| (VerifyEventInput & EventEnvelope)
	| (HintEventInput & EventEnvelope)
	| (SteerEventInput & EventEnvelope)
	| (NoteEventInput & EventEnvelope)
	| (ReceiptEventInput & EventEnvelope)
	| (IntentEventInput & EventEnvelope)
	| (ClaimEventInput & EventEnvelope)
	| (CheckpointEventInput & EventEnvelope)
	| (CrosscheckEventInput & EventEnvelope)
	| (CancelEventInput & EventEnvelope)
	| (ResumeEventInput & EventEnvelope);

export interface InitialStateInput {
	campaignId: string;
	sessionId: string;
	directorAgentId: string;
	autonomy: Autonomy;
	now: number;
}

export class AriadneError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "AriadneError";
		this.code = code;
	}
}

export function initialState(input: InitialStateInput): AriadneState {
	return {
		v: EVENT_VERSION,
		campaignId: input.campaignId,
		sessionId: input.sessionId,
		directorAgentId: input.directorAgentId,
		mode: false,
		autonomy: input.autonomy,
		retiredKeys: [],
		retired: [],
		branches: {},
		intents: {},
		observations: [],
		entities: [],
		facts: [],
		lifecycle: [],
		hints: [],
		steers: [],
		notes: [],
		seq: 0,
		createdAt: input.now,
		updatedAt: input.now,
		replayWarnings: [],
	};
}

export function legacyFactId(branchId: string, attemptPosition: number, factPosition: number): string {
	return `legacy-fact:${branchId}:${attemptPosition}:${factPosition}`;
}

/** Normalize one Fact in memory without changing the stored Ledger event. */
export function normalizeFact(fact: Fact, fallbackId: string, defaultKeyId: string | undefined): Fact {
	const { id: rawId, status: rawStatus, keyId: rawKeyId, ...rest } = fact;
	const id = rawId !== undefined && rawId !== "" ? rawId : fallbackId;
	const status: FactStatus = rawStatus ?? "observed";
	const keyId = rawKeyId !== undefined && rawKeyId !== "" ? rawKeyId : defaultKeyId;
	if (id === rawId && status === rawStatus && keyId === rawKeyId) return fact;
	return {
		...rest,
		id,
		status,
		...(keyId === undefined ? {} : { keyId }),
	};
}

/**
 * Normalize every Fact on a Branch in memory. Attempt positions and fact
 * positions seed deterministic fallback ids; checkpoint Facts reuse the id of
 * the matching Attempt Fact so Recall does not count one fact twice.
 */
export function normalizeBranchFacts(branch: Branch): Branch {
	const defaultKeyId = branch.covers === "" ? undefined : branch.covers;
	const attempts = branch.attempts.map((attempt, attemptPosition) => {
		const facts = attempt.facts.map((fact, factPosition) =>
			normalizeFact(
				fact,
				legacyFactId(branch.id, attemptPosition, factPosition),
				defaultKeyId,
			),
		);
		return facts.every((fact, position) => fact === attempt.facts[position])
			? attempt
			: { ...attempt, facts };
	});
	let checkpoint = branch.checkpoint;
	if (checkpoint !== undefined) {
		const current = checkpoint;
		let sourcePosition = -1;
		for (let position = attempts.length - 1; position >= 0; position -= 1) {
			if (attempts[position]?.at === current.at) {
				sourcePosition = position;
				break;
			}
		}
		const fallbackPosition = sourcePosition >= 0 ? sourcePosition : attempts.length;
		const sourceFacts = sourcePosition >= 0 ? attempts[sourcePosition]?.facts : undefined;
		const facts = current.facts.map((fact, factPosition) => {
			const sourceFact = sourceFacts?.[factPosition];
			const matches =
				sourceFact !== undefined &&
				sourceFact.text === fact.text &&
				JSON.stringify(sourceFact.evidence) === JSON.stringify(fact.evidence);
			const fallbackId =
				matches && sourceFact?.id !== undefined
					? sourceFact.id
					: legacyFactId(branch.id, fallbackPosition, factPosition);
			return normalizeFact(fact, fallbackId, defaultKeyId);
		});
		if (!facts.every((fact, position) => fact === current.facts[position])) {
			checkpoint = { ...current, facts };
		}
	}
	const unchangedAttempts = attempts.every((attempt, position) => attempt === branch.attempts[position]);
	if (unchangedAttempts && checkpoint === branch.checkpoint) return branch;
	return {
		...branch,
		attempts,
		...(checkpoint === undefined ? {} : { checkpoint }),
	};
}

export function apply(state: AriadneState, event: AriadneEvent): AriadneState {
	const next: AriadneState = {
		...state,
		v: EVENT_VERSION,
		campaignId: event.campaignId,
		sessionId: event.sessionId === "" ? state.sessionId : event.sessionId,
		directorAgentId: event.directorAgentId === "" ? state.directorAgentId : event.directorAgentId,
		seq: event.seq,
		updatedAt: event.at,
	};

	function upsertIntent(intent: Intent | undefined): Record<string, Intent> {
		if (intent === undefined) return state.intents;
		return { ...state.intents, [intent.id]: intent };
	}

	function putBranch(base: AriadneState, branch: Branch): Record<string, Branch> {
		return { ...base.branches, [branch.id]: normalizeBranchFacts(branch) };
	}

	function upsertBranch(intent: Intent | undefined, branch: Branch): AriadneState {
		return {
			...next,
			intents: upsertIntent(intent),
			branches: putBranch(state, branch),
		};
	}

	function upsertObservations(items: readonly ObservedItem[]): ObservedItem[] {
		let merged = state.observations;
		for (const item of items) {
			const index = merged.findIndex(existing => existing.id === item.id);
			merged =
				index === -1
					? [...merged, item]
					: merged.map((existing, position) => (position === index ? item : existing));
		}
		return merged;
	}

	function upsertEntities(items: readonly Entity[]): Entity[] {
		let merged = state.entities;
		for (const item of items) {
			const index = merged.findIndex(
				existing => existing.id === item.id || existing.identity === item.identity,
			);
			merged =
				index === -1
					? [...merged, item]
					: merged.map((existing, position) => (position === index ? item : existing));
		}
		return merged;
	}

	switch (event.type) {
		case "mode":
			return { ...next, mode: event.mode, autonomy: event.autonomy };
		case "contract": {
			const known = new Set(state.retiredKeys);
			const retired = [...state.retired];
			for (const item of event.retired) {
				if (!known.has(item.key.id)) {
					known.add(item.key.id);
					retired.push(item);
				}
			}
			return {
				...next,
				contract: event.contract,
				contractStartedAt: state.contractStartedAt ?? event.contract.at,
				retired,
				retiredKeys: [...known],
			};
		}
		case "open":
			return upsertBranch(event.intent, event.branch);
		case "attempt": {
			const intents: Record<string, Intent> = {
				...state.intents,
				...(event.intent === undefined ? {} : { [event.intent.id]: event.intent }),
			};
			const branch = event.branch;
			if (!isLive(branch) && branch.intentId !== undefined) {
				const intent = intents[branch.intentId];
				if (intent !== undefined && (intent.status === "claimed" || intent.status === "open")) {
					intents[branch.intentId] = {
						...intent,
						status: "resolved",
						updatedAt: event.at,
						branchId: branch.id,
					};
				}
			}
			return { ...next, intents, branches: putBranch(state, branch) };
		}
		case "spawn":
		case "verify":
			return { ...next, branches: putBranch(state, event.branch) };
		case "observation":
			return { ...next, observations: upsertObservations(event.observations) };
		case "entity":
			return { ...next, entities: upsertEntities(event.entities) };
		case "record": {
			let recorded = state.facts;
			for (const fact of event.facts) {
				const index = recorded.findIndex(existing => existing.id === fact.id);
				recorded =
					index === -1
						? [...recorded, fact]
						: recorded.map((existing, position) => (position === index ? fact : existing));
			}
			return {
				...next,
				facts: recorded,
				entities: upsertEntities(event.entities),
				lifecycle: [...state.lifecycle, ...event.lifecycle],
			};
		}
		case "intent":
			return { ...next, intents: upsertIntent(event.intent) };
		case "claim":
			return upsertBranch(event.intent, { ...event.branch, claim: event.claim });
		case "checkpoint":
			return upsertBranch(event.intent, { ...event.branch, checkpoint: event.checkpoint });
		case "crosscheck":
			return upsertBranch(event.intent, { ...event.branch, crosscheck: event.crosscheck });
		case "cancel": {
			const branch: Branch = {
				...event.branch,
				status: "canceled",
				leaseUntil: 0,
				cancelReason: event.cancel.reason,
			};
			delete branch.claim;
			return upsertBranch(event.intent, branch);
		}
		case "resume":
			return upsertBranch(event.intent, {
				...event.branch,
				intentId: event.branch.intentId ?? event.resume.intentId,
				parentId: event.branch.parentId ?? event.resume.fromBranchId,
			});
		case "hint":
			return { ...next, hints: [...state.hints, event.hint] };
		case "steer":
			return { ...next, steers: [...state.steers, event.steer] };
		case "note":
			return {
				...next,
				notes: [...state.notes, event.note],
				...(event.note.kind === "chair" ? { chairNote: event.note.text } : {}),
			};
		case "receipt":
			return { ...next, lastReceipt: event.receipt };
	}
}

export function isLive(branch: Branch): boolean {
	return (
		branch.status === "open" ||
		branch.status === "running" ||
		branch.status === "checkpointed"
	);
}

export function isTerminal(branch: Branch): boolean {
	return !isLive(branch);
}

export function isVerified(branch: Branch): boolean {
	return branch.status === "covered" && branch.verified;
}

/** A claim's lease ends after staleAfterMs; 0 means it never expires on its own. */
export function claimExpiry(now: number, staleAfterMs: number | undefined): number {
	return staleAfterMs === undefined ? 0 : now + staleAfterMs;
}

export function newClaim(
	token: string,
	now: number,
	staleAfterMs: number | undefined,
	ownerAgentId?: string,
): Claim {
	return {
		token,
		...(ownerAgentId === undefined ? {} : { ownerAgentId }),
		acquiredAt: now,
		renewedAt: now,
		expiresAt: claimExpiry(now, staleAfterMs),
	};
}

export function renewClaim(
	claim: Claim,
	now: number,
	staleAfterMs: number | undefined,
	ownerAgentId?: string,
): Claim {
	const { lostAt: _lostAt, reason: _reason, ...rest } = claim;
	return {
		...rest,
		...(ownerAgentId === undefined ? {} : { ownerAgentId }),
		renewedAt: now,
		expiresAt: claimExpiry(now, staleAfterMs),
	};
}

export function isClaimExpired(claim: Claim, now: number): boolean {
	return claim.expiresAt > 0 && now > claim.expiresAt;
}

export function lostClaim(claim: Claim, now: number, reason: string): Claim {
	return { ...claim, expiresAt: 0, lostAt: now, reason };
}

export interface ReplayOptions {
	sessionId: string;
	directorAgentId: string;
	autonomy: Autonomy;
	now: number;
	agents?: readonly AgentLiveness[];
}

export interface ReplayResult {
	state: AriadneState;
	warnings: string[];
	corruption?: string;
	/** True when validated Ledger events on the branch include entering Ariadne mode. */
	entered: boolean;
}

const READABLE_VERSIONS: Record<number, true> = {
	1: true,
	2: true,
	3: true,
	[EVENT_VERSION]: true,
};

const EVENT_TYPES: Record<string, true> = {
	mode: true,
	contract: true,
	open: true,
	spawn: true,
	attempt: true,
	observation: true,
	entity: true,
	record: true,
	verify: true,
	hint: true,
	steer: true,
	note: true,
	receipt: true,
	intent: true,
	claim: true,
	checkpoint: true,
	crosscheck: true,
	cancel: true,
	resume: true,
};

function objectRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function isBranchRecord(value: unknown): boolean {
	const branch = objectRecord(value);
	return (
		branch !== undefined &&
		typeof branch["id"] === "string" &&
		typeof branch["status"] === "string" &&
		Array.isArray(branch["attempts"]) &&
		Array.isArray(branch["evidence"])
	);
}

function isIntentRecord(value: unknown): boolean {
	const intent = objectRecord(value);
	if (intent === undefined) return false;
	if (
		typeof intent["id"] !== "string" ||
		typeof intent["scope"] !== "string" ||
		typeof intent["provenance"] !== "string" ||
		typeof intent["status"] !== "string" ||
		typeof intent["createdAt"] !== "number" ||
		typeof intent["updatedAt"] !== "number"
	) {
		return false;
	}
	if (intent["key"] !== undefined && typeof intent["key"] !== "string") return false;
	if (intent["angle"] !== undefined && typeof intent["angle"] !== "string") return false;
	if (intent["branchId"] !== undefined && typeof intent["branchId"] !== "string") return false;
	return true;
}

function isObservationRecord(value: unknown): boolean {
	const item = objectRecord(value);
	if (item === undefined) return false;
	return (
		typeof item["id"] === "string" &&
		typeof item["text"] === "string" &&
		typeof item["branchId"] === "string" &&
		typeof item["attemptAt"] === "number" &&
		typeof item["status"] === "string"
	);
}

function isClaimRecord(value: unknown): boolean {
	const claim = objectRecord(value);
	return (
		claim !== undefined &&
		typeof claim["token"] === "string" &&
		typeof claim["acquiredAt"] === "number" &&
		typeof claim["renewedAt"] === "number" &&
		typeof claim["expiresAt"] === "number"
	);
}

function isCheckpointRecord(value: unknown): boolean {
	const checkpoint = objectRecord(value);
	return (
		checkpoint !== undefined &&
		typeof checkpoint["at"] === "number" &&
		typeof checkpoint["stage"] === "string" &&
		typeof checkpoint["stageChangedAt"] === "number" &&
		Array.isArray(checkpoint["evidence"]) &&
		Array.isArray(checkpoint["facts"]) &&
		typeof checkpoint["nextStep"] === "string"
	);
}

function isCrosscheckRecord(value: unknown): boolean {
	const crosscheck = objectRecord(value);
	if (crosscheck === undefined || typeof crosscheck["at"] !== "number" || !Array.isArray(crosscheck["evidence"])) {
		return false;
	}
	const agreement = crosscheck["agreement"];
	return agreement === "agree" || agreement === "conflict" || agreement === "unknown";
}

function isCancelRecord(value: unknown): boolean {
	const cancel = objectRecord(value);
	return cancel !== undefined && typeof cancel["at"] === "number" && typeof cancel["reason"] === "string";
}

function isEntityRecord(value: unknown): boolean {
	const entity = objectRecord(value);
	if (entity === undefined) return false;
	if (
		typeof entity["id"] !== "string" ||
		entity["id"] === "" ||
		typeof entity["type"] !== "string" ||
		entity["type"] === "" ||
		typeof entity["key"] !== "string" ||
		entity["key"] === "" ||
		typeof entity["identity"] !== "string" ||
		entity["identity"] === ""
	) {
		return false;
	}
	const props = objectRecord(entity["props"]);
	if (props === undefined) return false;
	const provenance = objectRecord(entity["provenance"]);
	if (provenance === undefined || typeof provenance["at"] !== "number") return false;
	const author = provenance["author"];
	if (author !== "worker" && author !== "director") return false;
	if (provenance["branchId"] !== undefined && typeof provenance["branchId"] !== "string") return false;
	if (provenance["attemptAt"] !== undefined && typeof provenance["attemptAt"] !== "number") return false;
	if (provenance["intentId"] !== undefined && typeof provenance["intentId"] !== "string") return false;
	return entity["evidence"] === undefined || Array.isArray(entity["evidence"]);
}

function isFactProvenanceRecord(value: unknown): boolean {
	const provenance = objectRecord(value);
	if (provenance === undefined) return false;
	if (
		provenance["author"] !== undefined &&
		provenance["author"] !== "worker" &&
		provenance["author"] !== "director"
	) {
		return false;
	}
	if (provenance["branchId"] !== undefined && typeof provenance["branchId"] !== "string") return false;
	if (provenance["attemptAt"] !== undefined && typeof provenance["attemptAt"] !== "number") return false;
	if (provenance["intentId"] !== undefined && typeof provenance["intentId"] !== "string") return false;
	if (provenance["at"] !== undefined && typeof provenance["at"] !== "number") return false;
	return true;
}

function isFactRecord(value: unknown): boolean {
	const fact = objectRecord(value);
	if (fact === undefined) return false;
	if (
		typeof fact["id"] !== "string" ||
		fact["id"] === "" ||
		typeof fact["text"] !== "string" ||
		!Array.isArray(fact["evidence"])
	) {
		return false;
	}
	if (fact["status"] !== undefined && typeof fact["status"] !== "string") return false;
	if (fact["kind"] !== undefined && typeof fact["kind"] !== "string") return false;
	if (fact["keyId"] !== undefined && (typeof fact["keyId"] !== "string" || fact["keyId"] === "")) {
		return false;
	}
	if (
		fact["entityRefs"] !== undefined &&
		(!Array.isArray(fact["entityRefs"]) ||
			!fact["entityRefs"].every(item => typeof item === "string"))
	) {
		return false;
	}
	if (
		fact["tags"] !== undefined &&
		(!Array.isArray(fact["tags"]) || !fact["tags"].every(item => typeof item === "string"))
	) {
		return false;
	}
	if (fact["provenance"] !== undefined && !isFactProvenanceRecord(fact["provenance"])) return false;
	return true;
}

function isLifecycleRecord(value: unknown): boolean {
	const change = objectRecord(value);
	if (change === undefined) return false;
	if (
		typeof change["id"] !== "string" ||
		change["id"] === "" ||
		typeof change["at"] !== "number" ||
		change["author"] !== "director"
	) {
		return false;
	}
	if (change["byId"] !== undefined && (typeof change["byId"] !== "string" || change["byId"] === "")) {
		return false;
	}
	if (change["reason"] !== undefined && typeof change["reason"] !== "string") return false;
	if (change["status"] === "retired") {
		return typeof change["reason"] === "string" && change["reason"].trim() !== "";
	}
	if (change["status"] === "superseded") {
		const byId = typeof change["byId"] === "string" && change["byId"] !== "";
		const reason = typeof change["reason"] === "string" && change["reason"].trim() !== "";
		return byId || reason;
	}
	return false;
}

function isResumeRecord(value: unknown): boolean {
	const resume = objectRecord(value);
	return (
		resume !== undefined &&
		typeof resume["at"] === "number" &&
		typeof resume["intentId"] === "string" &&
		typeof resume["fromBranchId"] === "string" &&
		typeof resume["toBranchId"] === "string"
	);
}

const BRANCH_EVENT_TYPES: Record<string, true> = {
	open: true,
	spawn: true,
	attempt: true,
	verify: true,
	claim: true,
	checkpoint: true,
	crosscheck: true,
	cancel: true,
	resume: true,
};

function eventBranchId(event: AriadneEvent): string | undefined {
	switch (event.type) {
		case "open":
		case "spawn":
		case "attempt":
		case "verify":
		case "claim":
		case "checkpoint":
		case "crosscheck":
		case "cancel":
		case "resume":
			return event.branch.id;
		default:
			return undefined;
	}
}

/** A v1/v2 Branch record may still carry the retired `active` status. */
interface LegacyBranch extends Omit<Branch, "status"> {
	status: BranchStatus | "active";
}

function legacyActiveStatus(
	branch: Omit<Branch, "status">,
	agents: readonly AgentLiveness[] | undefined,
): BranchStatus {
	const last = branch.attempts.at(-1);
	if (last !== undefined && (last.outcome === "progress" || last.outcome === "paused")) return "checkpointed";
	if (agents !== undefined) {
		const agentId = branch.spawn?.agentId;
		if (agentId !== undefined) {
			const agent = agents.find(item => item.id === agentId);
			if (agent !== undefined && agent.status === "running" && agent.running !== false) return "running";
		}
	}
	return "checkpointed";
}

function syntheticIntent(branch: Branch): Intent {
	return {
		id: `legacy-${branch.id}`,
		key: branch.covers,
		scope: branch.scope,
		angle: branch.angle,
		provenance: "director",
		status: isLive(branch) ? "claimed" : "resolved",
		createdAt: branch.createdAt,
		updatedAt: branch.updatedAt,
		branchId: branch.id,
	};
}

function migrateLegacyState(
	state: AriadneState,
	branchIds: ReadonlySet<string>,
	agents: readonly AgentLiveness[] | undefined,
): AriadneState {
	let branches = state.branches;
	let intents = state.intents;
	for (const id of branchIds) {
		const existing = branches[id];
		if (existing === undefined) continue;
		const legacy: LegacyBranch = existing;
		const status = legacy.status === "active" ? legacyActiveStatus(legacy, agents) : legacy.status;
		const migrated: Branch = { ...existing, status };
		if (migrated.intentId === undefined) {
			const intent = syntheticIntent(migrated);
			migrated.intentId = intent.id;
			intents = { ...intents, [intent.id]: intent };
		}
		branches = { ...branches, [id]: migrated };
	}
	return { ...state, branches, intents };
}

function isEvent(value: unknown): value is AriadneEvent {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	if (record["v"] !== EVENT_VERSION) return false;
	if (typeof record["campaignId"] !== "string" || record["campaignId"] === "") return false;
	if (typeof record["seq"] !== "number" || !Number.isInteger(record["seq"]) || record["seq"] <= 0) return false;
	if (typeof record["at"] !== "number") return false;
	const type = record["type"];
	if (typeof type !== "string" || EVENT_TYPES[type] !== true) return false;
	if (typeof record["sessionId"] !== "string" || typeof record["directorAgentId"] !== "string") return false;
	if (BRANCH_EVENT_TYPES[type] === true && !isBranchRecord(record["branch"])) return false;
	if ((type === "intent" || type === "resume") && !isIntentRecord(record["intent"])) return false;
	if (record["intent"] !== undefined && !isIntentRecord(record["intent"])) return false;
	if (type === "claim" && !isClaimRecord(record["claim"])) return false;
	if (type === "observation") {
		const items = record["observations"];
		if (!Array.isArray(items)) return false;
		for (const item of items) {
			if (!isObservationRecord(item)) return false;
		}
	}
	if (type === "entity") {
		const items = record["entities"];
		if (!Array.isArray(items) || items.length === 0) return false;
		for (const item of items) {
			if (!isEntityRecord(item)) return false;
		}
	}
	if (type === "record") {
		const facts = record["facts"];
		const entities = record["entities"];
		const lifecycle = record["lifecycle"];
		if (!Array.isArray(facts) || !Array.isArray(entities) || !Array.isArray(lifecycle)) return false;
		for (const item of facts) {
			if (!isFactRecord(item)) return false;
		}
		for (const item of entities) {
			if (!isEntityRecord(item)) return false;
		}
		for (const item of lifecycle) {
			if (!isLifecycleRecord(item)) return false;
		}
	}
	if (type === "checkpoint" && !isCheckpointRecord(record["checkpoint"])) return false;
	if (type === "crosscheck" && !isCrosscheckRecord(record["crosscheck"])) return false;
	if (type === "cancel" && !isCancelRecord(record["cancel"])) return false;
	if (type === "resume" && !isResumeRecord(record["resume"])) return false;
	if (type === "receipt") {
		const receipt =
			typeof record["receipt"] === "object" && record["receipt"] !== null
				? (record["receipt"] as Record<string, unknown>)
				: undefined;
		if (
			receipt === undefined ||
			typeof receipt["verdict"] !== "string" ||
			typeof receipt["reportPath"] !== "string" ||
			typeof receipt["reportHash"] !== "string" ||
			typeof receipt["at"] !== "number"
		) {
			return false;
		}
	}
	if (type === "steer") {
		const steer =
			typeof record["steer"] === "object" && record["steer"] !== null
				? (record["steer"] as Record<string, unknown>)
				: undefined;
		if (
			steer === undefined ||
			typeof steer["branchId"] !== "string" ||
			typeof steer["agentId"] !== "string" ||
			typeof steer["text"] !== "string" ||
			typeof steer["at"] !== "number"
		) {
			return false;
		}
	}
	return true;
}

export function replayEvents(entries: readonly SessionEntryLike[], options: ReplayOptions): ReplayResult {
	const warnings: string[] = [];
	const valid: AriadneEvent[] = [];
	const legacyEvents: { event: AriadneEvent; version: number }[] = [];
	for (const entry of entries) {
		if (entry.customType !== EVENT_CUSTOM_TYPE) continue;
		const data = entry.data;
		if (typeof data !== "object" || data === null || Array.isArray(data)) {
			warnings.push("Skipped a non-object Ariadne entry.");
			continue;
		}
		const record = data as Record<string, unknown>;
		const version = record["v"];
		if (typeof version !== "number" || READABLE_VERSIONS[version] !== true) {
			warnings.push(`Skipped event version ${String(version)}.`);
			continue;
		}
		const type = record["type"];
		if (typeof type !== "string" || EVENT_TYPES[type] !== true) {
			warnings.push(`Skipped unknown event type ${String(type)}.`);
			continue;
		}
		const candidate = version === EVENT_VERSION ? record : { ...record, v: EVENT_VERSION };
		if (!isEvent(candidate)) {
			warnings.push("Skipped a malformed Ariadne event.");
			continue;
		}
		if (version !== EVENT_VERSION) {
			legacyEvents.push({ event: candidate, version });
		}
		valid.push(candidate);
	}

	const entered = valid.some(event => event.type === "mode" && event.mode === true);

	if (valid.length === 0) {
		return {
			state: initialState({
				campaignId: "",
				sessionId: options.sessionId,
				directorAgentId: options.directorAgentId,
				autonomy: options.autonomy,
				now: options.now,
			}),
			warnings,
			entered: false,
		};
	}

	const campaignId = valid[valid.length - 1]?.campaignId ?? "";
	const campaignEvents = valid.filter(event => event.campaignId === campaignId);
	const legacyBranchIds = new Set<string>();
	for (const { event, version } of legacyEvents) {
		if (event.campaignId !== campaignId || version >= 3) continue;
		const branchId = eventBranchId(event);
		if (branchId !== undefined) legacyBranchIds.add(branchId);
	}
	const ordered = campaignEvents
		.map((event, index) => ({ event, index }))
		.sort((a, b) => a.event.seq - b.event.seq || a.index - b.index);

	const bySeq = new Map<number, AriadneEvent>();
	let corruption: string | undefined;
	const accepted: AriadneEvent[] = [];
	for (const { event } of ordered) {
		const previous = bySeq.get(event.seq);
		if (previous !== undefined) {
			if (JSON.stringify(previous) !== JSON.stringify(event)) {
				corruption = `Conflicting events at seq ${event.seq}.`;
				warnings.push(corruption);
			}
			continue;
		}
		bySeq.set(event.seq, event);
		accepted.push(event);
	}

	let state = initialState({
		campaignId,
		sessionId: options.sessionId,
		directorAgentId: options.directorAgentId,
		autonomy: options.autonomy,
		now: accepted[0]?.at ?? options.now,
	});
	for (const event of accepted) {
		try {
			state = apply(state, event);
		} catch {
			corruption = `Malformed event at seq ${event.seq}.`;
		}
	}
	if (legacyBranchIds.size > 0) {
		state = migrateLegacyState(state, legacyBranchIds, options.agents);
	}
	state = {
		...state,
		sessionId: options.sessionId,
		directorAgentId: options.directorAgentId === "" ? state.directorAgentId : options.directorAgentId,
		replayWarnings: warnings,
		...(corruption === undefined ? {} : { corruption }),
	};
	return { state, warnings, entered, ...(corruption === undefined ? {} : { corruption }) };
}

export interface ContractDraft {
	goal: string;
	covers: CoverageKey[];
	constraints?: string[];
	budget?: Budget;
	revise?: boolean;
	reason?: string;
}

export interface ContractResult {
	contract: Contract;
	retired: RetiredKey[];
}

const KEY_ID = /^[a-z][a-z0-9._-]{0,63}$/;

function requireText(value: unknown, code: string, field: string): string {
	if (typeof value !== "string" || value.trim() === "") throw new AriadneError(code, `${field} must be non-empty.`);
	return value.trim();
}

function validateKey(key: CoverageKey, index: number): CoverageKey {
	const id = requireText(key.id, "KEY_ID_INVALID", `covers[${index}].id`);
	if (!KEY_ID.test(id)) throw new AriadneError("KEY_ID_INVALID", `Invalid coverage key id: ${id}`);
	const description = requireText(key.description, "KEY_DESCRIPTION", `covers[${index}].description`);
	const evidenceHint =
		key.evidenceHint === undefined
			? undefined
			: requireText(key.evidenceHint, "EVIDENCE_HINT_INVALID", `covers[${index}].evidenceHint`);
	if (key.minAttempts !== undefined && (!Number.isInteger(key.minAttempts) || key.minAttempts <= 0)) {
		throw new AriadneError("MIN_ATTEMPTS_INVALID", `covers[${index}].minAttempts must be a positive integer.`);
	}
	if (key.parallel !== undefined && (!Number.isInteger(key.parallel) || key.parallel < 0)) {
		throw new AriadneError("PARALLEL_INVALID", `covers[${index}].parallel must be a non-negative integer.`);
	}
	return {
		id,
		description,
		required: key.required,
		...(evidenceHint === undefined ? {} : { evidenceHint }),
		...(key.minAttempts === undefined ? {} : { minAttempts: key.minAttempts }),
		...(key.parallel === undefined ? {} : { parallel: key.parallel }),
	};
}

function validateBudget(budget: Budget | undefined): Budget | undefined {
	if (budget === undefined) return undefined;
	if (typeof budget !== "object" || budget === null || Array.isArray(budget)) {
		throw new AriadneError("BUDGET_INVALID", "budget must be an object.");
	}
	const result: Budget = {};
	for (const field of INTEGER_BUDGET_FIELDS) {
		const value = budget[field];
		if (value === undefined) continue;
		if (!Number.isInteger(value) || value <= 0) {
			throw new AriadneError("BUDGET_INVALID", `budget.${field} must be a positive integer.`);
		}
		result[field] = value;
	}
	if (budget.maxCost !== undefined) {
		if (typeof budget.maxCost !== "number" || !Number.isFinite(budget.maxCost) || budget.maxCost <= 0) {
			throw new AriadneError("BUDGET_INVALID", "budget.maxCost must be a positive finite number.");
		}
		result.maxCost = budget.maxCost;
	}
	return result;
}

function validateConstraints(constraints: unknown): string[] {
	if (constraints === undefined) return [];
	if (!Array.isArray(constraints)) throw new AriadneError("CONSTRAINTS_INVALID", "constraints must be an array.");
	return constraints.map((item, index) =>
		requireText(item, "CONSTRAINT_EMPTY", `constraints[${index}]`),
	);
}

function budgetDecrease(oldBudget: Budget | undefined, nextBudget: Budget | undefined): boolean {
	for (const field of BUDGET_FIELDS) {
		const oldValue = oldBudget?.[field];
		const nextValue = nextBudget?.[field];
		if (nextValue === undefined) continue;
		if (oldValue === undefined || nextValue < oldValue) return true;
	}
	return false;
}

export function hasLiveBranch(state: AriadneState, keyId: string): boolean {
	return Object.values(state.branches).some(branch => branch.covers === keyId && isLive(branch));
}

export function hasVerifiedCover(state: AriadneState, keyId: string): boolean {
	return Object.values(state.branches).some(branch => branch.covers === keyId && isVerified(branch));
}

export function hasUnverifiedCover(state: AriadneState, keyId: string): boolean {
	return Object.values(state.branches).some(
		branch => branch.covers === keyId && branch.status === "covered" && !branch.verified,
	);
}

export function validateContract(
	state: AriadneState,
	draft: ContractDraft,
	now: number,
	hasRunningWorker: boolean,
): ContractResult {
	const goal = requireText(draft.goal, "GOAL_EMPTY", "goal");
	if (!Array.isArray(draft.covers) || draft.covers.length === 0) {
		throw new AriadneError("NO_KEYS", "A contract needs at least one coverage key.");
	}
	const covers = draft.covers.map(validateKey);
	const ids = new Set<string>();
	for (const key of covers) {
		if (ids.has(key.id)) throw new AriadneError("KEY_DUPLICATE", `Duplicate coverage key: ${key.id}`);
		ids.add(key.id);
	}
	if (!covers.some(key => key.required)) throw new AriadneError("NO_REQUIRED", "At least one key must be required.");
	const budget = validateBudget(draft.budget);

	if (state.contract === undefined) {
		if (draft.revise === true) throw new AriadneError("CONTRACT_MISSING", "No contract exists to revise.");
		return {
			contract: {
				goal,
				covers,
				constraints: validateConstraints(draft.constraints),
				...(budget === undefined ? {} : { budget }),
				rev: 1,
				at: now,
			},
			retired: [],
		};
	}

	if (draft.revise !== true) {
		throw new AriadneError("CONTRACT_REVISION_REQUIRED", "Pass revise: true to change an existing contract.");
	}
	if (goal !== state.contract.goal) {
		throw new AriadneError("GOAL_IMMUTABLE", "The goal is immutable within a campaign; start a new session.");
	}

	const retiredIds = new Set(state.retiredKeys);
	let destructive = false;
	const oldById = new Map(state.contract.covers.map(key => [key.id, key]));
	for (const key of covers) {
		if (retiredIds.has(key.id)) throw new AriadneError("KEY_RETIRED", `Coverage key ${key.id} is retired.`);
		const old = oldById.get(key.id);
		if (old === undefined) continue;
		if (old.description !== key.description) {
			throw new AriadneError("KEY_DESCRIPTION_IMMUTABLE", `Key ${key.id} keeps its id and description.`);
		}
		if (old.required !== key.required) destructive = true;
	}
	const retired: RetiredKey[] = [];
	for (const old of state.contract.covers) {
		if (ids.has(old.id)) continue;
		if (hasVerifiedCover(state, old.id)) {
			throw new AriadneError("RETIRE_VERIFIED", `Key ${old.id} has a verified cover and cannot be retired.`);
		}
		if (hasLiveBranch(state, old.id)) {
			throw new AriadneError("RETIRE_LIVE", `Key ${old.id} has a live branch and cannot be retired.`);
		}
		if (old.required && (draft.reason === undefined || draft.reason.trim() === "")) {
			throw new AriadneError("RETIRE_REASON", `Retiring required key ${old.id} needs a reason.`);
		}
		retired.push({
			key: old,
			reason: draft.reason === undefined || draft.reason.trim() === "" ? "removed" : draft.reason.trim(),
			at: now,
		});
		destructive = true;
	}
	if (!covers.some(key => key.required)) throw new AriadneError("NO_REQUIRED", "At least one key must be required.");

	const constraints =
		draft.constraints === undefined ? state.contract.constraints : validateConstraints(draft.constraints);
	if (state.contract.constraints.some(item => !constraints.includes(item))) destructive = true;
	const nextBudget = draft.budget === undefined ? state.contract.budget : budget;
	if (budgetDecrease(state.contract.budget, nextBudget)) destructive = true;
	if (destructive && (hasRunningWorker || Object.values(state.branches).some(isLive))) {
		throw new AriadneError(
			"LIVE_WORK",
			"A destructive contract revision requires no live branch or running worker; add work additively.",
		);
	}

	return {
		contract: {
			goal,
			covers,
			constraints,
			...(nextBudget === undefined ? {} : { budget: nextBudget }),
			rev: state.contract.rev + 1,
			at: now,
		},
		retired,
	};
}

export interface EffectiveBudget {
	maxBranches?: number;
	maxAttemptsPerKey?: number;
	maxWallClockMs?: number;
	maxActiveBranches?: number;
	maxTokens?: number;
	maxCost?: number;
}

export function effectiveBudget(state: AriadneState, config: AriadneConfig): EffectiveBudget {
	const budget = state.contract?.budget;
	const maxBranches = budget?.maxBranches ?? config.maxBranches;
	const maxAttemptsPerKey = budget?.maxAttemptsPerKey ?? config.maxAttemptsPerKey;
	const maxWallClockMs = budget?.maxWallClockMs ?? config.maxWallClockMs;
	const maxActiveBranches = budget?.maxActiveBranches ?? config.maxActiveBranches;
	const maxTokens = budget?.maxTokens;
	const maxCost = budget?.maxCost;
	return {
		...(maxBranches === undefined ? {} : { maxBranches }),
		...(maxAttemptsPerKey === undefined ? {} : { maxAttemptsPerKey }),
		...(maxWallClockMs === undefined ? {} : { maxWallClockMs }),
		...(maxActiveBranches === undefined ? {} : { maxActiveBranches }),
		...(maxTokens === undefined ? {} : { maxTokens }),
		...(maxCost === undefined ? {} : { maxCost }),
	};
}

export function effectiveMinAttempts(key: CoverageKey, config: AriadneConfig): number | undefined {
	return key.minAttempts ?? config.minAttempts;
}
