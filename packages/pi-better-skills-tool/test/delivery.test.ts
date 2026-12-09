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
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import {
	createMentionMessage,
	deliverStreamingMentions,
} from "../src/mentions/delivery.js";
import { SkillIndex } from "../src/mentions/index-store.js";

function skillsFixture(t: TestContext) {
	const cwd = mkdtempSync(join(tmpdir(), "better-skills-delivery-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const alpha = join(cwd, "alpha");
	const manual = join(cwd, "manual");
	const outside = join(cwd, "outside");
	for (const dir of [
		join(alpha, "references"),
		join(alpha, "scripts"),
		join(alpha, "assets"),
		join(alpha, "playbooks"),
		manual,
		outside,
	]) {
		mkdirSync(dir, { recursive: true });
	}
	writeFileSync(
		join(alpha, "SKILL.md"),
		'---\nname: alpha\ndescription: "Alpha summary" # Valid YAML comment\n---\n\nAlpha instructions.\n',
	);
	writeFileSync(
		join(manual, "SKILL.md"),
		"---\nname: manual\ndescription: Manual summary\ndisable-model-invocation: true\n---\n\nManual instructions.\n",
	);
	writeFileSync(join(alpha, "references", "guide.md"), "Reference details.");
	writeFileSync(join(alpha, "scripts", "run.sh"), "echo sample\n");
	writeFileSync(join(alpha, "assets", "sample.json"), "{}\n");
	writeFileSync(join(alpha, "playbooks", "feature.md"), "Feature playbook.");
	writeFileSync(join(alpha, "worker.md"), "Worker instructions.");
	writeFileSync(join(manual, "reference.md"), "Manual reference.");
	writeFileSync(join(outside, "secret.md"), "Outside the skill package.");
	symlinkSync(outside, join(alpha, "references", "outside"), "junction");
	const index = new SkillIndex();
	index.updateFromSystemPrompt(
		loadSkillsFromDir({ dir: cwd, source: "user" }).skills,
		cwd,
	);
	return { index, alpha, manual };
}

test("delivers ordered skill blocks with confined relative inventories", (t) => {
	const { index, alpha } = skillsFixture(t);
	const message = createMentionMessage(index, "$manual $alpha $manual");
	assert.equal(message?.customType, "better-skills:mention");
	assert.equal(message?.display, true);
	assert.deepEqual(message?.details.names, ["manual", "alpha"]);
	assert.ok(
		message?.content.includes(
			'<skill name="alpha" location="' + join(alpha, "SKILL.md") + '">',
		),
	);
	assert.ok(
		message.content.includes("References are relative to " + alpha + "."),
	);
	assert.match(message.content, /Manual instructions\./);
	assert.match(message.content, /Alpha instructions\./);
	assert.match(message.content, /- references\/guide\.md/);
	assert.match(message.content, /- scripts\/run\.sh/);
	assert.match(message.content, /- assets\/sample\.json/);
	assert.match(message.content, /- playbooks\/feature\.md/);
	assert.match(message.content, /- worker\.md/);
	assert.match(message.content, /- reference\.md/);
	assert.match(message.content, /skills read alpha <reference>/);
	assert.doesNotMatch(
		message.content,
		/Outside the skill|outside\/|Reference details|Alpha summary|Valid YAML comment|disable-model-invocation|skills read manual|- SKILL\.md/,
	);
	assert.equal(createMentionMessage(index, "$alpha-v2 $unknown"), undefined);
	assert.deepEqual(createMentionMessage(index, "$manual $alpha"), message);
});

test("a deleted skill does not drop sibling mentions", (t) => {
	const { index, manual } = skillsFixture(t);
	rmSync(join(manual, "SKILL.md"));
	const message = createMentionMessage(index, "$manual $alpha");
	assert.deepEqual(message?.details.names, ["alpha"]);
	assert.match(message?.content ?? "", /Alpha instructions\./);
});

test("a skill from the global .agents directory lists files without a model-tool hint", (t) => {
	const home = mkdtempSync(join(tmpdir(), "better-skills-home-"));
	const originalHome = process.env["HOME"];
	process.env["HOME"] = home;
	t.after(() => {
		if (originalHome === undefined) delete process.env["HOME"];
		else process.env["HOME"] = originalHome;
		rmSync(home, { recursive: true, force: true });
	});
	const root = join(home, ".agents", "skills");
	const directory = join(root, "hidden");
	mkdirSync(directory, { recursive: true });
	writeFileSync(
		join(directory, "SKILL.md"),
		"---\nname: hidden\ndescription: Local skill\n---\n\nHidden instructions.",
	);
	writeFileSync(join(directory, "guide.md"), "Hidden reference.");
	const index = new SkillIndex();
	index.updateFromSystemPrompt(
		loadSkillsFromDir({ dir: root, source: "user" }).skills,
		home,
	);
	const message = createMentionMessage(index, "$hidden");
	assert.ok(message);
	assert.match(message.content, /- guide\.md/);
	assert.doesNotMatch(message.content, /skills read hidden/);
});

test("appends skill context to one steer or follow-up input and leaves idle input alone", (t) => {
	const { index } = skillsFixture(t);
	const event = {
		type: "input",
		text: "Use $manual.",
		source: "extension",
	} as const;
	assert.equal(deliverStreamingMentions(index, event), undefined);
	const payload = createMentionMessage(index, event.text);
	assert.ok(payload);
	for (const streamingBehavior of ["steer", "followUp"] as const) {
		assert.deepEqual(
			deliverStreamingMentions(index, { ...event, streamingBehavior }),
			{
				action: "transform",
				text: `${event.text}\n\n${payload.content}`,
			},
		);
	}
});
