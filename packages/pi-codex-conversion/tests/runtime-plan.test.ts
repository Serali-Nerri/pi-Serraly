import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_CODEX_CONVERSION_CONFIG } from "../src/adapter/activation/config.ts";
import { normalizeExecutionMode } from "../src/adapter/activation/execution-mode.ts";
import { withModelScopeOverride } from "../src/adapter/activation/model-scope.ts";
import { resolveAdapterRuntimePlan } from "../src/adapter/activation/runtime-plan.ts";
import { NESTED_ADAPTER_TOOL_NAMES } from "../src/adapter/activation/tool-set.ts";

test("Automatic scope keeps default Codex models and explicit On Responses models on the adapter", () => {
	const config = structuredClone(DEFAULT_CODEX_CONVERSION_CONFIG);
	config.executionMode = "ts";
	config.scope.mode = "automatic";
	config.scope.modelOverrides = withModelScopeOverride(
		{},
		{ provider: "configured-proxy", id: "gpt-4.1" },
		true,
	);

	const codexPlan = resolveAdapterRuntimePlan(
		{
			model: modelDescriptor(
				"openai-codex",
				"openai-codex-responses",
				"gpt-6.2-sol",
			),
		},
		config,
	);
	assert.deepEqual(
		{
			kind: codexPlan.kind,
			toolNames: codexPlan.toolNames,
			nestedToolNames:
				codexPlan.kind === "inactive" ? undefined : codexPlan.nestedToolNames,
			configuredResponsesModel: codexPlan.configuredResponsesModel,
			codexOrConfiguredResponses: codexPlan.codexOrConfiguredResponses,
		},
		{
			kind: "ts",
			toolNames: ["exec", "wait", "notebook"],
			nestedToolNames: NESTED_ADAPTER_TOOL_NAMES,
			configuredResponsesModel: false,
			codexOrConfiguredResponses: true,
		},
	);

	const proxyPlan = resolveAdapterRuntimePlan(
		{
			model: modelDescriptor("configured-proxy", "openai-responses", "gpt-4.1"),
		},
		config,
	);
	assert.deepEqual(
		{
			kind: proxyPlan.kind,
			toolNames: proxyPlan.toolNames,
			configuredResponsesModel: proxyPlan.configuredResponsesModel,
			codexOrConfiguredResponses: proxyPlan.codexOrConfiguredResponses,
		},
		{
			kind: "ts",
			toolNames: ["exec", "wait", "notebook"],
			configuredResponsesModel: true,
			codexOrConfiguredResponses: true,
		},
	);

	const ordinaryPlan = resolveAdapterRuntimePlan(
		{
			model: modelDescriptor(
				"anthropic",
				"anthropic-messages",
				"claude-sonnet",
			),
		},
		config,
	);
	assert.deepEqual(
		{ kind: ordinaryPlan.kind, toolNames: ordinaryPlan.toolNames },
		{ kind: "inactive", toolNames: [] },
	);
});

test("Selected models scope and explicit Off/Default rules control activation and legacy normal migrates to vm", () => {
	assert.equal(DEFAULT_CODEX_CONVERSION_CONFIG.executionMode, "vm");
	assert.equal(normalizeExecutionMode("normal"), "vm");

	const codexModel = modelDescriptor(
		"openai-codex",
		"openai-codex-responses",
		"gpt-6.2-sol",
	);
	const customModel = modelDescriptor(
		"configured-proxy",
		"openai-responses",
		"gpt-6-sol",
	);

	const selectedConfig = structuredClone(DEFAULT_CODEX_CONVERSION_CONFIG);
	selectedConfig.scope.mode = "selected";
	selectedConfig.scope.modelOverrides = withModelScopeOverride(
		{},
		{ provider: "configured-proxy", id: "gpt-6-sol" },
		true,
	);
	assert.equal(
		resolveAdapterRuntimePlan({ model: codexModel }, selectedConfig).kind,
		"inactive",
	);
	assert.equal(
		resolveAdapterRuntimePlan({ model: customModel }, selectedConfig).kind,
		"vm",
	);

	const offConfig = structuredClone(DEFAULT_CODEX_CONVERSION_CONFIG);
	offConfig.scope.mode = "all";
	offConfig.scope.modelOverrides = withModelScopeOverride(
		{},
		{ provider: "openai-codex", id: "gpt-6.2-sol" },
		false,
	);
	assert.equal(
		resolveAdapterRuntimePlan({ model: codexModel }, offConfig).kind,
		"inactive",
	);

	const defaultRuleConfig = structuredClone(DEFAULT_CODEX_CONVERSION_CONFIG);
	defaultRuleConfig.scope.mode = "automatic";
	defaultRuleConfig.scope.modelOverrides = withModelScopeOverride(
		{},
		{ provider: "openai-codex", id: "gpt-6.2-sol" },
		null,
	);
	assert.equal(
		resolveAdapterRuntimePlan({ model: codexModel }, defaultRuleConfig).kind,
		"vm",
	);
});

function modelDescriptor(
	provider: string,
	api: string,
	id: string,
): ExtensionContext["model"] {
	return {
		provider,
		api,
		id,
		baseUrl: "https://example.test",
	} as unknown as ExtensionContext["model"];
}
