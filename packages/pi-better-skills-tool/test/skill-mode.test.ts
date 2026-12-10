import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionUIContext,
	loadSkillsFromDir,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
	CURSOR_MARKER,
	stripTerminalSequences,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { SkillIndex } from "../src/mentions/index-store.js";
import { registerSkillModeCommand } from "../src/mode/command.js";
import { SkillModePickerComponent } from "../src/mode/picker.js";
import {
	formatSkillModeSection,
	readActiveSkillMode,
	SKILL_MODE_ENTRY_TYPE,
} from "../src/mode/state.js";

function skillFixture(t: TestContext) {
	const cwd = mkdtempSync(join(tmpdir(), "better-skills-mode-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const skillRoot = join(cwd, "skills");
	const review = join(skillRoot, "alpha");
	const manual = join(skillRoot, "poteto-mode");
	const outside = join(cwd, "outside");
	for (const dir of [join(review, "references"), manual, outside])
		mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(review, "SKILL.md"),
		"---\nname: alpha\ndescription: Review database migrations\n---\n\nReview instructions.",
	);
	writeFileSync(
		join(manual, "SKILL.md"),
		"---\nname: poteto-mode\ndescription: A manual mode\ndisable-model-invocation: true\n---\n\nPoteto instructions.",
	);
	writeFileSync(join(review, "references", "guide.md"), "Guide body.");
	writeFileSync(join(manual, "reference.md"), "Manual reference.");
	writeFileSync(join(outside, "excluded.md"), "Outside the package.");
	symlinkSync(outside, join(review, "references", "outside"), "junction");
	const { skills } = loadSkillsFromDir({ dir: skillRoot, source: "user" });
	const index = new SkillIndex();
	index.updateFromSystemPrompt(skills, cwd);
	return { cwd, skills, index, review, manual };
}

test("the latest valid entry on a branch sets or clears skill mode", () => {
	const session = SessionManager.inMemory();
	const active = () => readActiveSkillMode(session.getBranch());
	assert.equal(active(), null);
	session.appendCustomEntry(SKILL_MODE_ENTRY_TYPE, "alpha");
	assert.equal(active(), "alpha");
	session.appendCustomEntry(SKILL_MODE_ENTRY_TYPE, null);
	assert.equal(active(), null);
	session.appendCustomEntry(SKILL_MODE_ENTRY_TYPE, "alpha");
	session.appendCustomEntry(SKILL_MODE_ENTRY_TYPE, "beta");
	session.appendCustomEntry("unrelated", "gamma");
	for (const malformed of ["", undefined, 3, { mode: "gamma" }])
		session.appendCustomEntry(SKILL_MODE_ENTRY_TYPE, malformed);
	assert.equal(active(), "beta");
});

test("mode sections use the skill body and a confined relative inventory", (t) => {
	const { index, review, manual } = skillFixture(t);
	const section = formatSkillModeSection(index, "alpha");
	assert.ok(section);
	assert.match(section, /^Active skill mode: alpha\./);
	assert.ok(
		section.includes(
			'<skill name="alpha" location="' + join(review, "SKILL.md") + '">',
		),
	);
	assert.ok(section.includes("References are relative to " + review + "."));
	assert.match(section, /Review instructions\./);
	assert.match(section, /- references\/guide\.md/);
	assert.match(section, /skills read alpha <reference>/);
	assert.doesNotMatch(
		section,
		/description:|Guide body|outside\/|excluded\.md|- SKILL\.md/,
	);

	const manualSection = formatSkillModeSection(index, "poteto-mode");
	assert.ok(manualSection);
	assert.match(manualSection, /Poteto instructions\./);
	assert.match(manualSection, /- reference\.md/);
	assert.doesNotMatch(manualSection, /skills read|disable-model-invocation/);
	assert.equal(formatSkillModeSection(index, "not-loaded"), undefined);
	const manualPath = join(manual, "SKILL.md");
	rmSync(manualPath);
	assert.equal(formatSkillModeSection(index, "poteto-mode"), undefined);
	mkdirSync(manualPath);
	assert.equal(formatSkillModeSection(index, "poteto-mode"), undefined);
});

function pickerFixture(t: TestContext) {
	const { index } = skillFixture(t);
	const choices: (string | null | undefined)[] = [];
	const requestRender = t.mock.fn();
	const picker = new SkillModePickerComponent(
		{ requestRender },
		{ fg: (_color, text) => text },
		index.listForUserMention(),
		"poteto-mode",
		(value) => choices.push(value),
		() => choices.push(undefined),
	);
	return { picker, choices, requestRender };
}

test("picker renders with IME focus, preselects the active mode and handles navigation", (t) => {
	const { picker, choices } = pickerFixture(t);
	const width = 72;
	const lines = picker.render(width);
	assert.ok(lines[0]?.startsWith("─"));
	assert.ok(lines.every((line) => visibleWidth(line) <= width));
	const rendered = lines.join("\n");
	assert.match(rendered, /Skill mode · poteto-mode/);
	assert.match(stripTerminalSequences(rendered), /Filter skills\.\.\./);
	assert.match(rendered, /^  Turn off +poteto-mode$/m);
	assert.match(rendered, /→ poteto-mode +\(active\) A manual mode/);
	assert.match(rendered, /Enter to select · Esc to cancel/);
	assert.ok(rendered.indexOf("Turn off") < rendered.indexOf("alpha"));
	assert.ok(!rendered.includes(CURSOR_MARKER));

	picker.focused = true;
	assert.ok(picker.render(width).some((line) => line.includes(CURSOR_MARKER)));
	picker.focused = false;
	assert.ok(!picker.render(width).some((line) => line.includes(CURSOR_MARKER)));
	picker.handleInput("\x1b[A");
	assert.ok(picker.render(width).some((line) => line.includes("→ alpha")));
	picker.handleInput("\x1b[B");
	picker.handleInput("\r");
	picker.handleInput("\x1b");
	assert.deepEqual(choices, ["poteto-mode", undefined]);
});

test("picker fuzzy-matches names and descriptions, including the off item", (t) => {
	const { picker, choices, requestRender } = pickerFixture(t);
	for (const query of ["ptt", "database migr", "off", "turn off", "zzzz"]) {
		picker.handleInput("\x15");
		for (const key of query) picker.handleInput(key);
		picker.handleInput("\r");
	}
	assert.deepEqual(choices, ["poteto-mode", "alpha", null, null]);
	assert.match(picker.render(72).join("\n"), /No matching skills/);
	assert.ok(requestRender.mock.callCount() > 0);
});

test("picker fits inside a short terminal and keeps the selected skill visible", (t) => {
	const { index } = skillFixture(t);
	const alpha = index.resolveByName("alpha");
	assert.ok(alpha);
	const skills = Array.from({ length: 12 }, (_, i) => ({
		...alpha,
		name: `alpha-${i}`,
	}));
	const terminal = { rows: 12 };
	const picker = new SkillModePickerComponent(
		{ terminal, requestRender() {} },
		{ fg: (_color, text) => text },
		skills,
		"alpha-9",
		() => {},
		() => {},
	);
	const lines = picker.render(72);
	assert.ok(
		lines.length <= terminal.rows - 2,
		`picker rendered ${lines.length} rows`,
	);
	assert.match(lines.join("\n"), /→ alpha-9/);
	assert.match(lines.join("\n"), /Enter to select/);
});

function registeredModeCommand(index: SkillIndex, session: SessionManager) {
	const commands = new Map<
		string,
		Parameters<ExtensionAPI["registerCommand"]>[1]
	>();
	const pi: Pick<ExtensionAPI, "registerCommand" | "appendEntry"> = {
		registerCommand(name, command) {
			commands.set(name, command);
		},
		appendEntry(customType, data) {
			session.appendCustomEntry(customType, data);
		},
	};
	registerSkillModeCommand(pi as ExtensionAPI, index);
	const command = commands.get("skill-mode");
	assert.ok(command);
	return command;
}

test("slash completion suggests off and loaded skills for a single argument", async (t) => {
	const { index } = skillFixture(t);
	const { getArgumentCompletions: complete } = registeredModeCommand(
		index,
		SessionManager.inMemory(),
	);
	assert.ok(complete);
	assert.deepEqual(
		(await complete(""))?.map(({ value }) => value),
		["off", "alpha", "poteto-mode"],
	);
	assert.deepEqual(
		(await complete("  PTT  "))?.map(({ value }) => value),
		["poteto-mode"],
	);
	assert.equal(await complete("off another"), null);
	assert.equal(await complete("zzzz"), null);
});

function commandFixture(t: TestContext, mode: ExtensionCommandContext["mode"]) {
	const { cwd, skills, review } = skillFixture(t);
	const session = SessionManager.inMemory(cwd);
	const { handler } = registeredModeCommand(new SkillIndex(), session);
	const notify = t.mock.fn<ExtensionUIContext["notify"]>();
	const custom = t.mock.fn<ExtensionUIContext["custom"]>();
	const ui: Pick<ExtensionUIContext, "notify" | "custom"> = { notify, custom };
	const isIdle = t.mock.fn(() => true);
	const ctx: Pick<
		ExtensionCommandContext,
		| "cwd"
		| "hasUI"
		| "mode"
		| "sessionManager"
		| "getSystemPromptOptions"
		| "isIdle"
		| "ui"
	> = {
		cwd,
		mode,
		hasUI: mode === "tui" || mode === "rpc",
		sessionManager: session,
		getSystemPromptOptions: () => ({ cwd, skills }),
		isIdle,
		ui: ui as ExtensionUIContext,
	};
	const run = (args: string) => handler(args, ctx as ExtensionCommandContext);
	return { session, notify, custom, isIdle, run, review };
}

test("headless command reports mode, validates arguments, and can disable a missing skill", async (t) => {
	const { session, notify, isIdle, run } = commandFixture(t, "print");
	session.appendCustomEntry(SKILL_MODE_ENTRY_TYPE, "not-loaded");
	await run("   ");
	await run("alpha poteto-mode");
	await run("unknown");
	assert.equal(session.getEntries().length, 1);
	assert.deepEqual(
		notify.mock.calls.map(({ arguments: args }) => args),
		[
			["Skill mode: not-loaded", "info"],
			["Usage: /skill-mode [<skill-name>|off]", "warning"],
			['Skill "unknown" is not loaded. Active mode unchanged.', "warning"],
		],
	);

	await run(" off ");
	assert.equal(readActiveSkillMode(session.getBranch()), null);
	await run("");
	assert.deepEqual(notify.mock.calls.at(-1)?.arguments, [
		"Skill mode: off",
		"info",
	]);
	isIdle.mock.mockImplementation(() => false);
	await run(" poteto-mode ");
	assert.equal(readActiveSkillMode(session.getBranch()), "poteto-mode");
	assert.deepEqual(notify.mock.calls.at(-1)?.arguments, [
		"Skill mode: poteto-mode (takes effect on next turn)",
		"info",
	]);
});

test("slash command pins a skill selected through dollar autocomplete", async (t) => {
	const { session, run } = commandFixture(t, "print");
	await run("$alpha");
	assert.equal(readActiveSkillMode(session.getBranch()), "alpha");
	await run("$");
	assert.equal(session.getEntries().length, 1);
});

test("bare RPC command reports the mode without opening the picker", async (t) => {
	const { session, run, notify, custom } = commandFixture(t, "rpc");
	session.appendCustomEntry(SKILL_MODE_ENTRY_TYPE, "poteto-mode");
	await run("");
	assert.equal(custom.mock.callCount(), 0);
	assert.deepEqual(notify.mock.calls[0]?.arguments, [
		"Skill mode: poteto-mode",
		"info",
	]);
	assert.equal(session.getEntries().length, 1);
});

test("slash command warns without changing mode if the requested skill file is gone", async (t) => {
	const { session, run, notify, review } = commandFixture(t, "print");
	session.appendCustomEntry(SKILL_MODE_ENTRY_TYPE, "poteto-mode");
	rmSync(join(review, "SKILL.md"));
	await run("alpha");
	assert.equal(session.getEntries().length, 1);
	assert.deepEqual(notify.mock.calls[0]?.arguments, [
		'Skill "alpha" is not loaded. Active mode unchanged.',
		"warning",
	]);
});
