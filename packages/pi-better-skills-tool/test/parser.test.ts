import assert from "node:assert/strict";
import test from "node:test";
import { parseMentions } from "../src/mentions/parser.js";

test("mentions are ordered, deduplicated, and retain source offsets", () => {
	const text = "用$tdd和$debug-v2审查，再用$tdd。";
	const first = text.indexOf("$tdd");
	const second = text.indexOf("$debug-v2");
	assert.deepEqual(parseMentions(text), [
		{ name: "tdd", raw: "$tdd", start: first, end: first + 4 },
		{ name: "debug-v2", raw: "$debug-v2", start: second, end: second + 9 },
	]);
	assert.deepEqual(
		parseMentions("$tdd").map(({ name }) => name),
		["tdd"],
	);
});

test("rejects escaped, embedded, uppercase, and incomplete slugs", () => {
	const text = String.raw`foo$tdd \$tdd $$tdd https://example.com/$tdd _$tdd $PATH $tddV2 $tdd_extra $tdd--v2 $tdd- ($tdd-v2)`;
	assert.deepEqual(
		parseMentions(text).map(({ name }) => name),
		["tdd-v2"],
	);
});

test("skips inline code and matching backtick and tilde fences", () => {
	const text = [
		"`$inline` then ```$inside```",
		"  ```` sh",
		"$backticks",
		"  ```",
		"$still-fenced",
		"  ````",
		"$after-ticks",
		"~~~text $info",
		"$tilde",
		"~~~",
		"$after-tilde",
	].join("\r\n");
	assert.deepEqual(
		parseMentions(text).map(({ name }) => name),
		["after-ticks", "after-tilde"],
	);
});

test("an unmatched backtick stays literal without unmasking paired inline code", () => {
	const text = "A stray ` before $tdd; ``skip $in-code``, then $review.";
	assert.deepEqual(
		parseMentions(text).map(({ name }) => name),
		["tdd", "review"],
	);
});

test("skips quoted fences and does not pair prose backticks with code inside them", () => {
	const text = [
		"Use $first; there is a stray ` before $second.",
		"> ~~~sh",
		"> $inside-tilde",
		"> ~~~",
		"> > ```sh",
		"> > ` $inside-backticks",
		"> > ```",
		"Then $last.",
	].join("\n");
	assert.deepEqual(
		parseMentions(text).map(({ name }) => name),
		["first", "second", "last"],
	);
});
