import type { AriadneConfig, Autonomy, Tier } from "./config";
import type { SessionEntryLike } from "./types";

export const EVENT_CUSTOM_TYPE = "dev.ariadne.event";
export const EVENT_VERSION = 2;

export type BranchRole = "recon" | "explore" | "verify" | "report" | "custom";
export type BranchStatus = "open" | "active" | "covered" | "refuted" | "blocked" | "exhausted" | "paused";
export type AttemptOutcome = "progress" | "covered" | "refuted" | "blocked" | "exhausted" | "paused";
export type ReviewVerdict = "thin" | "solid";

export interface CoverageKey {
	id: string;
	description: string;
	required: boolean;
	evidenceHint?: string;
	minAttempts?: number;
}

export interface Budget {
	maxBranches?: number;
	maxAttemptsPerKey?: number;
	maxWallClockMs?: number;
}

export interface Contract {
	goal: string;
	covers: CoverageKey[];
	constraints: string[];
	budget?: Budget;
	rev: number;
	at: number;
}

export interface Evidence {
	kind: "path" | "command";
	value: string;
	sha256?: string;
	note?: string;
}

export interface Fact {
	text: string;
	evidence: Evidence[];
}

export interface UsageRecord {
	tokens?: number;
	requests?: number;
	durationMs?: number;
	model?: string;
	cost?: number;
}

export interface Attempt {
	at: number;
	angle: string;
	outcome: AttemptOutcome;
	summary: string;
	facts: Fact[];
	evidence: Evidence[];
	candidateIntents: string[];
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

export interface ReportDraft {
	at: number;
	outcome: AttemptOutcome;
	summary: string;
	evidence: string[];
	facts: { text: string; evidence: string[] }[];
	candidateIntents: string[];
	covers?: string;
	source: "structured" | "envelope";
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

export interface Override {
	id: string;
	action: string;
	at: number;
	consumedAt?: number;
}

export type NoteKind = "override-used" | "correction" | "self-operation" | "handoff" | "chair";

export interface Note {
	at: number;
	kind: NoteKind;
	text: string;
	author: "director" | "human";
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
	v: 2;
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
	hints: Hint[];
	steers: Steer[];
	overrides: Override[];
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
	v: 2;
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
}

export interface SpawnEventInput {
	type: "spawn";
	branch: Branch;
}

export interface AttemptEventInput {
	type: "attempt";
	branch: Branch;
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

export interface OverrideEventInput {
	type: "override";
	override: Override;
}

export interface NoteEventInput {
	type: "note";
	note: Note;
}

export interface ReceiptEventInput {
	type: "receipt";
	receipt: SealReceipt;
}

export type AriadneEventInput =
	| ModeEventInput
	| ContractEventInput
	| OpenEventInput
	| SpawnEventInput
	| AttemptEventInput
	| VerifyEventInput
	| HintEventInput
	| SteerEventInput
	| OverrideEventInput
	| NoteEventInput
	| ReceiptEventInput;

export type AriadneEvent =
	| (ModeEventInput & EventEnvelope)
	| (ContractEventInput & EventEnvelope)
	| (OpenEventInput & EventEnvelope)
	| (SpawnEventInput & EventEnvelope)
	| (AttemptEventInput & EventEnvelope)
	| (VerifyEventInput & EventEnvelope)
	| (HintEventInput & EventEnvelope)
	| (SteerEventInput & EventEnvelope)
	| (OverrideEventInput & EventEnvelope)
	| (NoteEventInput & EventEnvelope)
	| (ReceiptEventInput & EventEnvelope);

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
		hints: [],
		steers: [],
		overrides: [],
		notes: [],
		seq: 0,
		createdAt: input.now,
		updatedAt: input.now,
		replayWarnings: [],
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
		case "spawn":
		case "attempt":
		case "verify":
			return { ...next, branches: { ...state.branches, [event.branch.id]: event.branch } };
		case "hint":
			return { ...next, hints: [...state.hints, event.hint] };
		case "steer":
			return { ...next, steers: [...state.steers, event.steer] };
		case "override": {
			const index = state.overrides.findIndex(item => item.id === event.override.id);
			const overrides =
				index === -1
					? [...state.overrides, event.override]
					: state.overrides.map((item, i) => (i === index ? event.override : item));
			return { ...next, overrides };
		}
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
	return branch.status === "open" || branch.status === "active";
}

export function isTerminal(branch: Branch): boolean {
	return !isLive(branch);
}

export function isVerified(branch: Branch): boolean {
	return branch.status === "covered" && branch.verified;
}

export interface ReplayOptions {
	sessionId: string;
	directorAgentId: string;
	autonomy: Autonomy;
	now: number;
}

export interface ReplayResult {
	state: AriadneState;
	warnings: string[];
	corruption?: string;
}

const READABLE_VERSIONS: Record<number, true> = { 1: true, [EVENT_VERSION]: true };

const EVENT_TYPES: Record<string, true> = {
	mode: true,
	contract: true,
	open: true,
	spawn: true,
	attempt: true,
	verify: true,
	hint: true,
	steer: true,
	override: true,
	note: true,
	receipt: true,
};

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
	if (type === "open" || type === "spawn" || type === "attempt" || type === "verify") {
		const branch =
			typeof record["branch"] === "object" && record["branch"] !== null
				? (record["branch"] as Record<string, unknown>)
				: undefined;
		if (
			branch === undefined ||
			typeof branch["id"] !== "string" ||
			typeof branch["status"] !== "string" ||
			!Array.isArray(branch["attempts"]) ||
			!Array.isArray(branch["evidence"])
		) {
			return false;
		}
	}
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
		valid.push(candidate);
	}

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
		};
	}

	const campaignId = valid[valid.length - 1]?.campaignId ?? "";
	const campaignEvents = valid.filter(event => event.campaignId === campaignId);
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
	state = {
		...state,
		sessionId: options.sessionId,
		directorAgentId: options.directorAgentId === "" ? state.directorAgentId : options.directorAgentId,
		replayWarnings: warnings,
		...(corruption === undefined ? {} : { corruption }),
	};
	return { state, warnings, ...(corruption === undefined ? {} : { corruption }) };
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
	return {
		id,
		description,
		required: key.required,
		...(evidenceHint === undefined ? {} : { evidenceHint }),
		...(key.minAttempts === undefined ? {} : { minAttempts: key.minAttempts }),
	};
}

function validateBudget(budget: Budget | undefined): Budget | undefined {
	if (budget === undefined) return undefined;
	const result: Budget = {};
	for (const field of ["maxBranches", "maxAttemptsPerKey", "maxWallClockMs"] as const) {
		const value = budget[field];
		if (value === undefined) continue;
		if (!Number.isInteger(value) || value <= 0) {
			throw new AriadneError("BUDGET_INVALID", `budget.${field} must be a positive integer.`);
		}
		result[field] = value;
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

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

function budgetDecrease(oldBudget: Budget | undefined, nextBudget: Budget | undefined): boolean {
	for (const field of ["maxBranches", "maxAttemptsPerKey", "maxWallClockMs"] as const) {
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
	let structural = false;
	const oldById = new Map(state.contract.covers.map(key => [key.id, key]));
	for (const key of covers) {
		if (retiredIds.has(key.id)) throw new AriadneError("KEY_RETIRED", `Coverage key ${key.id} is retired.`);
		const old = oldById.get(key.id);
		if (old === undefined) continue;
		if (old.description !== key.description) {
			throw new AriadneError("KEY_DESCRIPTION_IMMUTABLE", `Key ${key.id} keeps its id and description.`);
		}
		if (old.required !== key.required) structural = true;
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
		structural = true;
	}
	if (!covers.some(key => key.required)) throw new AriadneError("NO_REQUIRED", "At least one key must be required.");

	const constraints =
		draft.constraints === undefined ? state.contract.constraints : validateConstraints(draft.constraints);
	if (!sameStrings(constraints, state.contract.constraints)) structural = true;
	const nextBudget = draft.budget === undefined ? state.contract.budget : budget;
	if (budgetDecrease(state.contract.budget, nextBudget)) structural = true;
	if (structural && (hasRunningWorker || Object.values(state.branches).some(isLive))) {
		throw new AriadneError("LIVE_WORK", "Structural contract changes require no live branch or running worker.");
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
}

export function effectiveBudget(state: AriadneState, config: AriadneConfig): EffectiveBudget {
	const budget = state.contract?.budget;
	const maxBranches = budget?.maxBranches ?? config.maxBranches;
	const maxAttemptsPerKey = budget?.maxAttemptsPerKey ?? config.maxAttemptsPerKey;
	const maxWallClockMs = budget?.maxWallClockMs ?? config.maxWallClockMs;
	return {
		...(maxBranches === undefined ? {} : { maxBranches }),
		...(maxAttemptsPerKey === undefined ? {} : { maxAttemptsPerKey }),
		...(maxWallClockMs === undefined ? {} : { maxWallClockMs }),
	};
}

export function effectiveMinAttempts(key: CoverageKey, config: AriadneConfig): number | undefined {
	return key.minAttempts ?? config.minAttempts;
}
