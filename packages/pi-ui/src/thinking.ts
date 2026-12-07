import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";
import type {
	ExtensionAPI,
	MessageEndEvent,
	MessageUpdateEvent,
	SessionEntry,
	Theme,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { Container, Spacer, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { UiConfig } from "./config.js";
import {
	clipTitle,
	fitLine,
	headingSegments,
	lineBudget,
	makePreview,
	normalizePreviewLines,
	type LineBudget,
	type PreviewResult,
} from "./thinking-lines.js";
import {
	collectThinkingRuns,
	durationKey,
	readDurationData,
	sanitizeThinkingText,
	summarizeRun,
	thinkingRunStart,
	type ReasoningMemo,
	type SummaryPart,
} from "./thinking-runs.js";

const DURATION_ENTRY_TYPE = "pi-ui-thinking-duration";
const MAX_DURATION_ENTRIES = 2048;

type ThinkingConfig = Pick<
	UiConfig,
	"useSummaryTitlesAsThinkingTitle" | "previewLines" | "animationIntervalMs"
>;

const fallbackConfig: ThinkingConfig = {
	useSummaryTitlesAsThinkingTitle: true,
	previewLines: 3,
	animationIntervalMs: 90,
};

type UpdateContent = (
	this: HostAssistant,
	message: AssistantMessage,
	isStreaming?: boolean,
) => void;
type SetHideThinkingBlock = (this: HostAssistant, hide: boolean) => void;

interface HostAssistant {
	contentContainer?: { children: unknown[] };
	hideThinkingBlock?: boolean;
	hiddenThinkingLabel?: string;
	outputPad?: number;
	thinkingVisibilityOverrides?: Map<number, boolean>;
}

interface PatchablePrototype {
	updateContent: UpdateContent;
	setHideThinkingBlock: SetHideThinkingBlock;
}

interface ThinkingServices {
	getConfig: () => ThinkingConfig;
	requestRender: () => void;
	getTheme: () => Theme;
}

interface ActiveRun {
	messageTimestamp: number;
	runStart: number;
	contentIndex: number;
	startedAt: number;
}

interface RunViewData {
	messageTimestamp: number;
	start: number;
	fullText: string;
	summary?: SummaryPart;
}

interface ViewState {
	live: boolean;
	durationMs: number | undefined;
	frame: number;
}

interface ThinkingReader {
	config(): ThinkingConfig;
	theme(): Theme | undefined;
	viewState(messageTimestamp: number, runStart: number): ViewState;
}

interface PreviewMemo extends PreviewResult {
	body: string;
	width: number;
	previewLines: number;
}

interface TitleMemo {
	source: string;
	width: number;
	text: string;
}

interface LayoutMemo {
	width: number;
	theme: Theme | undefined;
	useTitles: boolean;
	previewLines: number;
	durationMs: number | undefined;
	lines: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isHostRegion(value: unknown): value is { child: Component } {
	if (!isRecord(value)) return false;
	return (
		"child" in value &&
		value["child"] !== undefined &&
		typeof value["onMouse"] === "function"
	);
}

function assertHostShape(probe: unknown): void {
	if (!isRecord(probe))
		throw new Error(
			"pi-ui thinking: AssistantMessageComponent private shape is incompatible",
		);
	const container = probe["contentContainer"];
	if (!isRecord(container) || !Array.isArray(container["children"])) {
		throw new Error(
			"pi-ui thinking: AssistantMessageComponent private shape is incompatible (contentContainer.children)",
		);
	}
	if (typeof probe["hideThinkingBlock"] !== "boolean") {
		throw new Error(
			"pi-ui thinking: AssistantMessageComponent private shape is incompatible (hideThinkingBlock)",
		);
	}
	if (typeof probe["hiddenThinkingLabel"] !== "string") {
		throw new Error(
			"pi-ui thinking: AssistantMessageComponent private shape is incompatible (hiddenThinkingLabel)",
		);
	}
	if (
		typeof probe["outputPad"] !== "number" ||
		!Number.isFinite(probe["outputPad"])
	) {
		throw new Error(
			"pi-ui thinking: AssistantMessageComponent private shape is incompatible (outputPad)",
		);
	}
	if (!(probe["thinkingVisibilityOverrides"] instanceof Map)) {
		throw new Error(
			"pi-ui thinking: AssistantMessageComponent private shape is incompatible (thinkingVisibilityOverrides)",
		);
	}
}

function styleThinking(
	text: string,
	theme: Theme | undefined,
	bold: boolean,
): string {
	if (!theme) return text;
	let result = text;
	try {
		result = theme.fg("thinkingText", result);
		if (bold) result = theme.bold(result);
		result = theme.italic(result);
	} catch {
		return text;
	}
	return result;
}

function styleDim(text: string, theme: Theme | undefined): string {
	if (!theme) return text;
	try {
		return theme.fg("dim", text);
	} catch {
		return text;
	}
}

class ThinkingView implements Component {
	private readonly data: RunViewData;
	private readonly hidden: boolean;
	private readonly nativeBody: Component;
	private readonly padding: number;
	private readonly hiddenLabel: string;
	private readonly reader: ThinkingReader;
	private previewMemo: PreviewMemo | undefined;
	private titleMemo: TitleMemo | undefined;
	private layoutMemo: LayoutMemo | undefined;

	constructor(
		data: RunViewData,
		hidden: boolean,
		nativeBody: Component,
		padding: number,
		hiddenLabel: string,
		reader: ThinkingReader,
	) {
		this.data = data;
		this.hidden = hidden;
		this.nativeBody = nativeBody;
		this.padding = padding;
		this.hiddenLabel =
			sanitizeThinkingText(hiddenLabel).trim() || "Thinking...";
		this.reader = reader;
		this.previewMemo = undefined;
		this.titleMemo = undefined;
	}

	invalidate(): void {
		this.previewMemo = undefined;
		this.titleMemo = undefined;
		this.layoutMemo = undefined;
		this.nativeBody.invalidate();
	}

	render(width: number): string[] {
		const budget = lineBudget(width, this.padding);
		const { width: safeWidth, available } = budget;
		const config = this.reader.config();
		const useTitles = config.useSummaryTitlesAsThinkingTitle;
		const selectedSummary = useTitles ? this.data.summary : undefined;
		const title = selectedSummary?.title;
		const body = selectedSummary ? selectedSummary.body : this.data.fullText;
		const previewLines = normalizePreviewLines(config.previewLines);
		const state = this.reader.viewState(
			this.data.messageTimestamp,
			this.data.start,
		);
		const theme = this.reader.theme();
		const cached = this.layoutMemo;
		if (
			!state.live &&
			cached &&
			cached.width === safeWidth &&
			cached.theme === theme &&
			cached.useTitles === useTitles &&
			cached.previewLines === previewLines &&
			cached.durationMs === state.durationMs
		) {
			return cached.lines;
		}
		this.layoutMemo = undefined;
		const preview = this.hidden
			? this.preview(body, available, previewLines)
			: undefined;
		const heading = this.renderHeading(
			title,
			theme,
			state,
			budget,
			this.hidden && preview?.truncated === true,
		);
		const bodyLines = this.hidden
			? (preview?.lines ?? []).map((line) =>
					fitLine(styleThinking(line, theme, false), budget),
				)
			: this.nativeBody.render(safeWidth);
		const lines = [...heading, ...bodyLines];
		if (!state.live)
			this.layoutMemo = {
				width: safeWidth,
				theme,
				useTitles,
				previewLines,
				durationMs: state.durationMs,
				lines,
			};
		return lines;
	}

	private renderHeading(
		title: string | undefined,
		theme: Theme | undefined,
		state: ViewState,
		budget: LineBudget,
		truncated: boolean,
	): string[] {
		const clippedTitle =
			title === undefined ? undefined : this.clipTitle(title, budget.available);
		const label =
			state.live && title === undefined
				? this.clipTitle(this.hiddenLabel, budget.available)
				: "";
		const segments = headingSegments(
			clippedTitle,
			label,
			state.live,
			state.durationMs,
			state.frame,
			truncated,
		);
		let heading = "";
		for (const { text, tone } of segments) {
			if (tone === "dim") heading += styleDim(text, theme);
			else if (tone === "highlight")
				heading += theme
					? theme.italic(theme.bold(theme.fg("text", text)))
					: text;
			else heading += styleThinking(text, theme, tone === "strong");
		}
		return wrapTextWithAnsi(heading, budget.available).map((line) =>
			fitLine(line, budget),
		);
	}

	private clipTitle(text: string, available: number): string {
		const cached = this.titleMemo;
		if (cached && cached.source === text && cached.width === available)
			return cached.text;
		const clipped = clipTitle(text, available);
		this.titleMemo = { source: text, width: available, text: clipped };
		return clipped;
	}

	private preview(
		body: string,
		available: number,
		previewLines: number,
	): PreviewResult {
		const cached = this.previewMemo;
		if (
			cached &&
			cached.body === body &&
			cached.width === available &&
			cached.previewLines === previewLines
		)
			return cached;
		this.previewMemo = {
			body,
			width: available,
			previewLines,
			...makePreview(body, available, previewLines),
		};
		return this.previewMemo;
	}
}

class ThinkingControllerImpl implements ThinkingReader {
	private pi: ExtensionAPI | undefined;
	private services: ThinkingServices | undefined;
	private active: ActiveRun | undefined;
	private reasoningMemo = new WeakMap<HostAssistant, ReasoningMemo>();
	private readonly durations = new Map<string, number>();
	private readonly unsubscribe: (() => void)[] = [];
	private timer: NodeJS.Timeout | undefined;
	private timerInterval = 0;
	private frame = 0;
	private disposed = false;
	private restorePatch: (() => void) | undefined;

	constructor(pi: ExtensionAPI, services: ThinkingServices) {
		this.pi = pi;
		this.services = services;
		this.install();
	}

	isDisposed(): boolean {
		return this.disposed;
	}

	config(): ThinkingConfig {
		return this.services?.getConfig() ?? fallbackConfig;
	}

	theme(): Theme | undefined {
		return this.services?.getTheme();
	}

	viewState(messageTimestamp: number, runStart: number): ViewState {
		const active = this.active;
		const live =
			!this.disposed &&
			active?.messageTimestamp === messageTimestamp &&
			active.runStart === runStart;
		const durationMs =
			live && active
				? Math.max(1, Date.now() - active.startedAt)
				: this.durations.get(durationKey(messageTimestamp, runStart));
		return { live, durationMs, frame: this.frame };
	}

	restore(entries: readonly SessionEntry[]): void {
		if (this.disposed) return;
		this.active = undefined;
		this.clearTimer();
		this.durations.clear();
		this.reasoningMemo = new WeakMap();
		for (const entry of entries) {
			if (entry.type !== "custom" || entry.customType !== DURATION_ENTRY_TYPE)
				continue;
			const data = readDurationData(entry.data);
			if (!data) continue;
			const key = durationKey(data.messageTimestamp, data.contentIndex);
			if (
				!this.durations.has(key) &&
				this.durations.size >= MAX_DURATION_ENTRIES
			) {
				const oldest = this.durations.keys().next().value;
				if (oldest !== undefined) this.durations.delete(oldest);
			}
			this.durations.set(key, data.durationMs);
		}
		this.requestRender();
	}

	refresh(): void {
		if (this.disposed) return;
		if (this.active) this.ensureTimer(true);
		this.requestRender();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.clearTimer();
		this.active = undefined;
		this.frame = 0;
		this.durations.clear();
		this.reasoningMemo = new WeakMap();
		for (const unsubscribe of this.unsubscribe.splice(0)) {
			try {
				unsubscribe();
			} catch {
				/* Best effort during host teardown. */
			}
		}
		try {
			this.restorePatch?.();
		} catch {
			/* The host is already going away. */
		}
		this.restorePatch = undefined;
		this.services = undefined;
		this.pi = undefined;
	}

	decorate(
		host: HostAssistant,
		nativeUpdate: UpdateContent,
		message: AssistantMessage,
		isStreaming: boolean | undefined,
	): void {
		if (this.disposed || (host.hiddenThinkingLabel ?? "") === "") {
			this.reasoningMemo.delete(host);
			nativeUpdate.call(host, message, isStreaming);
			return;
		}
		const reasoning = collectThinkingRuns(
			message.content,
			this.reasoningMemo.get(host),
		);
		this.reasoningMemo.set(host, reasoning);
		const runs = reasoning.runs;
		nativeUpdate.call(host, message, isStreaming);
		if (this.disposed) return;
		const container = host.contentContainer;
		if (!container || !Array.isArray(container.children)) return;
		const active =
			this.active?.messageTimestamp === message.timestamp
				? this.active
				: undefined;
		const overrides = host.thinkingVisibilityOverrides;
		const padding = Math.max(0, Math.trunc(host.outputPad ?? 0));
		const label = host.hiddenThinkingLabel || "Thinking...";
		let runIndex = 0;
		for (const child of container.children) {
			if (!isHostRegion(child)) continue;
			const run = runs[runIndex];
			if (!run) break;
			const hidden =
				overrides?.get(runIndex) ?? host.hideThinkingBlock ?? false;
			const summary = summarizeRun(run, active?.contentIndex);
			const data: RunViewData =
				summary === undefined
					? {
							messageTimestamp: message.timestamp,
							start: run.start,
							fullText: run.fullText,
						}
					: {
							messageTimestamp: message.timestamp,
							start: run.start,
							fullText: run.fullText,
							summary,
						};
			child.child = new ThinkingView(
				data,
				hidden,
				child.child,
				padding,
				label,
				this,
			);
			runIndex += 1;
		}
		if (active && !runs.some((run) => run.start === active.runStart)) {
			// The host omits empty thinking blocks, but thinking_start already starts the live run.
			const data: RunViewData = {
				messageTimestamp: message.timestamp,
				start: active.runStart,
				fullText: "",
			};
			container.children.push(
				new Spacer(1),
				new ThinkingView(
					data,
					host.hideThinkingBlock ?? false,
					new Container(),
					padding,
					label,
					this,
				),
			);
		}
	}

	private install(): void {
		const prototype =
			AssistantMessageComponent.prototype as unknown as PatchablePrototype;
		const nativeUpdate = prototype.updateContent;
		const nativeSetHide = prototype.setHideThinkingBlock;
		if (typeof nativeUpdate !== "function")
			throw new Error(
				"pi-ui thinking: AssistantMessageComponent.updateContent is unavailable",
			);
		if (typeof nativeSetHide !== "function")
			throw new Error(
				"pi-ui thinking: AssistantMessageComponent.setHideThinkingBlock is unavailable",
			);
		const pi = this.pi;
		if (!pi) throw new Error("pi-ui thinking: extension API is unavailable");
		try {
			assertHostShape(new AssistantMessageComponent());
		} catch (error) {
			if (error instanceof Error && error.message.startsWith("pi-ui thinking:"))
				throw error;
			throw new Error(
				"pi-ui thinking: AssistantMessageComponent cannot be probed",
				{ cause: error },
			);
		}
		const isDisposed = () => this.isDisposed();
		const decorate = (
			host: HostAssistant,
			message: AssistantMessage,
			isStreaming: boolean | undefined,
		) => this.decorate(host, nativeUpdate, message, isStreaming);
		const updateWrapper: UpdateContent = function (message, isStreaming) {
			if (isDisposed()) {
				nativeUpdate.call(this, message, isStreaming);
				return;
			}
			try {
				decorate(this, message, isStreaming);
			} catch {
				nativeUpdate.call(this, message, isStreaming);
			}
		};
		const hideWrapper: SetHideThinkingBlock = function (hide) {
			if (!isDisposed() && this.hideThinkingBlock === hide) return;
			nativeSetHide.call(this, hide);
		};
		try {
			prototype.updateContent = updateWrapper;
			prototype.setHideThinkingBlock = hideWrapper;
			this.restorePatch = () => {
				if (prototype.updateContent === updateWrapper)
					prototype.updateContent = nativeUpdate;
				if (prototype.setHideThinkingBlock === hideWrapper)
					prototype.setHideThinkingBlock = nativeSetHide;
			};
			this.unsubscribe.push(
				pi.on("message_update", (event) => this.handleMessageUpdate(event)),
			);
			this.unsubscribe.push(
				pi.on("message_end", (event) => this.handleMessageEnd(event)),
			);
			this.unsubscribe.push(
				pi.on("tool_execution_start", () => this.finishActive()),
			);
			this.unsubscribe.push(pi.on("agent_settled", () => this.finishActive()));
		} catch (error) {
			for (const unsubscribe of this.unsubscribe.splice(0)) {
				try {
					unsubscribe();
				} catch {
					/* Installing failed; clean up what exists. */
				}
			}
			if (prototype.updateContent === updateWrapper)
				prototype.updateContent = nativeUpdate;
			if (prototype.setHideThinkingBlock === hideWrapper)
				prototype.setHideThinkingBlock = nativeSetHide;
			this.restorePatch = undefined;
			throw error;
		}
	}

	private handleMessageUpdate({
		message,
		assistantMessageEvent: update,
	}: MessageUpdateEvent): void {
		if (message.role !== "assistant") return;
		switch (update.type) {
			case "thinking_start":
			case "thinking_delta":
				this.startThinking(message, update.contentIndex);
				return;
			case "text_start":
			case "text_delta":
			case "text_end":
			case "toolcall_start":
			case "toolcall_delta":
				this.finishActive();
				return;
			default:
				// thinking_end closes one block; another contiguous summary may follow.
				// Text/tool/message boundaries finish the visible run instead.
				return;
		}
	}

	private handleMessageEnd({ message }: MessageEndEvent): void {
		if (message.role === "assistant") this.finishActive();
	}

	private startThinking(message: AssistantMessage, contentIndex: number): void {
		const runStart = thinkingRunStart(message.content, contentIndex);
		if (runStart === undefined) return;
		const active = this.active;
		if (
			active &&
			active.messageTimestamp === message.timestamp &&
			active.runStart === runStart
		) {
			active.contentIndex = contentIndex;
			this.ensureTimer(false);
			return;
		}
		if (active) this.finishActive();
		this.frame = 0;
		this.active = {
			messageTimestamp: message.timestamp,
			runStart,
			contentIndex,
			startedAt: Date.now(),
		};
		this.ensureTimer(true);
		this.requestRender();
	}

	private finishActive(): void {
		const active = this.active;
		if (!active) return;
		const durationMs = Math.max(1, Date.now() - active.startedAt);
		const key = durationKey(active.messageTimestamp, active.runStart);
		this.durations.delete(key);
		this.durations.set(key, durationMs);
		while (this.durations.size > MAX_DURATION_ENTRIES) {
			const oldest = this.durations.keys().next().value;
			if (oldest === undefined) break;
			this.durations.delete(oldest);
		}
		try {
			this.pi?.appendEntry(DURATION_ENTRY_TYPE, {
				messageTimestamp: active.messageTimestamp,
				contentIndex: active.runStart,
				durationMs,
			});
		} catch {
			/* Timing is presentation metadata; a closed session must not break the turn. */
		}
		this.active = undefined;
		this.clearTimer();
		this.requestRender();
	}

	private ensureTimer(force: boolean): void {
		if (this.disposed || !this.active) return;
		const interval = Number.isFinite(this.config().animationIntervalMs)
			? Math.max(1, Math.round(this.config().animationIntervalMs))
			: 90;
		if (!force && this.timer !== undefined && this.timerInterval === interval)
			return;
		this.clearTimer();
		this.timerInterval = interval;
		this.timer = setInterval(() => {
			if (this.disposed || !this.active) {
				this.clearTimer();
				return;
			}
			this.frame = (this.frame + 1) >>> 0;
			this.requestRender();
		}, interval);
		this.timer.unref();
	}

	private clearTimer(): void {
		if (this.timer !== undefined) clearInterval(this.timer);
		this.timer = undefined;
		this.timerInterval = 0;
	}

	private requestRender(): void {
		if (this.disposed) return;
		this.services?.requestRender();
	}
}

export interface ThinkingController {
	restore(entries: readonly SessionEntry[]): void;
	refresh(): void;
	dispose(): void;
}

export function installThinking(
	pi: ExtensionAPI,
	options: {
		getConfig: () => ThinkingConfig;
		requestRender: () => void;
		getTheme: () => Theme;
	},
): ThinkingController {
	const controller = new ThinkingControllerImpl(pi, {
		getConfig: options.getConfig,
		requestRender: options.requestRender,
		getTheme: options.getTheme,
	});
	return {
		restore: (entries) => controller.restore(entries),
		refresh: () => controller.refresh(),
		dispose: () => controller.dispose(),
	};
}
