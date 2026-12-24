import assert from "node:assert/strict";
import test from "node:test";
import type {
	ExtensionAPI,
	MessageRenderer,
	Theme,
} from "@earendil-works/pi-coding-agent";
import type { Component, TuiMouseEvent } from "@earendil-works/pi-tui";
import {
	registerWindowRenderer,
	WINDOW_MESSAGE,
	type WindowDetails,
} from "../src/notes/window-message.js";

test("window cards toggle on left clicks and remember local state until global expansion changes", () => {
	const renderers = new Map<string, MessageRenderer>();
	const pi = {
		registerMessageRenderer(name: string, renderer: MessageRenderer) {
			renderers.set(name, renderer);
		},
	} as ExtensionAPI;
	registerWindowRenderer(pi);
	const renderer = renderers.get(WINDOW_MESSAGE);
	assert.ok(renderer);

	const message: Parameters<MessageRenderer<WindowDetails>>[0] = {
		role: "custom",
		customType: WINDOW_MESSAGE,
		content: "Alpha line\nBeta line\nGamma line",
		display: true,
		timestamp: 1,
		details: {
			protocol: 1,
			kind: "window",
			identity: {
				firstWindowId: "window-1",
				currentWindowId: "window-1",
				windowNumber: 0,
			},
			trim: false,
		},
	};
	const theme = {
		fg: (_role, text) => text,
		bg: (_role, text) => text,
	} satisfies Pick<Theme, "fg" | "bg">;
	const render = (expanded: boolean) => {
		const component = renderer(
			message,
			{
				expanded,
				outputPad: 1,
				keyHint: () => "Ctrl+O",
				keyText: () => "Ctrl+O",
			},
			theme as Theme,
		);
		assert.ok(component);
		return component;
	};
	const mouse = (
		component: Component,
		type: TuiMouseEvent["type"],
		button: TuiMouseEvent["button"],
		y = 0,
	) => {
		assert.ok(component.handleMouse);
		return component.handleMouse({
			type,
			button,
			x: 0,
			y,
			screenX: 0,
			screenY: y,
			width: 80,
			height: component.render(80).length,
			shift: false,
			ctrl: false,
			alt: false,
		});
	};

	const card = render(false);
	const closed = card.render(80).join("\n");
	assert.match(closed, /Context window 1/);
	assert.doesNotMatch(closed, /Beta line/);
	assert.deepEqual(mouse(card, "click", "left"), { handled: true });
	assert.match(card.render(80).join("\n"), /Beta line/);
	assert.equal(mouse(card, "click", "right"), undefined);
	assert.equal(mouse(card, "move", "none"), undefined);
	const opened = card.render(80);
	assert.match(opened.join("\n"), /Beta line/);
	assert.ok(opened.length > 2);
	const bodyY = opened.findIndex((line) => line.includes("Gamma line"));
	assert.ok(bodyY > 0);
	assert.deepEqual(mouse(card, "click", "left", bodyY), { handled: true });
	assert.doesNotMatch(card.render(80).join("\n"), /Beta line/);

	assert.deepEqual(mouse(card, "click", "left"), { handled: true });
	assert.match(render(false).render(80).join("\n"), /Beta line/);
	assert.match(render(true).render(80).join("\n"), /Beta line/);
	assert.doesNotMatch(render(false).render(80).join("\n"), /Beta line/);
});
