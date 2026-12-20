import { artifactRootPath } from "./artifacts";
import type { AriadneConfig } from "./config";
import type { AriadneHost } from "./host";
import {
	AriadneError,
	initialState,
	validateContract,
	type Budget,
	type ContractDraft,
	type CoverageKey,
} from "./ledger";

const TEMPLATE_NAME = /^[A-Za-z0-9._-]+$/;
const TEMPLATE_KEYS = ["goal", "covers", "constraints", "budget"] as const;
const COVER_KEYS = ["id", "description", "required", "evidenceHint", "minAttempts", "parallel"] as const;
const BUDGET_KEYS = [
	"maxBranches",
	"maxAttemptsPerKey",
	"maxWallClockMs",
	"maxActiveBranches",
	"maxTokens",
	"maxCost",
] as const;

export function templatePathFor(artifactRoot: string, name: string): string {
	return artifactRootPath(artifactRoot, "templates", `${name}.json`);
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: readonly string[], field: string): void {
	for (const key of Object.keys(value)) {
		if (!allowed.includes(key)) {
			throw new AriadneError("TEMPLATE_KEY_INVALID", `${field} has unknown key: ${key}`);
		}
	}
}

export async function loadTemplate(
	host: AriadneHost,
	config: AriadneConfig,
	name: string,
): Promise<ContractDraft> {
	if (!TEMPLATE_NAME.test(name)) {
		throw new AriadneError("TEMPLATE_NAME_INVALID", `Invalid template name: ${name}`);
	}
	const path = templatePathFor(config.artifactRoot, name);
	if (!host.fs.stat(path).exists) {
		throw new AriadneError("TEMPLATE_MISSING", `Template ${name} not found at ${path}.`);
	}
	let content: string;
	try {
		content = await host.fs.read(path);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new AriadneError("TEMPLATE_READ_FAILED", `Template ${name} could not be read: ${message}`);
	}
	let raw: unknown;
	try {
		raw = JSON.parse(content);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new AriadneError("TEMPLATE_JSON_INVALID", `Template ${name} is not valid JSON: ${message}`);
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new AriadneError("TEMPLATE_SHAPE_INVALID", `Template ${name} must be a JSON object.`);
	}
	const template = raw as Record<string, unknown>;
	rejectUnknownKeys(template, TEMPLATE_KEYS, `Template ${name}`);
	const covers = template["covers"];
	if (!Array.isArray(covers)) {
		throw new AriadneError("TEMPLATE_COVERS_INVALID", `Template ${name}: covers must be an array.`);
	}
	covers.forEach((item, index) => {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			throw new AriadneError("TEMPLATE_COVERS_INVALID", `Template ${name}: covers[${index}] must be an object.`);
		}
		const key = item as Record<string, unknown>;
		rejectUnknownKeys(key, COVER_KEYS, `Template ${name}: covers[${index}]`);
		if (key["required"] !== undefined && typeof key["required"] !== "boolean") {
			throw new AriadneError(
				"TEMPLATE_COVERS_INVALID",
				`Template ${name}: covers[${index}].required must be a boolean.`,
			);
		}
	});
	const constraints = template["constraints"];
	if (constraints !== undefined && !Array.isArray(constraints)) {
		throw new AriadneError("TEMPLATE_CONSTRAINTS_INVALID", `Template ${name}: constraints must be an array.`);
	}
	const budget = template["budget"];
	if (budget !== undefined) {
		if (typeof budget !== "object" || budget === null || Array.isArray(budget)) {
			throw new AriadneError("TEMPLATE_BUDGET_INVALID", `Template ${name}: budget must be an object.`);
		}
		rejectUnknownKeys(budget as Record<string, unknown>, BUDGET_KEYS, `Template ${name}: budget`);
	}

	const draft: ContractDraft = {
		goal: template["goal"] as string,
		covers: covers as CoverageKey[],
		...(constraints === undefined ? {} : { constraints: constraints as string[] }),
		...(budget === undefined ? {} : { budget: budget as Budget }),
	};
	const identity = host.getAgentIdentity();
	const state = initialState({
		campaignId: "",
		sessionId: host.getSessionId(),
		directorAgentId: identity.id,
		autonomy: config.autonomy,
		now: host.now(),
	});
	try {
		validateContract(state, draft, host.now(), false);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const code = error instanceof AriadneError ? error.code : "TEMPLATE_INVALID";
		throw new AriadneError(code, `Template ${name} is invalid: ${message}`);
	}
	return draft;
}
