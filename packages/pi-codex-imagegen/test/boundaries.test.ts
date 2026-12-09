import assert from "node:assert/strict";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach, type TestContext } from "node:test";
import type { Api, Model, ProviderHeaders } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveCodexToolProvider } from "../src/codex-runtime/resolve.js";
import { generateImageArtifacts } from "../src/execute.js";
import { writeImagegenSettings } from "../src/settings.js";

const png =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOwcQv4DwADZgHSv0nC4AAAAABJRU5ErkJggg==";
const usage = { input_tokens: 2, output_tokens: 3, total_tokens: 5 };
const claim = "https://api.openai.com/auth";
let workspace: string;
let cwd: string;
let previousAgentDir: string | undefined;

beforeEach(() => {
	workspace = mkdtempSync(join(tmpdir(), "imagegen-boundaries-"));
	cwd = join(workspace, "project");
	mkdirSync(cwd);
	previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
	process.env["PI_CODING_AGENT_DIR"] = join(workspace, "agent");
});

afterEach(() => {
	if (previousAgentDir === undefined) delete process.env["PI_CODING_AGENT_DIR"];
	else process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
	rmSync(workspace, { recursive: true, force: true });
});

async function imageApi(t: TestContext) {
	let body = "";
	const server = createServer((request, response) => {
		request.resume();
		response.setHeader("Content-Type", "application/json");
		response.end(body);
	});
	t.after(() => {
		server.closeAllConnections();
		return new Promise<void>((resolve, reject) => {
			server.close((error) => (error ? reject(error) : resolve()));
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address === "object");
	writeImagegenSettings({
		access: "openai",
		api: {
			baseUrl: "http://127.0.0.1:" + address.port,
			model: "fixture-image",
			quality: "auto",
			complexity: "high",
		},
	});
	const modelRegistry = {
		getApiKeyForProvider: () => Promise.resolve("fixture-key"),
	} satisfies Pick<ExtensionContext["modelRegistry"], "getApiKeyForProvider">;
	const context = { cwd, modelRegistry } as unknown as ExtensionContext;
	return (response: string) => {
		body = response;
		return generateImageArtifacts(
			{ prompt: "a test pixel" },
			context,
			t.signal,
			false,
			{},
		);
	};
}

test(
	"invalid image response JSON reports a decode error",
	{ timeout: 10_000 },
	async (t) => {
		const generate = await imageApi(t);
		await assert.rejects(generate("{"), {
			message: "failed to decode image generation response",
		});
	},
);

test(
	"missing and empty image data is rejected and billable usage survives",
	{ timeout: 10_000 },
	async (t) => {
		const generate = await imageApi(t);
		const message = "image generation returned no image data";
		await assert.rejects(generate("{}"), { message });
		for (const data of [undefined, [], [{ b64_json: "" }], [{ b64_json: 2 }]]) {
			const result = await generate(JSON.stringify({ data, usage }));
			assert.ok("error" in result);
			assert.ok(result.error instanceof Error);
			assert.equal(result.error.message, message);
			assert.equal(result.usage.totalTokens, 5);
		}
		assert.equal(existsSync(join(cwd, ".pi/openai-codex-images")), false);
	},
);

test(
	"invalid metadata returns billable usage without creating artifacts",
	{ timeout: 10_000 },
	async (t) => {
		const generate = await imageApi(t);
		for (const metadata of [
			{ size: 123 },
			{ background: true },
			{ quality: {} },
		]) {
			const result = await generate(
				JSON.stringify({ data: [{ b64_json: png }], usage, ...metadata }),
			);
			assert.ok("error" in result);
			assert.ok(result.error instanceof Error);
			assert.equal(
				result.error.message,
				"image generation returned invalid response metadata",
			);
			assert.equal(result.usage.totalTokens, 5);
			assert.equal(existsSync(join(cwd, ".pi/openai-codex-images")), false);
		}
	},
);

test(
	"nullable metadata and provider fields do not prevent PNG output or usage",
	{ timeout: 10_000 },
	async (t) => {
		const generate = await imageApi(t);
		const result = await generate(
			JSON.stringify({
				data: [{ b64_json: png, provider_field: true }],
				background: null,
				size: null,
				quality: null,
				created: 1,
				usage,
			}),
		);
		if ("error" in result) throw result.error;
		assert.equal(result.usage?.totalTokens, 5);
		assert.equal(result.details.background, null);
		assert.equal(result.details.size, null);
		assert.equal(result.details.quality, null);
		assert.match(
			result.details.path,
			/^\.pi[\\/]openai-codex-images[\\/].+\.png$/,
		);
		assert.deepEqual(
			readFileSync(join(cwd, result.details.path)),
			Buffer.from(png, "base64"),
		);
	},
);

function providerContext(
	token: string,
	provider: string,
	headers?: ProviderHeaders,
	api: Api = "openai-codex-responses",
) {
	const model: Model<Api> = {
		api,
		provider,
		baseUrl: "https://fixture.invalid",
		id: "fixture",
		name: "Fixture",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 10_000,
		maxTokens: 100,
	};
	const modelRegistry = {
		getApiKeyAndHeaders: () =>
			Promise.resolve({
				ok: true as const,
				apiKey: token,
				...(headers ? { headers } : {}),
			}),
	} satisfies Pick<ExtensionContext["modelRegistry"], "getApiKeyAndHeaders">;
	return { model, modelRegistry } as unknown as ExtensionContext;
}

function tokenWithPayload(payload: string): string {
	return "e30." + Buffer.from(payload).toString("base64url") + ".fixture";
}

test("Codex provider resolves a valid account claim", async () => {
	const token = tokenWithPayload(
		JSON.stringify({
			[claim]: { chatgpt_account_id: "fixture-account", extra: true },
			other: "provider field",
		}),
	);
	const provider = await resolveCodexToolProvider(
		providerContext(token, "openai-codex"),
	);
	assert.equal(provider.accountId, "fixture-account");
});

test("invalid account claims get route-specific diagnostics without leaking claims", async () => {
	const invalidTokens = [
		...[
			null,
			{ private: "fixture-secret" },
			{ [claim]: { chatgpt_account_id: 42 } },
			{ [claim]: { chatgpt_account_id: "" } },
		].map((value) => tokenWithPayload(JSON.stringify(value))),
		tokenWithPayload('{"private": "fixture-secret"'),
		"fixture-secret",
	];
	for (const token of invalidTokens) {
		await assert.rejects(
			resolveCodexToolProvider(providerContext(token, "openai-codex")),
			{
				message: "Ask the user to sign in to OpenAI Codex separately.",
			},
		);
		await assert.rejects(
			resolveCodexToolProvider(providerContext(token, "fixture")),
			{
				message:
					"Account identity unavailable. Ask the user to check configured provider access.",
			},
		);
	}
});

test("an explicit account header bypasses claim parsing, and other Responses routes need no claim", async () => {
	const withHeader = providerContext("not-a-jwt", "openai-codex", {
		"ChatGPT-Account-Id": "from-header",
	});
	assert.equal(
		(await resolveCodexToolProvider(withHeader)).accountId,
		"from-header",
	);
	const plain = providerContext(
		"not-a-jwt",
		"fixture",
		undefined,
		"openai-responses",
	);
	assert.equal(
		(await resolveCodexToolProvider(plain, () => true)).accountId,
		"",
	);
});
