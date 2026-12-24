import {
	AriadneError,
	type Entity,
	type EntityProps,
	type Evidence,
	type JsonValue,
} from "./ledger";

export interface EntityConflict {
	identity: string;
	path: string;
	existing: JsonValue;
	incoming: JsonValue;
}

export interface ParsedEntityFields {
	type: string;
	key: string;
	identity: string;
	props: EntityProps;
}

export interface EntityPropLimits {
	depth: number;
	string: number;
	array: number;
	keys: number;
}

export const FULL_ENTITY_PROPS: EntityPropLimits = {
	depth: 6,
	string: 2_000,
	array: 64,
	keys: 64,
};

export const BRIEF_ENTITY_PROPS: EntityPropLimits = {
	depth: 2,
	string: 80,
	array: 4,
	keys: 6,
};

const SECRET_KEY_PARTS = [
	"password",
	"passwd",
	"pwd",
	"secret",
	"token",
	"apikey",
	"cookie",
	"authorization",
	"privatekey",
	"session",
] as const;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
	/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{4,}/i,
	/\beyJ[A-Za-z0-9_-]{6,}/,
	/(?:^|[^A-Za-z0-9])(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|cookie|authorization|session(?:[_-]?(?:id|key|token))?)\s*[=:]\s*[^\s,;]+/i,
];

export function normalizeEntityType(value: string): string {
	return value.trim().toLowerCase();
}

export function normalizeEntityKey(value: string): string {
	return value.trim().replace(/\s+/g, " ");
}

export function entityIdentity(type: string, key: string): string {
	return `${normalizeEntityType(type)}:${normalizeEntityKey(key)}`;
}

function compareText(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

export function sortEntityConflicts(conflicts: readonly EntityConflict[]): EntityConflict[] {
	return [...conflicts].sort(
		(left, right) =>
			compareText(left.identity, right.identity) ||
			compareText(left.path, right.path) ||
			compareText(JSON.stringify(left.existing), JSON.stringify(right.existing)) ||
			compareText(JSON.stringify(left.incoming), JSON.stringify(right.incoming)),
	);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function validateJsonValue(value: unknown, field: string, seen: WeakSet<object>): JsonValue {
	if (value === null) return null;
	if (typeof value === "boolean" || typeof value === "string") return value;
	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			throw new AriadneError("ENTITY_PROPS_INVALID", `${field} must contain only finite JSON numbers.`);
		}
		return value;
	}
	if (Array.isArray(value)) {
		if (seen.has(value)) {
			throw new AriadneError("ENTITY_PROPS_INVALID", `${field} must not contain a cycle.`);
		}
		seen.add(value);
		const items = value.map(item => validateJsonValue(item, `${field}[]`, seen));
		seen.delete(value);
		return items;
	}
	if (isPlainObject(value)) {
		if (seen.has(value)) {
			throw new AriadneError("ENTITY_PROPS_INVALID", `${field} must not contain a cycle.`);
		}
		seen.add(value);
		const result: EntityProps = {};
		for (const key of Object.keys(value).sort(compareText)) {
			if (key === "__proto__" || key === "constructor" || key === "prototype") {
				throw new AriadneError("ENTITY_PROPS_INVALID", `${field} contains an unsupported property key.`);
			}
			result[key] = validateJsonValue(value[key], `${field}.*`, seen);
		}
		seen.delete(value);
		return result;
	}
	throw new AriadneError("ENTITY_PROPS_INVALID", `${field} must be JSON-compatible.`);
}

export function validateEntityProps(value: unknown, field: string): EntityProps {
	if (!isPlainObject(value)) {
		throw new AriadneError("ENTITY_PROPS_INVALID", `${field} must be a plain JSON object.`);
	}
	return validateJsonValue(value, field, new WeakSet<object>()) as EntityProps;
}

function secretKeyName(key: string): boolean {
	const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
	return SECRET_KEY_PARTS.some(part => normalized.includes(part));
}

function containsSecretValue(value: JsonValue): boolean {
	if (typeof value === "string") return SECRET_VALUE_PATTERNS.some(pattern => pattern.test(value));
	if (Array.isArray(value)) return value.some(containsSecretValue);
	if (value !== null && typeof value === "object") {
		for (const [key, item] of Object.entries(value)) {
			if (secretKeyName(key) || containsSecretValue(item)) return true;
		}
	}
	return false;
}

export function parseEntityFields(value: unknown, field: string): ParsedEntityFields {
	if (!isPlainObject(value)) {
		throw new AriadneError("ENTITY_INVALID", `${field} must be an object with type, key, and props.`);
	}
	const rawType = value["type"];
	const rawKey = value["key"];
	if (typeof rawType !== "string" || rawType.trim() === "") {
		throw new AriadneError("ENTITY_INVALID", `${field}.type must be non-empty.`);
	}
	if (typeof rawKey !== "string" || rawKey.trim() === "") {
		throw new AriadneError("ENTITY_INVALID", `${field}.key must be non-empty.`);
	}
	const type = normalizeEntityType(rawType);
	const key = normalizeEntityKey(rawKey);
	const props = validateEntityProps(value["props"], `${field}.props`);
	if (containsSecretValue(props)) {
		throw new AriadneError(
			"ENTITY_SECRET_REJECTED",
			`${field} contains secret-like props; credentials, tokens, cookies, private keys, and session values are rejected.`,
		);
	}
	return { type, key, identity: entityIdentity(type, key), props };
}

function cloneJson(value: JsonValue): JsonValue {
	if (Array.isArray(value)) return value.map(cloneJson);
	if (value !== null && typeof value === "object") {
		const result: EntityProps = {};
		for (const key of Object.keys(value).sort(compareText)) result[key] = cloneJson(value[key] as JsonValue);
		return result;
	}
	return value;
}

export function cloneEntityProps(props: EntityProps): EntityProps {
	return cloneJson(props) as EntityProps;
}

function isEmptyValue(value: JsonValue): boolean {
	if (value === null || value === "") return true;
	if (Array.isArray(value)) return value.length === 0;
	if (typeof value === "object") return Object.keys(value).length === 0;
	return false;
}

function unionArrays(existing: readonly JsonValue[], incoming: readonly JsonValue[]): JsonValue[] {
	const result: JsonValue[] = [];
	const seen = new Set<string>();
	for (const item of [...existing, ...incoming]) {
		const copy = cloneJson(item);
		const key = JSON.stringify(copy);
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(copy);
	}
	return result;
}

interface MergeState {
	identity: string;
	conflicts: EntityConflict[];
}

function conflict(state: MergeState, path: string, existing: JsonValue, incoming: JsonValue): JsonValue {
	state.conflicts.push({
		identity: state.identity,
		path,
		existing: cloneJson(existing),
		incoming: cloneJson(incoming),
	});
	return cloneJson(existing);
}

function mergeObject(
	existing: EntityProps,
	incoming: EntityProps,
	prefix: string,
	state: MergeState,
): EntityProps {
	const keys = [...new Set([...Object.keys(existing), ...Object.keys(incoming)])].sort(compareText);
	const result: EntityProps = {};
	for (const key of keys) {
		const path = prefix === "" ? key : `${prefix}.${key}`;
		const hasExisting = Object.prototype.hasOwnProperty.call(existing, key);
		const hasIncoming = Object.prototype.hasOwnProperty.call(incoming, key);
		const left = existing[key];
		const right = incoming[key];
		if (!hasExisting && right !== undefined) {
			result[key] = cloneJson(right);
			continue;
		}
		if (hasExisting && !hasIncoming && left !== undefined) {
			result[key] = cloneJson(left);
			continue;
		}
		if (left === undefined || right === undefined) continue;
		result[key] = mergeMapped(left, right, path, state);
	}
	return result;
}

function mergeMapped(
	existing: JsonValue,
	incoming: JsonValue,
	path: string,
	state: MergeState,
): JsonValue {
	if (isEmptyValue(existing)) return cloneJson(incoming);
	if (Array.isArray(existing) && Array.isArray(incoming)) {
		return unionArrays(existing, incoming);
	}
	if (isPlainObject(existing) && isPlainObject(incoming)) {
		return mergeObject(existing as EntityProps, incoming as EntityProps, path, state);
	}
	if (Array.isArray(existing) || Array.isArray(incoming)) {
		return conflict(state, path, existing, incoming);
	}
	if (isPlainObject(existing) || isPlainObject(incoming)) {
		return conflict(state, path, existing, incoming);
	}
	if (existing === incoming) return existing;
	return conflict(state, path, existing, incoming);
}

export interface EntityPropsMerge {
	props: EntityProps;
	conflicts: EntityConflict[];
}

export function mergeEntityProps(
	existing: EntityProps,
	incoming: EntityProps,
	identity: string,
): EntityPropsMerge {
	const state: MergeState = { identity, conflicts: [] };
	const props = mergeObject(existing, incoming, "", state);
	return { props, conflicts: sortEntityConflicts(state.conflicts) };
}

function cloneEvidence(item: Evidence): Evidence {
	return {
		...item,
		...(item.check === undefined
			? {}
			: {
					check: {
						expect: { ...item.check.expect },
						observed: { ...item.check.observed },
					},
				}),
	};
}

export function unionEntityEvidence(
	existing: readonly Evidence[] | undefined,
	incoming: readonly Evidence[] | undefined,
): Evidence[] {
	const result: Evidence[] = [];
	const seen = new Set<string>();
	for (const item of [...(existing ?? []), ...(incoming ?? [])]) {
		const key = JSON.stringify(item);
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(cloneEvidence(item));
	}
	return result;
}

function truncateString(value: string, limit: number): string {
	if (value.length <= limit) return value;
	if (limit <= 3) return value.slice(0, limit);
	return `${value.slice(0, limit - 3).trimEnd()}...`;
}

function boundValue(value: JsonValue, depth: number, limits: EntityPropLimits): JsonValue {
	if (typeof value === "string") return truncateString(value, limits.string);
	if (value === null || typeof value !== "object") return value;
	if (depth >= limits.depth) return "[truncated]";
	if (Array.isArray(value)) {
		return value.slice(0, limits.array).map(item => boundValue(item, depth + 1, limits));
	}
	const result: EntityProps = {};
	for (const key of Object.keys(value).sort(compareText).slice(0, limits.keys)) {
		result[key] = boundValue(value[key] as JsonValue, depth + 1, limits);
	}
	return result;
}

export function boundEntityProps(props: EntityProps, limits: EntityPropLimits): EntityProps {
	return boundValue(props, 0, limits) as EntityProps;
}

export interface EntityRefFilter {
	type: string;
	key?: string;
}

/** Parse a `type` or `type:key` Entity reference with the shared normalization rules. */
export function parseEntityRef(ref: string): EntityRefFilter {
	const trimmed = ref.trim();
	const colon = trimmed.indexOf(":");
	if (colon === -1) return { type: normalizeEntityType(trimmed) };
	return {
		type: normalizeEntityType(trimmed.slice(0, colon)),
		key: normalizeEntityKey(trimmed.slice(colon + 1)),
	};
}

/** True when an Entity reference matches a `type` or `type:key` filter. */
export function entityRefMatchesFilter(ref: string, filter: string): boolean {
	const wanted = parseEntityRef(filter);
	if (wanted.type === "") return false;
	const candidate = parseEntityRef(ref);
	if (candidate.type !== wanted.type) return false;
	return wanted.key === undefined || candidate.key === wanted.key;
}

export function entityRefsMatchFilter(refs: readonly string[], filter: string): boolean {
	return refs.some(ref => entityRefMatchesFilter(ref, filter));
}

/** True when a normalized `type:key` identity matches a `type` or `type:key` filter. */
export function entityIdentityMatchesFilter(identity: string, filter: string): boolean {
	const wanted = parseEntityRef(filter);
	if (wanted.type === "") return false;
	if (wanted.key === undefined) return identity.startsWith(`${wanted.type}:`);
	return identity === `${wanted.type}:${wanted.key}`;
}

/** True when an Entity ref (type or type:key) identifies the given Entity identity. */
export function entityRefMatchesEntity(ref: string, entity: Pick<Entity, "type" | "key" | "identity">): boolean {
	const parsed = parseEntityRef(ref);
	if (parsed.type === "") return false;
	if (parsed.type !== entity.type) return false;
	return parsed.key === undefined || parsed.key === entity.key;
}
