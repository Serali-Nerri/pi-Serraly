import {
	UserMessageComponent,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	Container,
	TuiAltScreen,
	compositeTuiLine,
	type Component,
	type ScrollView,
	type TUI,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import {
	cachedLineStillMatches,
	hitAt,
	sameCache,
	sameTarget,
	selectInstructionAbove,
	stickyLine,
	stickyPlacement,
	type BoxSlice,
	type Instruction,
	type InstructionCacheKey,
	type Rect,
	type SourceSlice,
	type StickyTargetKey,
} from "./sticky-policy.js";

export interface StickyOptions {
	getTui: () => TUI | undefined;
	getTheme: () => Theme;
	enabled: () => boolean;
	onUnavailable?: () => void;
}

export interface StickyHandle {
	refresh(): void;
	dispose(): void;
}

// Pi has no public reader for the fullscreen layout frame or cached partitions.
interface LayoutBox {
	component: Component;
	rect: Rect;
	clip: Rect;
	children: readonly LayoutBox[];
	lines?: readonly string[];
	lineOffset?: number;
	scrollView?: ScrollView;
	scrollContentLines?: readonly string[];
}

interface LayoutFrame {
	root: LayoutBox;
	width: number;
	height: number;
	primaryScrollView?: ScrollView;
}

interface ContainerChildLines {
	width: number;
	children: readonly Component[];
	entries: readonly (
		| { kind: "lines"; lines: readonly string[] }
		| { kind: "nested"; childLines: { height: number } }
	)[];
}

interface PrivateTui {
	mode: string;
	terminal: { columns: number; rows: number };
	currentLayout?: LayoutFrame;
	implicitDocument?: Component;
	scrollToEndIndicatorRect?: { row: number };
	mouseCapture?: { component: Component };
	mousePressTarget?: { component: Component };
	lastComponentClick?: { component: Component } | undefined;
	getPrimaryScrollView(): ScrollView | undefined;
	clearComponentMouseGesture(): void;
}

interface Hit extends StickyTargetKey {
	tui: TuiAltScreen;
	layout: LayoutFrame;
	scrollView: ScrollView;
}

interface InstructionCache {
	key: InstructionCacheKey;
	instruction: Instruction | undefined;
}

type MethodDescriptor = PropertyDescriptor & {
	value: (...args: never[]) => unknown;
};

const METHOD_SIGNATURES = [
	["compositeScrollToEndIndicator", 3],
	["dispatchMouseToLayout", 1],
	["clearComponentMouseGesture", 0],
	["getPrimaryScrollView", 0],
] as const;

let activeInstallation: StickyHandle | undefined;

function requireMethods(proto: object): Map<string, MethodDescriptor> {
	const descriptors = new Map<string, MethodDescriptor>();
	for (const [name, arity] of METHOD_SIGNATURES) {
		const descriptor = Object.getOwnPropertyDescriptor(proto, name);
		if (
			!descriptor ||
			typeof descriptor.value !== "function" ||
			!descriptor.writable
		) {
			throw new Error(
				`Sticky user message requires a writable TuiAltScreen.${name} method`,
			);
		}
		if (descriptor.value.length !== arity) {
			throw new Error(
				`Sticky user message is incompatible with TuiAltScreen.${name}: expected ${arity} arguments, received ${descriptor.value.length}`,
			);
		}
		descriptors.set(name, descriptor as MethodDescriptor);
	}
	return descriptors;
}

function scrollViewBox(
	box: LayoutBox,
	scrollView: ScrollView,
): LayoutBox | undefined {
	if (box.scrollView === scrollView) return box;
	for (const child of box.children) {
		const found = scrollViewBox(child, scrollView);
		if (found) return found;
	}
	return undefined;
}

function readBoxSlice(box: LayoutBox): BoxSlice<LayoutBox, Component> {
	return {
		y: box.rect.y,
		height: box.rect.height,
		width: box.rect.width,
		nestedScroll: box.scrollView !== undefined,
		children: box.children,
		lines: box.lines ?? [],
		lineOffset: box.lineOffset ?? 0,
		source: box.component,
	};
}

function readContainerChildLines(
	component: Component,
	tui: TuiAltScreen,
): ContainerChildLines | undefined {
	const privateTui = tui as unknown as PrivateTui;
	const container = component === privateTui.implicitDocument ? tui : component;
	if (
		!(container instanceof Container) ||
		(container !== tui && container.render !== Container.prototype.render)
	)
		return undefined;
	const { childLines } = container as unknown as {
		childLines?: ContainerChildLines;
	};
	if (
		!Array.isArray(childLines?.children) ||
		!Number.isSafeInteger(childLines.width) ||
		!Array.isArray(childLines.entries) ||
		childLines.entries.length !== childLines.children.length
	)
		throw new Error("Unsupported container layout");
	return childLines;
}

function readSourceSlice(
	component: Component,
	width: number,
	tui: TuiAltScreen,
): SourceSlice<Component> {
	if (component instanceof UserMessageComponent) return { kind: "user" };
	const childLines = readContainerChildLines(component, tui);
	if (childLines?.width !== width) return { kind: "other" };
	return {
		kind: "container",
		count: childLines.children.length,
		partAt(index) {
			// Pi keeps nested containers unflattened. Use the measured height, never render them again.
			const entry = childLines.entries[index];
			const source = childLines.children[index];
			if (!source) throw new Error("Missing container child");
			if (entry?.kind === "lines" && Array.isArray(entry.lines))
				return { source, height: entry.lines.length };
			if (entry?.kind === "nested") {
				const height = entry.childLines?.height;
				if (Number.isSafeInteger(height) && height >= 0)
					return { source, height };
			}
			throw new Error("Unsupported container entry");
		},
	};
}

function cacheKey(
	box: LayoutBox,
	scrollView: ScrollView,
	top: number,
	tui: TuiAltScreen,
): InstructionCacheKey | undefined {
	const content = box.children[0];
	if (!content) return undefined;
	const childLines = readContainerChildLines(content.component, tui);
	return {
		tui,
		scrollView,
		component: content.component,
		width: content.rect.width,
		top,
		scrollTop: scrollView.scrollTop,
		contentHeight: content.rect.height,
		childCount:
			childLines?.width === content.rect.width ? childLines.children.length : 0,
	};
}

export function installSticky(options: StickyOptions): StickyHandle {
	if (activeInstallation)
		throw new Error("Sticky user message is already installed");
	const proto = TuiAltScreen.prototype;
	const descriptors = requireMethods(proto);
	const compositeDescriptor = descriptors.get("compositeScrollToEndIndicator")!;
	const dispatchDescriptor = descriptors.get("dispatchMouseToLayout")!;
	const originalComposite = compositeDescriptor.value as unknown as (
		this: TuiAltScreen,
		screen: string[],
		layout: LayoutFrame,
		width: number,
	) => string[];
	const originalDispatch = dispatchDescriptor.value as unknown as (
		this: TuiAltScreen,
		event: TuiMouseEvent,
	) => unknown;

	let active = true;
	let frame: Hit | undefined;
	let gesture: Hit | undefined;
	let instructionCache: InstructionCache | undefined;

	function isCurrentRenderer(tui: TuiAltScreen): boolean {
		const forwarded = options.getTui();
		if (!forwarded) return false;
		if ((forwarded as unknown) === tui) return true;
		const current = forwarded as unknown as PrivateTui;
		const renderer = tui as unknown as PrivateTui;
		if (
			typeof current.getPrimaryScrollView !== "function" ||
			typeof renderer.getPrimaryScrollView !== "function"
		) {
			return false;
		}
		return (
			current.mode === "fullscreen" &&
			current.currentLayout === renderer.currentLayout &&
			current.getPrimaryScrollView() === renderer.getPrimaryScrollView()
		);
	}

	function valid(hit: Hit | undefined, event: TuiMouseEvent): hit is Hit {
		const privateTui = hit?.tui as unknown as PrivateTui | undefined;
		return (
			!!hit &&
			active &&
			frame === hit &&
			isCurrentRenderer(hit.tui) &&
			privateTui?.currentLayout === hit.layout &&
			options.enabled() &&
			hit.scrollView.scrollTop === hit.top &&
			hit.layout.width === privateTui.terminal.columns &&
			hit.layout.height === privateTui.terminal.rows &&
			hitAt(hit, event)
		);
	}

	const target: Component = {
		render: () => [],
		invalidate() {},
		handleMouse(event) {
			if (event.type === "press") gesture = frame;
			const hit = event.type === "move" ? frame : gesture;
			if (
				!valid(hit, event) ||
				(event.button !== "left" && event.type !== "move")
			)
				return undefined;
			if (event.type === "click") {
				hit.scrollView.scrollTo(hit.sourceRow, { disableFollow: true });
				return { handled: true, render: true };
			}
			return { handled: true };
		},
	};

	const owner: StickyHandle = {
		refresh() {
			const tui = gesture?.tui ?? frame?.tui;
			if (tui) {
				const privateTui = tui as unknown as PrivateTui;
				const capture = privateTui.mouseCapture?.component;
				const press = privateTui.mousePressTarget?.component;
				if (
					(capture === target || press === target) &&
					(!capture || capture === target) &&
					(!press || press === target)
				) {
					privateTui.clearComponentMouseGesture();
				}
				if (privateTui.lastComponentClick?.component === target)
					privateTui.lastComponentClick = undefined;
			}
			frame = undefined;
			gesture = undefined;
			instructionCache = undefined;
		},
		dispose() {
			if (!active) return;
			owner.refresh();
			active = false;
			if (
				Object.getOwnPropertyDescriptor(proto, "dispatchMouseToLayout")
					?.value === dispatchWrapper
			) {
				Object.defineProperty(
					proto,
					"dispatchMouseToLayout",
					dispatchDescriptor,
				);
			}
			if (
				Object.getOwnPropertyDescriptor(proto, "compositeScrollToEndIndicator")
					?.value === compositeWrapper
			) {
				Object.defineProperty(
					proto,
					"compositeScrollToEndIndicator",
					compositeDescriptor,
				);
			}
			if (activeInstallation === owner) activeInstallation = undefined;
		},
	};

	const compositeWrapper = function (
		this: TuiAltScreen,
		screen: string[],
		layout: LayoutFrame,
		width: number,
	): string[] {
		const result = originalComposite.call(this, screen, layout, width);
		if (!active || !isCurrentRenderer(this)) return result;
		const pressed = gesture;
		gesture = undefined;
		frame = undefined;
		if (!options.enabled()) {
			instructionCache = undefined;
			return result;
		}
		const scrollView = layout.primaryScrollView;
		const box = scrollView && scrollViewBox(layout.root, scrollView);
		if (!scrollView || !box?.scrollContentLines) {
			instructionCache = undefined;
			return result;
		}
		const { scrollContentLines } = box;
		const contentHeight =
			box.children[0]?.rect.height ?? scrollContentLines.length;
		const hasScrollbar =
			scrollView.isScrollbarVisible ||
			(scrollView.scrollbar === "auto" && contentHeight > box.rect.height);
		const scrollTop = scrollView.scrollTop;
		const privateTui = this as unknown as PrivateTui;
		const placement = stickyPlacement(
			box.rect,
			box.clip,
			width,
			result.length,
			scrollTop,
			privateTui.scrollToEndIndicatorRect?.row,
			hasScrollbar,
		);
		if (!placement) {
			instructionCache = undefined;
			return result;
		}
		const { row, top, x, available, padding } = placement;
		let instruction: Instruction | undefined;
		try {
			const key = cacheKey(box, scrollView, top, this);
			const cached = instructionCache?.instruction;
			if (
				key &&
				instructionCache &&
				sameCache(instructionCache.key, key) &&
				cachedLineStillMatches(
					cached,
					cached && scrollContentLines[cached.bodyRow],
				)
			) {
				instruction = cached;
			} else {
				instruction = selectInstructionAbove(
					box.rect.y,
					scrollTop,
					top,
					box.children,
					readBoxSlice,
					(source, width) => readSourceSlice(source, width, this),
				);
				instructionCache = key ? { key, instruction } : undefined;
			}
		} catch {
			// Only a rendered transcript exposes the host's layout cache.
			owner.dispose();
			options.onUnavailable?.();
			return result;
		}
		if (!instruction) return result;
		const line = stickyLine(instruction.text, available, padding);
		const theme = options.getTheme();
		const styled = theme.bg(
			"userMessageBg",
			theme.fg("userMessageText", line.text),
		);
		const painted = result.slice();
		painted[row] = compositeTuiLine(
			result[row] ?? "",
			styled,
			x,
			available,
			width,
		);
		frame = {
			tui: this,
			layout,
			scrollView,
			root: layout.root.component,
			width: layout.width,
			height: layout.height,
			top: scrollTop,
			row,
			x: x + padding,
			right: x + padding + line.bodyWidth,
			sourceRow: instruction.sourceRow,
			text: instruction.text,
		};
		if (sameTarget(pressed, frame)) gesture = frame;
		return painted;
	};

	const dispatchWrapper = function (
		this: TuiAltScreen,
		event: TuiMouseEvent,
	): unknown {
		const hit = frame;
		if (
			this !== hit?.tui ||
			!valid(hit, event) ||
			!["press", "click", "move"].includes(event.type)
		) {
			return originalDispatch.call(this, event);
		}
		const result = target.handleMouse?.(event);
		if (!result) return originalDispatch.call(this, event);
		return {
			...result,
			handled: true,
			target: {
				component: target,
				originX: hit.x,
				originY: hit.row,
				width: hit.right - hit.x,
				height: 1,
			},
		};
	};

	try {
		Object.defineProperty(proto, "compositeScrollToEndIndicator", {
			...compositeDescriptor,
			value: compositeWrapper,
		});
		Object.defineProperty(proto, "dispatchMouseToLayout", {
			...dispatchDescriptor,
			value: dispatchWrapper,
		});
		activeInstallation = owner;
		return owner;
	} catch (error) {
		owner.dispose();
		throw error;
	}
}
