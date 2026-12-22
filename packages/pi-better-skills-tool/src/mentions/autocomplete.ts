import { type AutocompleteProvider, fuzzyFilter } from "@earendil-works/pi-tui";
import type { CatalogSkill } from "../discovery.js";
import type { SkillIndex } from "./index-store.js";
import { hasMentionBoundary } from "./parser.js";

function mentionPrefix(textBeforeCursor: string): string | undefined {
	const match = /\$[A-Za-z0-9-]*$/.exec(textBeforeCursor);
	return match && hasMentionBoundary(textBeforeCursor, match.index)
		? match[0]
		: undefined;
}

export function createMentionAutocomplete(
	index: Pick<SkillIndex, "listForUserMention">,
): (inner: AutocompleteProvider) => AutocompleteProvider {
	const wrapped = new WeakSet<AutocompleteProvider>();
	return (inner) => {
		if (wrapped.has(inner)) return inner;
		const provider: AutocompleteProvider = {
			triggerCharacters: ["$"],
			async getSuggestions(lines, cursorLine, cursorCol, options) {
				const beforeCursor = (lines[cursorLine] ?? "").slice(0, cursorCol);
				const prefix = mentionPrefix(beforeCursor);
				if (prefix) {
					const query = prefix.slice(1).toLowerCase();
					const exact: CatalogSkill[] = [];
					const startsWith: CatalogSkill[] = [];
					const rest: CatalogSkill[] = [];
					for (const skill of index.listForUserMention()) {
						if (skill.name === query) exact.push(skill);
						else if (skill.name.startsWith(query)) startsWith.push(skill);
						else rest.push(skill);
					}
					const matches = [
						...exact,
						...startsWith,
						...fuzzyFilter(rest, query, (skill) => skill.name),
					];
					const items = matches.map((skill) => {
						const label = `$${skill.name}`;
						const source = [skill.sourceInfo?.scope, skill.category]
							.filter(Boolean)
							.join("/");
						const description = skill.description.replace(/\s+/g, " ").trim();
						return {
							value: label,
							label,
							description: source ? `[${source}] ${description}` : description,
						};
					});
					return items.length ? { prefix, items } : null;
				}

				const suggestions = await inner.getSuggestions(
					lines,
					cursorLine,
					cursorCol,
					options,
				);
				const trimmed = beforeCursor.trimStart();
				if (!suggestions || !trimmed.startsWith("/") || trimmed.includes(" "))
					return suggestions;
				const items = suggestions.items.filter(
					(item) => !item.value.startsWith("skill:"),
				);
				return items.length ? { prefix: suggestions.prefix, items } : null;
			},
			applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
				if (!prefix.startsWith("$") || !item.value.startsWith("$")) {
					return inner.applyCompletion(
						lines,
						cursorLine,
						cursorCol,
						item,
						prefix,
					);
				}
				const line = lines[cursorLine] ?? "";
				const before = line.slice(0, cursorCol - prefix.length);
				const after = line.slice(cursorCol).replace(/^[A-Za-z0-9-]* ?/, "");
				const completed = before + item.value + " ";
				const updated = [...lines];
				updated[cursorLine] = completed + after;
				return { lines: updated, cursorLine, cursorCol: completed.length };
			},
			shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
				const beforeCursor = (lines[cursorLine] ?? "").slice(0, cursorCol);
				if (mentionPrefix(beforeCursor)) return true;
				return (
					inner.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ??
					true
				);
			},
		};
		wrapped.add(provider);
		return provider;
	};
}
