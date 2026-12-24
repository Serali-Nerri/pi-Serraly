import { Dropdown } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	contribute,
	type defineFacet,
	type plugin as definePlugin,
	Translations,
} from "@earendil-works/pi-roam/v1";
import {
	type ModelChoice,
	THINKING_LEVELS,
} from "@earendil-works/pi-roam/v1/harness";
import {
	Components,
	componentOf,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	ModelPicker,
	type ModelPickerProps,
} from "@earendil-works/pi-roam/v1/web/providers";
import {
	composerPart,
	ComposerParts,
	entryRenderer,
	type SessionPartProps,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type ComponentType,
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import type { PersistentContract } from "./contract.ts";
import styles from "./persistent.module.css";

type Facet = Parameters<Parameters<typeof defineFacet>[0]>;
type Plugin = ReturnType<typeof definePlugin>;

// The picker gets no conversation, so each composer offers Persistent for its
// area. Two composers in one area are ambiguous: keep Roam's picker there.
type Offer = {
	area: string | undefined;
	on: boolean;
	select: (enabled: boolean) => Promise<boolean>;
};
// Both plugins may offer it, but only one replaces the picker. Each bundle has
// its own modules, so they share these through the page.
type Offers = { offers: Set<Offer>; listeners: Set<() => void> };
const shared = globalThis as { [key: symbol]: Offers | undefined };
const { offers, listeners } = (shared[
	Symbol.for("howaboua.persistent.offers")
] ??= { offers: new Set(), listeners: new Set() });
function changed() {
	for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
function offerIn(area: string | undefined) {
	const found = [...offers].filter((offer) => offer.area === area);
	return found.length === 1 ? found[0] : undefined;
}

/** PCC replaces the picker when it is installed. */
const PCC_PART = "howaboua.pcc.persistent";

const PERSISTENT = "persistent";
type ThinkingLevel = ModelChoice["thinking"];
type Level = ThinkingLevel | typeof PERSISTENT;

export function persistentControl(
	...[host, self, plugin, { Mode, Reminder, id }]: [
		...Facet,
		Plugin,
		PersistentContract,
	]
) {
	const messages = plugin.messages(
		{
			en: {
				persistent: "Persistent",
				on: "Persistent on",
				off: "Persistent off",
				until: (deadline: string) => "Persistent until " + deadline,
				level: "Thinking level",
				failed: "Stop the turn first, then change Persistent.",
			},
		},
		"persistent",
	);

	function OfferPersistent({ session, conversation }: SessionPartProps) {
		const { t } = useMessages(messages);
		const area = useSessionSide()?.area;
		const hold = useHeld(Mode, { session, conversation }, ["status"]);
		const held = hold.kind === "ready" ? hold.held : undefined;
		const status = held?.data.status;
		const send = held?.can.send;
		const [failed, setFailed] = useState(false);
		useEffect(() => {
			if (!send || (status !== "on" && status !== "off")) return;
			const offer: Offer = {
				area,
				on: status === "on",
				select: async (enabled) => {
					setFailed(false);
					const ok = await send
						.select({ enabled }, BACKGROUND_CONTEXT)
						.catch(() => false);
					setFailed(!ok);
					return ok;
				},
			};
			offers.add(offer);
			changed();
			return () => {
				offers.delete(offer);
				changed();
			};
		}, [area, send, status]);
		return failed ? <span role="alert">{t("failed")}</span> : null;
	}

	let BuiltIn: ComponentType<ModelPickerProps> | undefined;
	function PickerWithPersistent(props: ModelPickerProps) {
		const area = useSessionSide()?.area;
		const offer = useSyncExternalStore(subscribe, () => offerIn(area));
		const { models, value, onChange } = props;
		const reasons = models?.some(
			(row) =>
				row.provider === value?.provider &&
				row.models.some((m) => m.model === value.model && m.reasoning),
		);
		// Without a reasoning model Roam draws no level, which leaves room for ours.
		const modelOnly = useMemo(
			() =>
				models?.map((row) =>
					row.provider === value?.provider
						? {
								...row,
								models: row.models.map((m) =>
									m.model === value.model ? { ...m, reasoning: false } : m,
								),
							}
						: row,
				),
			[models, value],
		);
		if (!BuiltIn) return null;
		if (props.variant !== "ghost" || !onChange || !value || !offer)
			return <BuiltIn {...props} />;
		return (
			<>
				<BuiltIn {...props} models={modelOnly} />
				<LevelMenu
					value={value}
					levels={reasons ? THINKING_LEVELS : ["off"]}
					offer={offer}
					onChange={onChange}
				/>
			</>
		);
	}

	function LevelMenu({
		value,
		levels,
		offer,
		onChange,
	}: {
		value: ModelChoice;
		levels: readonly ThinkingLevel[];
		offer: Offer;
		onChange: (choice: ModelChoice) => void;
	}) {
		const { t } = useMessages(messages);
		const name = (level: Level) =>
			level === PERSISTENT ? t("persistent") : level;
		const shown: Level = offer.on ? PERSISTENT : value.thinking;
		return (
			<Dropdown.Root<Level>
				value={shown}
				onValueChange={(level) => {
					if (level === null || level === shown) return;
					if (level === PERSISTENT) void offer.select(true);
					else
						void (offer.on ? offer.select(false) : Promise.resolve(true)).then(
							(ok) => {
								if (ok && level !== value.thinking)
									onChange({ ...value, thinking: level });
							},
						);
				}}
			>
				<Dropdown.Trigger
					aria-label={t("level")}
					className={styles["level"]}
					data-persistent={offer.on}
					density="compact"
					variant="ghost"
				>
					<Dropdown.Value>{name(shown)}</Dropdown.Value>
				</Dropdown.Trigger>
				<Dropdown.Portal>
					<Dropdown.Positioner align="start">
						<Dropdown.Popup>
							<Dropdown.List>
								{[...levels, PERSISTENT as Level].map((level) => (
									<Dropdown.Item key={level} value={level}>
										<Dropdown.ItemText>{name(level)}</Dropdown.ItemText>
										<Dropdown.ItemIndicator />
									</Dropdown.Item>
								))}
							</Dropdown.List>
						</Dropdown.Popup>
					</Dropdown.Positioner>
				</Dropdown.Portal>
			</Dropdown.Root>
		);
	}

	entryRenderer(self, Reminder, function PersistentNotice({ committed }) {
		const { t } = useMessages(messages);
		const content = committed?.model?.[0]?.content;
		if (typeof content !== "string") return null;
		const body = content
			.replace(/<persistent_mode>|\n?<\/persistent_mode>/g, "")
			.trim()
			.replace(/(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})Z/g, "$1 $2 UTC");
		const deadline = /^Persistent working deadline: ([^\n.]+)/m.exec(body)?.[1];
		const summary = body.startsWith("Persistent mode is off.")
			? t("off")
			: body.startsWith("Persistent mode is on.")
				? t("on")
				: deadline
					? t("until", deadline)
					: undefined;
		// The agent also gets the time with each request. That is not news.
		if (!summary) return null;
		return (
			<details className={styles["notice"]}>
				<summary>{summary}</summary>
				<div>{body}</div>
			</details>
		);
	});
	contribute(host, id + "-composer", (part) => {
		part.contribute(Translations, messages.translations);
		composerPart(part, {
			slot: "footer",
			part: id,
			component: ({ where }) =>
				where.session && where.conversation ? (
					<OfferPersistent
						session={where.session}
						conversation={where.conversation}
					/>
				) : null,
		});
	});
	contribute(host, id + "-picker", (part) => {
		const replacement = componentOf(ModelPicker, PickerWithPersistent, {
			replaces: true,
		});
		const components = part.writable<(typeof replacement)[]>([]);
		part.contribute(Components, components);
		let yields = false;
		const install = () =>
			components.set(BuiltIn && !yields ? [replacement] : []);
		// Wrap whichever picker is there: Roam's own, or another plugin's.
		part.on(part.registry(Components), ({ value }) => {
			const found = value?.get(ModelPicker.name)?.value.component;
			if (!found || found === replacement.component || BuiltIn) return;
			// The registry erases props. This entry was registered for this token.
			BuiltIn = found as unknown as ComponentType<ModelPickerProps>;
			install();
		});
		part.on(part.registry(ComposerParts), ({ value }) => {
			const next = id !== PCC_PART && !!value?.has(PCC_PART);
			if (next === yields) return;
			yields = next;
			install();
		});
	});
}
