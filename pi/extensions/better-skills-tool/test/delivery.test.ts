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
import { runSkills } from "../src/catalog.js";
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
	const references = join(cwd, "references");
	const outside = join(cwd, "outside");
	for (const dir of [
		join(alpha, "references"),
		join(alpha, "scripts"),
		join(alpha, "assets"),
		join(alpha, "playbooks"),
		manual,
		references,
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
	writeFileSync(
		join(references, "SKILL.md"),
		"---\nname: references\ndescription: Files only\ndisable-model-invocation: true\n---\n",
	);
	writeFileSync(join(references, "guide.md"), "Other guide.");
	writeFileSync(join(outside, "secret.md"), "Outside the skill package.");
	symlinkSync(outside, join(alpha, "references", "outside"), "junction");
	const index = new SkillIndex();
	index.updateFromSystemPrompt(
		loadSkillsFromDir({ dir: cwd, source: "user" }).skills,
		cwd,
	);
	return { index, cwd, alpha, manual };
}

test("delivers ordered skill blocks with confined relative inventories", async (t) => {
	const { index, alpha } = skillsFixture(t);
	const message = await createMentionMessage(index, "$manual $alpha $manual");
	assert.equal(message?.customType, "better-skills:mention");
	assert.equal(message?.display, true);
	assert.deepEqual(message?.details.names, ["manual", "alpha"]);
	assert.ok(
		message?.content.includes(
			'<skill name="alpha" location="' + join(alpha, "SKILL.md") + '">',
		),
	);
	assert.equal(
		message.details.skills[0]?.content,
		"Manual instructions.\n\nSkill files:\n- reference.md",
	);
	assert.match(
		message.details.skills[1]?.content ?? "",
		/^Alpha instructions\.\n\nSkill files:/,
	);
	assert.match(message.content, /- references\/guide\.md/);
	assert.match(message.content, /- scripts\/run\.sh/);
	assert.match(message.content, /- assets\/sample\.json/);
	assert.match(message.content, /- playbooks\/feature\.md/);
	assert.match(message.content, /- worker\.md/);
	assert.match(message.content, /- reference\.md/);
	assert.doesNotMatch(
		message.content,
		/Outside the skill|outside\/|Reference details|Alpha summary|Valid YAML comment|disable-model-invocation|skills read|- SKILL\.md/,
	);
	assert.equal(
		await createMentionMessage(index, "$alpha-v2 $unknown"),
		undefined,
	);
	assert.deepEqual(
		await createMentionMessage(index, "$manual $alpha"),
		message,
	);
});

test("hidden skills are readable by name and reference lookup stays local", async (t) => {
	const { index, cwd } = skillsFixture(t);
	const read = (command: string) =>
		runSkills(command, index.getLoadedSkills(), cwd);
	assert.doesNotMatch((await read("")).output, /manual/);
	assert.doesNotMatch((await read("list")).output, /manual/);
	await assert.rejects(() => read("read missing"), /Available: alpha$/);
	assert.match((await read("read manual")).output, /^Manual instructions\./);
	const reference = await read("read manual reference.md");
	assert.match(reference.output, /^Manual reference\./);
	assert.doesNotMatch(reference.output, /Manual instructions/);
	assert.deepEqual(
		reference.skillReads.reads.map(({ kind }) => kind),
		["reference"],
	);
	await assert.rejects(
		() => read("read alpha reference.md"),
		/Unknown reference .*alpha/,
	);
	await assert.rejects(
		() => read("read manual references/guide.md"),
		/Unknown reference .*manual/,
	);
	await assert.rejects(
		() => read("read manual references/SKILL.md"),
		/Unknown reference .*manual/,
	);
	assert.match(
		(await read("read references guide.md")).output,
		/^Other guide\./,
	);
	assert.match(
		(await read("read manual alpha/references/guide.md")).output,
		/^Reference details\./,
	);
	assert.match(
		(await read("read alpha; read manual reference.md")).output,
		/Manual reference\./,
	);
});

test("a standalone skill owns only its file, not its siblings", async (t) => {
	const { index, cwd } = skillsFixture(t);
	const file = join(cwd, "helper.md");
	writeFileSync(file, "---\nname: helper\ndescription: Helper\n---\nHelp.");
	index.updateFromSystemPrompt(
		loadSkillsFromDir({ dir: cwd, source: "user" }).skills,
		cwd,
	);
	const read = (command: string) =>
		runSkills(command, index.getLoadedSkills(), cwd);
	const mention = await createMentionMessage(index, "$helper");
	assert.equal(mention?.details.skills[0]?.content, "Help.");
	assert.equal(
		(await read("read helper")).output,
		"Help.\n\n---\nSkill paths (1):\n- " + file,
	);
	await assert.rejects(
		() => read("read helper references/guide.md"),
		/Unknown reference/,
	);
	assert.match(
		(await read("read helper manual/reference.md")).output,
		/^Manual reference\./,
	);
});

test("a deleted skill does not drop sibling mentions", async (t) => {
	const { index, manual } = skillsFixture(t);
	rmSync(join(manual, "SKILL.md"));
	const message = await createMentionMessage(index, "$manual $alpha");
	assert.deepEqual(message?.details.names, ["alpha"]);
	assert.match(message?.content ?? "", /Alpha instructions\./);
});

test("Pi-loaded skills with no body still deliver their files", async (t) => {
	const { index, cwd } = skillsFixture(t);
	const message = await createMentionMessage(index, "$references");
	assert.equal(message?.details.skills[0]?.content, "Skill files:\n- guide.md");
	const result = await runSkills(
		"read references",
		index.getLoadedSkills(),
		cwd,
	);
	assert.match(result.output, /^---\nSkill paths \(2\):/);
	assert.match(result.output, /guide\.md/);
	assert.deepEqual(result.skillReads.reads, []);
});

test("both user roots share top-level categories and allow exact reads", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "better-skills-home-"));
	const originalHome = process.env["HOME"];
	process.env["HOME"] = home;
	t.after(() => {
		if (originalHome === undefined) delete process.env["HOME"];
		else process.env["HOME"] = originalHome;
		rmSync(home, { recursive: true, force: true });
	});
	const agentsRoot = join(home, ".agents", "skills");
	const piRoot = join(home, ".pi", "agent", "skills");
	const guide = join(agentsRoot, "writing", "docs", "guide");
	const style = join(piRoot, "writing", "style");
	const plain = join(agentsRoot, "plain");
	for (const dir of [guide, style, plain]) mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(guide, "SKILL.md"),
		"---\nname: guide\ndescription: A guide\n---\nGuide body.",
	);
	writeFileSync(join(guide, "example.md"), "Guide example.");
	writeFileSync(
		join(style, "SKILL.md"),
		"---\nname: style\ndescription: A style\n---\nStyle body.",
	);
	writeFileSync(
		join(plain, "SKILL.md"),
		"---\nname: plain\ndescription: No group\n---\nPlain body.",
	);
	const skills = [agentsRoot, piRoot].flatMap(
		(dir) => loadSkillsFromDir({ dir, source: "user" }).skills,
	);
	const read = (command: string) =>
		runSkills(command, skills, home, piRoot).then(({ output }) => output);
	assert.match(
		await read(""),
		/- plain: No group\n\n# WRITING\n- guide: A guide\n- style: A style/,
	);
	assert.doesNotMatch(await read("list writing"), /plain/);
	assert.match(await read("read guide"), /^Guide body\./);
	assert.match(await read("read guide example.md"), /^Guide example\./);
	const index = new SkillIndex();
	index.updateFromSystemPrompt(skills, home);
	const message = await createMentionMessage(index, "$guide");
	assert.ok(message);
	assert.match(message.content, /- example\.md/);
	assert.doesNotMatch(message.content, /skills read/);
});

test("appends skill context to one steer or follow-up input and leaves idle input alone", async (t) => {
	const { index } = skillsFixture(t);
	const event = {
		type: "input",
		text: "Use $manual.",
		source: "extension",
	} as const;
	assert.equal(await deliverStreamingMentions(index, event), undefined);
	const payload = await createMentionMessage(index, event.text);
	assert.ok(payload);
	for (const streamingBehavior of ["steer", "followUp"] as const) {
		assert.deepEqual(
			await deliverStreamingMentions(index, { ...event, streamingBehavior }),
			{
				action: "transform",
				text: `${event.text}\n\n${payload.content}`,
			},
		);
	}
});
