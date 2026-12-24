import {
	AriadneError,
	FACT_KINDS,
	FACT_STATUSES,
	isVerified,
	legacyFactId,
	normalizeBranchFacts,
	type AriadneState,
	type Branch,
	type Entity,
	type EntityProps,
	type Evidence,
	type Fact,
	type FactKind,
	type FactStatus,
	type LifecycleChange,
} from "./ledger";
import {
	boundEntityProps,
	BRIEF_ENTITY_PROPS,
	entityIdentityMatchesFilter,
	entityRefMatchesEntity,
	entityRefsMatchFilter,
	FULL_ENTITY_PROPS,
} from "./entities";
import { optionalText } from "./input";
import { renderUntrusted } from "./untrusted";

export type RecallKind = FactKind | "entity" | "decision" | "hint";
export type RecallDetail = "summary" | "full";
export type RecallAuthor = "worker" | "director" | "human";

export interface RecallProvenance {
	author: RecallAuthor;
	at: number;
	branchId?: string;
	attemptAt?: number;
	intentId?: string;
}

export interface RecallLifecycle {
	author: "director";
	at: number;
	byId?: string;
	reason?: string;
}

export interface RecallEntry {
	id: string;
	kind: RecallKind;
	status: FactStatus;
	keyId?: string;
	entityRefs: string[];
	tags: string[];
	text: string;
	evidence: string[];
	provenance: RecallProvenance;
	createdAt: number;
	lifecycle?: RecallLifecycle;
	/** Entity identity fields; props are present only in full detail. */
	type?: string;
	key?: string;
	identity?: string;
	props?: EntityProps;
	evidenceDetails?: Evidence[];
}

export interface RecallCursor {
	createdAt: number;
	id: string;
}

export interface RecallQuery {
	kind?: RecallKind[];
	status?: FactStatus[];
	key?: string;
	entity?: string;
	branch?: string;
	q?: string;
	includeInactive: boolean;
	before?: RecallCursor;
	limit: number;
	detail: RecallDetail;
}

export interface RecallResult {
	entries: RecallEntry[];
	total: number;
	hasMore: boolean;
	nextBefore: string | null;
}

export interface RecallCounts {
	total: number;
	byStatus: Record<FactStatus, number>;
	byKind: Record<RecallKind, number>;
}

export interface RecallSnapshot {
	counts: RecallCounts;
	entries: RecallEntry[];
}

interface RecallRecord extends RecallEntry {
	evidenceDetails: Evidence[];
}

const RECALL_KINDS: readonly RecallKind[] = [...FACT_KINDS, "entity", "decision", "hint"];
const SUMMARY_LIMIT = 200;

export function isRecallInactive(status: FactStatus | undefined): boolean {
	return status === "superseded" || status === "retired";
}

function parseValueList<T extends string>(
	value: unknown,
	allowed: readonly T[],
	field: string,
): T[] | undefined {
	if (value === undefined || value === null) return undefined;
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", `${field} must be an array.`);
	const items: T[] = [];
	for (const [index, item] of value.entries()) {
		if (typeof item !== "string" || !allowed.includes(item.trim() as T)) {
			throw new AriadneError(
				"INVALID_INPUT",
				`${field}[${index}] must be one of ${allowed.join(", ")}.`,
			);
		}
		const normalized = item.trim() as T;
		if (!items.includes(normalized)) items.push(normalized);
	}
	return items.length === 0 ? undefined : items;
}

function encodeCursor(cursor: RecallCursor): string {
	return Buffer.from(JSON.stringify({ createdAt: cursor.createdAt, id: cursor.id }), "utf8").toString(
		"base64url",
	);
}

function decodeCursor(value: string): RecallCursor {
	let raw: unknown;
	try {
		raw = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
	} catch {
		throw new AriadneError("INVALID_CURSOR", "before is not a valid recall cursor.");
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new AriadneError("INVALID_CURSOR", "before is not a valid recall cursor.");
	}
	const record = raw as Record<string, unknown>;
	const createdAt = record["createdAt"];
	const id = record["id"];
	if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || typeof id !== "string" || id === "") {
		throw new AriadneError("INVALID_CURSOR", "before is not a valid recall cursor.");
	}
	return { createdAt, id };
}

export function parseRecallQuery(input: Record<string, unknown>): RecallQuery {
	const kind = parseValueList(input["kind"], RECALL_KINDS, "kind");
	const status = parseValueList(input["status"], FACT_STATUSES, "status");
	const key = optionalText(input["key"], "key");
	const entity = optionalText(input["entity"], "entity");
	const branch = optionalText(input["branch"], "branch");
	let q: string | undefined;
	const rawQ = input["q"];
	if (rawQ !== undefined && rawQ !== null) {
		if (typeof rawQ !== "string") throw new AriadneError("INVALID_INPUT", "q must be a string.");
		const trimmed = rawQ.trim();
		if (trimmed !== "") q = trimmed;
	}
	let includeInactive = false;
	const rawIncludeInactive = input["includeInactive"];
	if (rawIncludeInactive !== undefined && rawIncludeInactive !== null) {
		if (typeof rawIncludeInactive !== "boolean") {
			throw new AriadneError("INVALID_INPUT", "includeInactive must be a boolean.");
		}
		includeInactive = rawIncludeInactive;
	}
	let limit = 20;
	const rawLimit = input["limit"];
	if (rawLimit !== undefined && rawLimit !== null) {
		if (typeof rawLimit !== "number" || !Number.isInteger(rawLimit) || rawLimit <= 0) {
			throw new AriadneError("INVALID_INPUT", "limit must be a positive integer.");
		}
		limit = Math.min(rawLimit, 100);
	}
	const detail = optionalText(input["detail"], "detail") ?? "summary";
	if (detail !== "summary" && detail !== "full") {
		throw new AriadneError("INVALID_INPUT", "detail must be summary or full.");
	}
	let before: RecallCursor | undefined;
	const rawBefore = input["before"];
	if (rawBefore !== undefined && rawBefore !== null) {
		if (typeof rawBefore !== "string" || rawBefore.trim() === "") {
			throw new AriadneError("INVALID_CURSOR", "before is not a valid recall cursor.");
		}
		before = decodeCursor(rawBefore.trim());
	}
	return {
		...(kind === undefined ? {} : { kind }),
		...(status === undefined ? {} : { status }),
		...(key === undefined ? {} : { key }),
		...(entity === undefined ? {} : { entity }),
		...(branch === undefined ? {} : { branch }),
		...(q === undefined ? {} : { q }),
		includeInactive,
		...(before === undefined ? {} : { before }),
		limit,
		detail,
	};
}

export function evidenceLabel(item: Evidence): string {
	if (item.kind === "command") {
		const command = item.value.startsWith("cmd:")
			? item.value.slice("cmd:".length)
			: item.value.startsWith("command:")
				? item.value.slice("command:".length)
				: item.value;
		return `cmd:${command}`;
	}
	const prefix = item.kind === "manifest" ? "manifest:" : "path:";
	return item.value.startsWith(prefix) ? item.value : `${prefix}${item.value}`;
}

function summarizeText(text: string): string {
	const collapsed = text.replace(/\s+/g, " ").trim();
	if (collapsed.length <= SUMMARY_LIMIT) return collapsed;
	return `${collapsed.slice(0, SUMMARY_LIMIT - 3).trimEnd()}...`;
}

interface FactRecordContext {
	fallbackBranchId?: string;
	covers: string;
	fallbackAttemptAt?: number;
	fallbackCreatedAt: number;
	fallbackIntentId?: string;
	statusOverride?: FactStatus;
}

function coveringAttemptIndex(branch: Branch): number {
	if (!isVerified(branch)) return -1;
	for (let index = branch.attempts.length - 1; index >= 0; index -= 1) {
		if (branch.attempts[index]?.outcome === "covered") return index;
	}
	return -1;
}

function verifiedFactStatus(
	fact: Fact,
	verifiedEvidence: readonly Evidence[] | undefined,
): FactStatus | undefined {
	if (verifiedEvidence === undefined) return undefined;
	const stored = fact.status ?? "observed";
	if (isRecallInactive(stored)) return undefined;
	if (fact.evidence.length === 0) return undefined;
	const verified = fact.evidence.every(item =>
		verifiedEvidence.some(
			candidate => candidate.kind === item.kind && candidate.value === item.value,
		),
	);
	return verified ? "verified" : undefined;
}

function factRecord(fact: Fact, fallbackId: string, context: FactRecordContext): RecallRecord {
	const provenance = fact.provenance;
	const author = provenance?.author ?? "worker";
	const isWorker = author === "worker";
	const branchId = provenance?.branchId ?? (isWorker ? context.fallbackBranchId : undefined);
	const attemptAt = provenance?.attemptAt ?? (isWorker ? context.fallbackAttemptAt : undefined);
	const createdAt = provenance?.at ?? attemptAt ?? context.fallbackCreatedAt;
	const intentId = provenance?.intentId ?? (isWorker ? context.fallbackIntentId : undefined);
	const rawKeyId = fact.keyId !== undefined && fact.keyId !== "" ? fact.keyId : context.covers;
	const keyId = rawKeyId === "" ? undefined : rawKeyId;
	return {
		id: fact.id ?? fallbackId,
		kind: fact.kind ?? "fact",
		status: context.statusOverride ?? fact.status ?? "observed",
		...(keyId === undefined ? {} : { keyId }),
		entityRefs: fact.entityRefs === undefined ? [] : [...fact.entityRefs],
		tags: fact.tags === undefined ? [] : [...fact.tags],
		text: fact.text,
		evidence: fact.evidence.map(evidenceLabel),
		provenance: {
			author,
			at: createdAt,
			...(branchId === undefined ? {} : { branchId }),
			...(attemptAt === undefined ? {} : { attemptAt }),
			...(intentId === undefined ? {} : { intentId }),
		},
		createdAt,
		evidenceDetails: [...fact.evidence],
	};
}

function entityRecord(entity: Entity): RecallRecord {
	const evidence = entity.evidence ?? [];
	const provenance = entity.provenance;
	return {
		id: entity.id,
		kind: "entity",
		status: "observed",
		entityRefs: [],
		tags: [],
		text: entity.identity,
		evidence: evidence.map(evidenceLabel),
		provenance: {
			author: provenance.author,
			at: provenance.at,
			...(provenance.branchId === undefined ? {} : { branchId: provenance.branchId }),
			...(provenance.attemptAt === undefined ? {} : { attemptAt: provenance.attemptAt }),
			...(provenance.intentId === undefined ? {} : { intentId: provenance.intentId }),
		},
		createdAt: provenance.at,
		type: entity.type,
		key: entity.key,
		identity: entity.identity,
		props: entity.props,
		evidenceDetails: [...evidence],
	};
}

function applyLifecycle(records: RecallRecord[], lifecycle: readonly LifecycleChange[]): RecallRecord[] {
	if (lifecycle.length === 0) return records;
	const latest = new Map<string, LifecycleChange>();
	for (const change of lifecycle) latest.set(change.id, change);
	return records.map(record => {
		const change = latest.get(record.id);
		if (change === undefined) return record;
		return {
			...record,
			status: change.status,
			lifecycle: {
				author: change.author,
				at: change.at,
				...(change.byId === undefined ? {} : { byId: change.byId }),
				...(change.reason === undefined ? {} : { reason: change.reason }),
			},
		};
	});
}

function collectRecords(state: AriadneState): RecallRecord[] {
	const records = new Map<string, RecallRecord>();
	const add = (record: RecallRecord): void => {
		if (!records.has(record.id)) records.set(record.id, record);
	};
	for (const entity of state.entities) add(entityRecord(entity));
	for (const fact of state.facts) {
		const at = fact.provenance?.at ?? state.createdAt;
		add(
			factRecord(fact, fact.id ?? "", {
				covers: "",
				fallbackCreatedAt: at,
			}),
		);
	}
	for (const branch of Object.values(state.branches)) {
		const normalized = normalizeBranchFacts(branch);
		const covering = coveringAttemptIndex(normalized);
		normalized.attempts.forEach((attempt, attemptPosition) => {
			const attemptAt = attempt.at;
			const verifiedEvidence = covering === attemptPosition ? normalized.evidence : undefined;
			attempt.facts.forEach((fact, factPosition) => {
				const branchId = fact.provenance?.branchId ?? normalized.id;
				const createdAt = fact.provenance?.attemptAt ?? attemptAt;
				const intentId = state.branches[branchId]?.intentId ?? normalized.intentId;
				const statusOverride = verifiedFactStatus(fact, verifiedEvidence);
				add(
					factRecord(fact, legacyFactId(normalized.id, attemptPosition, factPosition), {
						fallbackBranchId: normalized.id,
						covers: normalized.covers,
						fallbackAttemptAt: attemptAt,
						fallbackCreatedAt: createdAt,
						...(intentId === undefined ? {} : { fallbackIntentId: intentId }),
						...(statusOverride === undefined ? {} : { statusOverride }),
					}),
				);
			});
		});
		const checkpoint = normalized.checkpoint;
		if (checkpoint !== undefined) {
			const checkpointAt = checkpoint.at;
			checkpoint.facts.forEach((fact, factPosition) => {
				const branchId = fact.provenance?.branchId ?? normalized.id;
				const createdAt = fact.provenance?.attemptAt ?? checkpointAt;
				const intentId = state.branches[branchId]?.intentId ?? normalized.intentId;
				add(
					factRecord(fact, legacyFactId(normalized.id, normalized.attempts.length, factPosition), {
						fallbackBranchId: normalized.id,
						covers: normalized.covers,
						fallbackAttemptAt: checkpointAt,
						fallbackCreatedAt: createdAt,
						...(intentId === undefined ? {} : { fallbackIntentId: intentId }),
					}),
				);
			});
		}
	}
	const decisions = state.notes.filter(note => note.kind === "decision");
	decisions.forEach((note, index) => {
		const id = `decision:${index}`;
		add({
			id,
			kind: "decision",
			status: "observed",
			...(note.keyId === undefined || note.keyId === "" ? {} : { keyId: note.keyId }),
			entityRefs: [],
			tags: [],
			text: note.text,
			evidence: [],
			provenance: {
				author: note.author,
				at: note.at,
				...(note.branchId === undefined ? {} : { branchId: note.branchId }),
				...(note.intentId === undefined ? {} : { intentId: note.intentId }),
			},
			createdAt: note.at,
			evidenceDetails: [],
		});
	});
	for (const hint of state.hints) {
		add({
			id: hint.id,
			kind: "hint",
			status: "observed",
			entityRefs: [],
			tags: [],
			text: hint.text,
			evidence: [],
			provenance: { author: "human", at: hint.at },
			createdAt: hint.at,
			evidenceDetails: [],
		});
	}
	return applyLifecycle([...records.values()], state.lifecycle);
}

export function recallEntryIds(state: AriadneState): Set<string> {
	return new Set(collectRecords(state).map(record => record.id));
}

export const PRIOR_RECALL_CAP = 8;
export const PRIOR_ENTITY_CAP = 6;

export interface PriorRecallEntry {
	id: string;
	kind: FactKind;
	status: FactStatus;
	text: string;
	evidence: string[];
	branchId: string;
	attemptAt: number;
}

export interface PriorRecallEntitySummary {
	identity: string;
	type: string;
	key: string;
	props: EntityProps;
}

export interface PriorRecallProjection {
	entries: PriorRecallEntry[];
	entities: PriorRecallEntitySummary[];
}

function inactiveRecallIds(lifecycle: readonly LifecycleChange[] | undefined): Set<string> {
	const latest = new Map<string, LifecycleChange>();
	for (const change of lifecycle ?? []) latest.set(change.id, change);
	const inactive = new Set<string>();
	for (const [id, change] of latest) {
		if (isRecallInactive(change.status)) inactive.add(id);
	}
	return inactive;
}

export function projectPriorRecall(
	prior: readonly Branch[],
	entities: readonly Entity[],
	lifecycle: readonly LifecycleChange[] | undefined,
): PriorRecallProjection {
	const records: RecallRecord[] = [];
	const branchIds: string[] = [];
	const attemptAts: number[] = [];
	for (const branch of prior) {
		const normalized = normalizeBranchFacts(branch);
		const covering = coveringAttemptIndex(normalized);
		normalized.attempts.forEach((attempt, attemptPosition) => {
			const verifiedEvidence = covering === attemptPosition ? normalized.evidence : undefined;
			attempt.facts.forEach((fact, factPosition) => {
				const createdAt = fact.provenance?.attemptAt ?? attempt.at;
				const intentId = fact.provenance?.intentId ?? normalized.intentId;
				const statusOverride = verifiedFactStatus(fact, verifiedEvidence);
				records.push(
					factRecord(fact, legacyFactId(normalized.id, attemptPosition, factPosition), {
						fallbackBranchId: normalized.id,
						covers: normalized.covers,
						fallbackAttemptAt: attempt.at,
						fallbackCreatedAt: createdAt,
						...(intentId === undefined ? {} : { fallbackIntentId: intentId }),
						...(statusOverride === undefined ? {} : { statusOverride }),
					}),
				);
				branchIds.push(branch.id);
				attemptAts.push(fact.provenance?.attemptAt ?? attempt.at);
			});
		});
	}
	const active = applyLifecycle(records, lifecycle ?? []);
	const entries: PriorRecallEntry[] = [];
	const refs = new Set<string>();
	active.forEach((record, index) => {
		if (isRecallInactive(record.status)) return;
		for (const ref of record.entityRefs) {
			const trimmed = ref.trim();
			if (trimmed !== "") refs.add(trimmed);
		}
		if (
			record.kind !== "negative" &&
			record.status !== "observed" &&
			record.status !== "verified"
		) {
			return;
		}
		entries.push({
			id: record.id,
			kind: record.kind as FactKind,
			status: record.status,
			text: record.text,
			evidence: record.evidence,
			branchId: branchIds[index] ?? "",
			attemptAt: attemptAts[index] ?? 0,
		});
	});
	const byNewest = (left: PriorRecallEntry, right: PriorRecallEntry): number =>
		right.attemptAt - left.attemptAt ||
		(left.id < right.id ? -1 : left.id > right.id ? 1 : 0) ||
		left.branchId.localeCompare(right.branchId);
	const negatives = entries.filter(entry => entry.kind === "negative").sort(byNewest);
	const observed = entries.filter(entry => entry.kind !== "negative").sort(byNewest);
	const inactive = inactiveRecallIds(lifecycle);
	const priorBranchIds = new Set(prior.map(branch => branch.id));
	const summaries: PriorRecallEntitySummary[] = [];
	const matched = entities
		.filter(entity => {
			if (inactive.has(entity.id)) return false;
			if (entity.provenance.branchId !== undefined && priorBranchIds.has(entity.provenance.branchId)) {
				return true;
			}
			for (const ref of refs) {
				if (entityRefMatchesEntity(ref, entity)) return true;
			}
			return false;
		})
		.sort((left, right) => {
			const byTime = right.provenance.at - left.provenance.at;
			if (byTime !== 0) return byTime;
			return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
		});
	for (const entity of matched.slice(0, PRIOR_ENTITY_CAP)) {
		const record = entityRecord(entity);
		summaries.push({
			identity: record.identity ?? entity.identity,
			type: record.type ?? entity.type,
			key: record.key ?? entity.key,
			props: boundEntityProps(record.props ?? entity.props, BRIEF_ENTITY_PROPS),
		});
	}
	return {
		entries: [...negatives, ...observed].slice(0, PRIOR_RECALL_CAP),
		entities: summaries,
	};
}

function shapeEntry(record: RecallRecord, detail: RecallDetail): RecallEntry {
	const { evidenceDetails, props, ...entry } = record;
	if (detail === "full") {
		return {
			...entry,
			...(props === undefined ? {} : { props: boundEntityProps(props, FULL_ENTITY_PROPS) }),
			evidenceDetails: [...evidenceDetails],
		};
	}
	return {
		...entry,
		text: summarizeText(record.text),
	};
}

function newestFirst(left: RecallRecord, right: RecallRecord): number {
	return (
		right.createdAt - left.createdAt ||
		(left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
	);
}

function countRecords(records: readonly RecallRecord[]): RecallCounts {
	const byStatus = Object.fromEntries(
		FACT_STATUSES.map(status => [status, 0]),
	) as Record<FactStatus, number>;
	const byKind = Object.fromEntries(
		RECALL_KINDS.map(kind => [kind, 0]),
	) as Record<RecallKind, number>;
	for (const record of records) {
		byStatus[record.status] += 1;
		byKind[record.kind] += 1;
	}
	return { total: records.length, byStatus, byKind };
}

export function recallSnapshot(
	state: AriadneState,
	detail: RecallDetail,
	options: { includeInactive?: boolean } = {},
): RecallSnapshot {
	const records = collectRecords(state);
	return {
		counts: countRecords(records),
		entries: records
			.filter(record => options.includeInactive === true || !isRecallInactive(record.status))
			.sort(newestFirst)
			.map(record => shapeEntry(record, detail)),
	};
}

export function queryRecall(state: AriadneState, query: RecallQuery): RecallResult {
	const kinds = query.kind;
	const statuses = query.status;
	const hasStatusFilter = statuses !== undefined && statuses.length > 0;
	const matched = collectRecords(state)
		.filter(record => {
			if (kinds !== undefined && kinds.length > 0 && !kinds.includes(record.kind)) return false;
			if (hasStatusFilter) {
				if (statuses === undefined || !statuses.includes(record.status)) return false;
			} else if (!query.includeInactive && isRecallInactive(record.status)) {
				return false;
			}
			if (query.key !== undefined && record.keyId !== query.key) return false;
			if (query.entity !== undefined) {
				const matches =
					record.kind === "entity" && record.identity !== undefined
						? entityIdentityMatchesFilter(record.identity, query.entity)
						: entityRefsMatchFilter(record.entityRefs, query.entity);
				if (!matches) return false;
			}
			if (query.branch !== undefined && record.provenance.branchId !== query.branch) return false;
			if (query.q !== undefined) {
				const haystack = [record.text, ...record.tags, ...record.entityRefs];
				if (record.kind === "entity") {
					if (record.type !== undefined) haystack.push(record.type);
					if (record.key !== undefined) haystack.push(record.key);
					if (record.identity !== undefined) haystack.push(record.identity);
					if (record.props !== undefined) haystack.push(JSON.stringify(record.props));
				}
				if (!haystack.join("\n").toLowerCase().includes(query.q.toLowerCase())) return false;
			}
			return true;
		})
		.sort(newestFirst);
	const total = matched.length;
	const before = query.before;
	const afterCursor =
		before === undefined
			? matched
			: matched.filter(record => {
					if (record.createdAt !== before.createdAt) {
						return record.createdAt < before.createdAt;
					}
					return record.id > before.id;
				});
	const page = afterCursor.slice(0, query.limit);
	const hasMore = afterCursor.length > page.length;
	const last = page.at(-1);
	const nextBefore =
		hasMore && last !== undefined
			? encodeCursor({ createdAt: last.createdAt, id: last.id })
			: null;
	return {
		entries: page.map(record => shapeEntry(record, query.detail)),
		total,
		hasMore,
		nextBefore,
	};
}

export function renderRecall(result: RecallResult, detail: RecallDetail): string {
	const lines = [
		`Recall · ${result.entries.length}/${result.total} matched${result.hasMore && result.nextBefore !== null ? ` · nextBefore=${result.nextBefore}` : ""} · detail=${detail}`,
	];
	for (const entry of result.entries) {
		const inline = [entry.id, entry.kind, entry.status];
		if (entry.keyId !== undefined) inline.push(`key=${entry.keyId}`);
		inline.push(`author=${entry.provenance.author}`);
		if (entry.provenance.branchId !== undefined) inline.push(`branch=${entry.provenance.branchId}`);
		if (entry.provenance.intentId !== undefined) inline.push(`intent=${entry.provenance.intentId}`);
		inline.push(`at=${new Date(entry.provenance.at).toISOString()}`);
		if (entry.provenance.attemptAt !== undefined) {
			inline.push(`attemptAt=${new Date(entry.provenance.attemptAt).toISOString()}`);
		}
		lines.push(`- ${inline.join(" · ")}`);
		lines.push(
			renderUntrusted(entry.kind, {
				text: entry.text,
				tags: entry.tags,
				entityRefs: entry.entityRefs,
				evidence: entry.evidence,
				...(entry.type === undefined ? {} : { type: entry.type }),
				...(entry.key === undefined ? {} : { key: entry.key }),
				...(entry.identity === undefined ? {} : { identity: entry.identity }),
				...(entry.props === undefined ? {} : { props: entry.props }),
				...(entry.evidenceDetails === undefined
					? {}
					: { evidenceDetails: entry.evidenceDetails }),
				...(entry.lifecycle === undefined ? {} : { lifecycle: entry.lifecycle }),
			}),
		);
	}
	return lines.join("\n");
}
