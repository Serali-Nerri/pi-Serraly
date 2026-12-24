import {
	ActionRow,
	CheckIcon,
	CloseIcon,
	RestartAltIcon,
	RowList,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";

export interface RecommendedChange {
	label: string;
	from: string;
	to: string;
}

/** Only what would actually change. */
export function change(
	label: string,
	from: string,
	to: string,
): RecommendedChange[] {
	return from === to ? [] : [{ label, from, to }];
}

/** Shows what the recommended settings change here before applying them. Gone once nothing differs. */
export function UseRecommended({
	changes,
	pending,
	apply,
}: {
	changes: readonly RecommendedChange[];
	pending: boolean;
	apply: () => void;
}) {
	const [open, setOpen] = useState(false);
	if (!changes.length) return null;
	if (!open)
		return (
			<RowList>
				<ActionRow
					label="Use recommended settings"
					Icon={RestartAltIcon}
					onChoose={() => setOpen(true)}
				/>
			</RowList>
		);
	return (
		<RowList>
			{changes.map(({ label, from, to }) => (
				<ValueRow key={label} label={label} value={from + " → " + to} />
			))}
			<ActionRow
				label="Use these"
				Icon={CheckIcon}
				disabled={pending}
				onChoose={() => {
					setOpen(false);
					apply();
				}}
			/>
			<ActionRow
				label="Cancel"
				Icon={CloseIcon}
				onChoose={() => setOpen(false)}
			/>
		</RowList>
	);
}
