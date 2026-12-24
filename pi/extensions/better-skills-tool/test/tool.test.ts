import assert from "node:assert/strict";
import test from "node:test";
import { createSkillsTool, prepareSkillsCodeModeInput } from "../index.js";

test("native Pi accepts string and object commands while Conversion stays freeform", () => {
	const { prepareArguments } = createSkillsTool({ getLoadedSkills: () => [] });
	assert.ok(prepareArguments);
	const params = { command: "read guide" };
	assert.deepEqual(prepareArguments("read guide"), params);
	assert.deepEqual(prepareArguments(params), params);
	assert.deepEqual(prepareArguments({}), {});
	assert.throws(() => prepareArguments({ command: [] }));

	assert.deepEqual(prepareSkillsCodeModeInput("read guide"), params);
	assert.deepEqual(prepareSkillsCodeModeInput(undefined), {});
	assert.throws(() => prepareSkillsCodeModeInput(params));
});
