import assert from "node:assert/strict";
import test from "node:test";
import {
	CombinedAutocompleteProvider,
	type AutocompleteProvider,
} from "@earendil-works/pi-tui";
import { createMentionAutocomplete } from "../src/mentions/autocomplete.js";
import type { CatalogSkill } from "../src/discovery.js";

const options = { signal: new AbortController().signal };
const skills: CatalogSkill[] = ["a-b", "ab-more", "ab"].map((name) => ({
	name,
	description: "First line\nSecond line",
	baseDir: "",
	filePath: "",
	category: undefined,
	sourceInfo: { scope: "user" },
	disableModelInvocation: name === "ab",
}));

test("ranks exact, prefix, and fuzzy matches, including skills hidden from the model catalog", async () => {
	const base = new CombinedAutocompleteProvider([], process.cwd());
	const provider = createMentionAutocomplete({
		listForUserMention: () => skills,
	})(base);
	assert.deepEqual(provider.triggerCharacters, ["$"]);
	const line = "用$AB";
	const suggestions = await provider.getSuggestions(
		[line],
		0,
		line.length,
		options,
	);
	assert.equal(suggestions?.prefix, "$AB");
	assert.deepEqual(
		suggestions?.items.map((item) => item.value),
		["$ab", "$ab-more", "$a-b"],
	);
	const item = suggestions?.items[0];
	assert.deepEqual(item, {
		label: "$ab",
		value: "$ab",
		description: "[user] First line Second line",
	});
	assert.ok(item);
	assert.deepEqual(
		provider.applyCompletion(
			["用$ABmore and review"],
			0,
			line.length,
			item,
			"$AB",
		),
		{
			lines: ["用$ab and review"],
			cursorLine: 0,
			cursorCol: 5,
		},
	);
	assert.equal(
		provider.shouldTriggerFileCompletion?.([line], 0, line.length),
		true,
	);
	assert.equal(
		provider.shouldTriggerFileCompletion?.(["https://x/$AB"], 0, 13),
		true,
	);
});

test("hides only slash-menu skill names and preserves command arguments", async () => {
	const base = new CombinedAutocompleteProvider(
		[
			{ name: "skill:ab" },
			{
				name: "review",
				getArgumentCompletions: () => [
					{ label: "skill:arg", value: "skill:arg" },
				],
			},
		],
		process.cwd(),
	);
	const provider = createMentionAutocomplete({
		listForUserMention: () => skills,
	})(base);
	const suggestions = await provider.getSuggestions(["/"], 0, 1, options);
	assert.deepEqual(
		suggestions?.items.map((item) => item.value),
		["review"],
	);
	assert.equal(await provider.getSuggestions(["/skill:"], 0, 7, options), null);
	const nonbreakingSpace = "/skill:\u00a0";
	const native = await base.getSuggestions(
		[nonbreakingSpace],
		0,
		nonbreakingSpace.length,
		options,
	);
	assert.equal(native?.items[0]?.value, "skill:ab");
	assert.equal(
		await provider.getSuggestions(
			[nonbreakingSpace],
			0,
			nonbreakingSpace.length,
			options,
		),
		null,
	);
	const args = await provider.getSuggestions(["/review "], 0, 8, options);
	const item = args?.items[0];
	assert.equal(item?.value, "skill:arg");
	assert.ok(item);
	assert.deepEqual(
		provider.applyCompletion(["/review "], 0, 8, item, ""),
		base.applyCompletion(["/review "], 0, 8, item, ""),
	);
});

test("forced Tab completion is handled by the mention provider, including a query with no matches", async () => {
	const base: AutocompleteProvider = {
		async getSuggestions() {
			assert.fail("a forced mention must not request file suggestions");
		},
		applyCompletion(lines, cursorLine, cursorCol) {
			return { lines, cursorLine, cursorCol };
		},
		shouldTriggerFileCompletion() {
			return false;
		},
	};
	const provider = createMentionAutocomplete({
		listForUserMention: () => skills,
	})(base);
	const force = { ...options, force: true };
	assert.equal(provider.shouldTriggerFileCompletion?.(["用$t"], 0, 3), true);
	assert.equal(await provider.getSuggestions(["用$t"], 0, 3, force), null);
	const suggestions = await provider.getSuggestions(["用$a"], 0, 3, force);
	assert.equal(suggestions?.prefix, "$a");
	assert.ok(suggestions?.items.some(({ value }) => value === "$ab"));
});

test("delegates file completion and wraps a fresh provider after a UI reset", () => {
	const base: AutocompleteProvider = {
		async getSuggestions() {
			return null;
		},
		applyCompletion(lines, cursorLine, cursorCol) {
			return { lines, cursorLine, cursorCol };
		},
		shouldTriggerFileCompletion() {
			return false;
		},
	};
	const wrap = createMentionAutocomplete({ listForUserMention: () => skills });
	const first = wrap(base);
	assert.equal(first.shouldTriggerFileCompletion?.(["ordinary"], 0, 8), false);
	assert.equal(wrap(first), first);
	const resetProvider = wrap(
		new CombinedAutocompleteProvider([], process.cwd()),
	);
	assert.notEqual(resetProvider, first);
	assert.equal(
		resetProvider.shouldTriggerFileCompletion?.(["ordinary"], 0, 8),
		true,
	);
});
