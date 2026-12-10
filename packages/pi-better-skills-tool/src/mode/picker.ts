import {
	DynamicBorder,
	type ExtensionContext,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	Container,
	type Focusable,
	fuzzyFilter,
	getKeybindings,
	Input,
	type SelectItem,
	SelectList,
	type SelectListTheme,
	Spacer,
	Text,
	type TUI,
} from "@earendil-works/pi-tui";
import type { IndexedSkill } from "../mentions/index-store.js";

const OFF_VALUE = "";

type PickerTui = Pick<TUI, "requestRender"> & { terminal?: { rows?: number } };

export class SkillModePickerComponent extends Container implements Focusable {
	private readonly searchInput: Input;
	private readonly listContainer = new Container();
	private readonly items: SelectItem[];
	private readonly listTheme: SelectListTheme;
	private readonly tui: PickerTui;
	private readonly activeSkill: string | null;
	private readonly onSelect: (skill: string | null) => void;
	private readonly onCancel: () => void;
	private selectList: SelectList;

	constructor(
		tui: PickerTui,
		theme: Pick<Theme, "fg">,
		skills: readonly IndexedSkill[],
		activeSkill: string | null,
		onSelect: (skill: string | null) => void,
		onCancel: () => void,
	) {
		super();
		this.tui = tui;
		this.activeSkill = activeSkill;
		this.onSelect = onSelect;
		this.onCancel = onCancel;
		this.items = skills
			.map(({ name, description }) => ({
				value: name,
				label: name,
				description:
					name === activeSkill ? `(active) ${description}` : description,
			}))
			.sort((a, b) => a.label.localeCompare(b.label, "en"));
		if (activeSkill)
			this.items.unshift({
				value: OFF_VALUE,
				label: "Turn off",
				description: activeSkill,
			});

		this.searchInput = new Input({
			placeholder: "Filter skills...",
			placeholderStyle: (text) => theme.fg("dim", text),
		});
		this.listTheme = {
			selectedPrefix: (text) => theme.fg("accent", text),
			selectedText: (text) => theme.fg("accent", text),
			description: (text) => theme.fg("muted", text),
			scrollInfo: (text) => theme.fg("dim", text),
			noMatch: () => theme.fg("muted", "  No matching skills"),
		};
		this.selectList = this.createSelectList("");
		this.listContainer.addChild(this.selectList);

		this.addChild(new DynamicBorder((str) => theme.fg("accent", str)));
		this.addChild(
			new Text(
				theme.fg("accent", `Skill mode · ${activeSkill ?? "off"}`),
				1,
				0,
			),
		);
		this.addChild(this.searchInput);
		this.addChild(new Spacer(1));
		this.addChild(this.listContainer);
		this.addChild(
			new Text(theme.fg("dim", "Enter to select · Esc to cancel"), 1, 0),
		);
		this.addChild(new DynamicBorder((str) => theme.fg("accent", str)));
	}

	get focused(): boolean {
		return this.searchInput.focused;
	}

	set focused(focused: boolean) {
		this.searchInput.focused = focused;
	}

	handleInput(data: string): void {
		const keys = getKeybindings();
		if (keys.matches(data, "tui.select.cancel")) {
			this.onCancel();
			return;
		}
		if (keys.matches(data, "tui.select.confirm")) {
			const item = this.selectList.getSelectedItem();
			if (item) this.selectList.onSelect?.(item);
			return;
		}
		if (
			keys.matches(data, "tui.select.up") ||
			keys.matches(data, "tui.select.down") ||
			keys.matches(data, "tui.select.pageUp") ||
			keys.matches(data, "tui.select.pageDown")
		) {
			this.selectList.handleInput(data);
			return;
		}

		const previous = this.searchInput.getValue();
		this.searchInput.handleInput(data);
		const query = this.searchInput.getValue();
		if (query === previous) return;

		this.listContainer.removeChild(this.selectList);
		this.selectList = this.createSelectList(query.trim());
		this.listContainer.addChild(this.selectList);
		this.tui.requestRender();
	}

	private createSelectList(query: string): SelectList {
		const items = query
			? fuzzyFilter(
					this.items,
					query,
					({ label, description }) => `${label} ${description ?? ""}`,
				)
			: this.items;
		const maxVisible = Math.max(
			1,
			Math.min(10, (this.tui.terminal?.rows ?? 24) - 9),
		);
		const list = new SelectList(items, maxVisible, this.listTheme);
		if (!query)
			list.setSelectedIndex(
				items.findIndex(({ value }) => value === this.activeSkill),
			);
		list.onSelect = ({ value }) =>
			this.onSelect(value === OFF_VALUE ? null : value);
		return list;
	}
}

export function openSkillModePicker(
	ctx: ExtensionContext,
	skills: readonly IndexedSkill[],
	activeSkill: string | null,
): Promise<string | null | undefined> {
	return ctx.ui.custom<string | null | undefined>(
		(tui, theme, _keys, done) =>
			new SkillModePickerComponent(tui, theme, skills, activeSkill, done, () =>
				done(undefined),
			),
		{
			overlay: true,
			overlayOptions: { width: 80, margin: 1 },
			blocked: { kind: "question", message: "Choose a skill mode" },
		},
	);
}
