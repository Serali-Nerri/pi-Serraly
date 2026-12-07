import type { Api, Model, ProviderHeaders } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compile, obj, str } from "@earendil-works/pi-schema";
import {
	codexLoginDiagnostic,
	codexProviderFailure,
} from "./auth-diagnostics.js";
import {
	type AllowConfiguredCodexToolProvider,
	type CodexToolProvider,
	OPENAI_CODEX_PROVIDER,
} from "./types.js";
import {
	resolveCodexApiProviderBaseUrl,
	resolveCodexResponsesUrl,
	resolveCodexSearchUrl,
} from "./urls.js";

const JWT_CLAIM_PATH = "https://api.openai.com/auth";
const jwtAuthClaimsValidator = compile(
	obj(
		{
			[JWT_CLAIM_PATH]: obj(
				{ chatgpt_account_id: str({ minLength: 1 }) },
				{ open: true },
			),
		},
		{ open: true },
	),
);
const PREFERRED_MODELS = [
	"gpt-5.6-luna",
	"gpt-5.6-terra",
	"gpt-5.6-sol",
	"gpt-5.5",
	"gpt-5.4-mini",
];

function isOpenAICodexModel(model: Partial<Model<Api>> | undefined): boolean {
	return (model?.provider ?? "").trim().toLowerCase() === OPENAI_CODEX_PROVIDER;
}

function isCodexTransportModel(
	model: Model<Api> | undefined,
	isConfiguredCodexTransport?: AllowConfiguredCodexToolProvider,
): boolean {
	return Boolean(
		model &&
		(isOpenAICodexModel(model) ||
			model.api.trim().toLowerCase() === "openai-codex-responses" ||
			isConfiguredCodexTransport?.(model)),
	);
}

function isResponsesModel(model: Model<Api>): boolean {
	return model.api.includes("responses");
}

function headerValue(
	headers: ProviderHeaders | undefined,
	name: string,
): string | undefined {
	if (!headers) return undefined;
	const lowerName = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === lowerName) return value ?? undefined;
	}
	return undefined;
}

function extractAccountId(token: string, legacy: boolean): string {
	try {
		const payload = token.split(".")[1];
		if (!payload) throw new Error("Invalid token");
		const claims: unknown = JSON.parse(
			Buffer.from(payload, "base64url").toString("utf8"),
		);
		if (!jwtAuthClaimsValidator.check(claims))
			throw new Error("No account ID in token");
		return claims[JWT_CLAIM_PATH].chatgpt_account_id;
	} catch {
		throw new Error(
			legacy
				? codexLoginDiagnostic(true)
				: "Account identity unavailable. Ask the user to check configured provider access.",
		);
	}
}

function resolveOpenAICodexAuthModel(
	ctx: ExtensionContext,
): Model<Api> | undefined {
	const registry = ctx.modelRegistry;
	const usable = (model: Model<Api>): boolean =>
		isOpenAICodexModel(model) && isResponsesModel(model);
	const currentId = ctx.model?.id;
	const direct = currentId
		? registry.find(OPENAI_CODEX_PROVIDER, currentId)
		: undefined;
	if (direct && usable(direct)) return direct;
	for (const id of PREFERRED_MODELS) {
		const model = registry.find(OPENAI_CODEX_PROVIDER, id);
		if (model && usable(model)) return model;
	}
	return registry.getAvailable().find(usable) ?? registry.getAll().find(usable);
}

export function resolveAuthModel(
	ctx: ExtensionContext,
	allowConfiguredProvider?: AllowConfiguredCodexToolProvider,
	isConfiguredCodexTransport?: AllowConfiguredCodexToolProvider,
): Model<Api> {
	const model = ctx.model;
	if (model && isConfiguredCodexTransport?.(model)) return model;
	if (
		model &&
		isResponsesModel(model) &&
		(isCodexTransportModel(model) || allowConfiguredProvider?.(model))
	)
		return model;
	const fallback = resolveOpenAICodexAuthModel(ctx);
	if (fallback) return fallback;
	throw new Error(codexLoginDiagnostic());
}

function resolveConfiguredResponsesUrl(
	modelBaseUrl: string | undefined,
): string {
	const base = modelBaseUrl?.trim().replace(/\/+$/, "");
	if (!base) throw new Error("Configured Responses provider has no base URL");
	return base.endsWith("/responses") ? base : base + "/responses";
}

export async function resolveCodexToolProvider(
	ctx: ExtensionContext,
	allowConfiguredProvider?: AllowConfiguredCodexToolProvider,
	isConfiguredCodexTransport?: AllowConfiguredCodexToolProvider,
): Promise<CodexToolProvider> {
	const model = resolveAuthModel(
		ctx,
		allowConfiguredProvider,
		isConfiguredCodexTransport,
	);
	const auth = await ctx.modelRegistry
		.getApiKeyAndHeaders(model)
		.catch((error) => {
			throw codexProviderFailure(error, isOpenAICodexModel(model));
		});
	if (!auth.ok) {
		throw codexProviderFailure(
			new Error(auth.error),
			isOpenAICodexModel(model),
		);
	}
	const resolvedBaseUrl = auth.baseUrl ?? model.baseUrl;
	const codexTransport = isCodexTransportModel(
		model,
		isConfiguredCodexTransport,
	);
	const authorization = headerValue(auth.headers, "Authorization")
		?.match(/^Bearer\s+(.+)$/i)?.[1]
		?.trim();
	const token = codexTransport
		? (auth.apiKey ?? authorization)
		: (authorization ?? auth.apiKey);
	if (!token)
		throw new Error(
			isOpenAICodexModel(model)
				? codexLoginDiagnostic()
				: "Provider auth unavailable. Ask the user to check access for the configured provider.",
		);
	const baseUrl = codexTransport
		? resolveCodexApiProviderBaseUrl(resolvedBaseUrl)
		: resolvedBaseUrl?.trim().replace(/\/+$/, "");
	if (!baseUrl)
		throw new Error("Configured Responses provider has no base URL");
	const responsesUrl = codexTransport
		? resolveCodexResponsesUrl(baseUrl)
		: resolveConfiguredResponsesUrl(baseUrl);
	return {
		authProvider: model.provider,
		route: codexTransport ? "openai-codex" : "configured-responses",
		baseUrl,
		responsesUrl,
		searchUrl: resolveCodexSearchUrl(responsesUrl),
		model: model.id,
		token,
		accountId:
			headerValue(auth.headers, "chatgpt-account-id") ??
			(codexTransport
				? extractAccountId(token, isOpenAICodexModel(model))
				: ""),
	};
}
