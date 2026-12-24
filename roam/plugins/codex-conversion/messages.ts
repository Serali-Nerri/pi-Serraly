// Texts people read in howaboua.pcc.

import { pccPlugin } from "./plugin.ts";

export const messages = pccPlugin.messages({
	en: {
		kindTitle: "PCC",
		ranCell: "Ran a cell",
		ranCells: (count: number, place: "first" | "later") =>
			(place === "first" ? "Ran " : "ran ") +
			(count === 1 ? "a cell" : count + " cells"),
		waits: (count: number, place: "first" | "later") =>
			(place === "first" ? "Checked " : "checked ") +
			(count === 1 ? "a cell" : count + " cells"),
		preparingCell: "Preparing a cell",
		interruptedCell: "Cell interrupted",
		runningCell: "Running a cell",
		waited: "Waited for code cell",
		waiting: "Waiting for code cell",
		stopCell: "Requested a stop for the code cell",
		stoppingCell: "Stopping code cell",
		back: "Back",
		notebook: "PCC Notebook",
		notebookLine:
			"Share ready-made scripts and values with the agent in .pi/notebook.ts. Every chat in the project can use them, and store() keeps its values there too.",
		notebookOff:
			"The agent doesn’t see this. Turn on PCC Notebook in PCC’s settings.",
		notebookEmpty:
			"Scripts you and the agent share. Save one here and every chat in this project can run it by name.",
		notebookUnavailable: "Can’t open this project’s notebook.",
		addScript: "Add script",
		runScript: (name: string) => "Ask the agent to run " + name,
		runRequest: (usage: string) =>
			"Run `" + usage + "` from the project notebook and show me the result.",
		editItem: (name: string) => "Edit " + name,
		removeItem: (name: string) => "Delete " + name,
		removeTitle: (name: string) => "Delete " + name + "?",
		removeNote: "Chats in this project can’t use it any more.",
		saveItem: "Save",
		cancelItem: "Cancel",
		itemChanged: (name: string) =>
			name +
			" changed while you were editing. Copy your version, cancel and try again.",
		sourceLabel: "Script",
		values: "Values",
		scripts: "Scripts",
		nativeAction: (action: string) => action,
		patch: "Edited files",
		patching: "Editing files",
		viewedMedia: "Viewed media",
		viewingMedia: "Viewing media",
		changedReasoning: "Changed reasoning effort",
		cellRunning: "Code cell still running",
		shellFinished: "Command finished",
		shellFailed: (code: number) => "Command failed · Exit " + code,
		shellLost: "Connection lost · Command outcome unknown",
		output: "Output",
		tickUse: "Use",
		tickConfigure: "Configure",
		groupGeneral: "General",
		toolExposure: "Tool exposure",
		toolScope:
			"Choose which tools the agent knows about from the start. Showing fewer leaves more room for your conversation. Other plugins may still mention these tools.",
		refreshTools: "Refresh tools",
		loadingTools: "Loading tools…",
		toolSession: "Preview tools from",
		chooseSession: "Choose a session",
		noSessions: "Open a session in this workspace to preview its tools.",
		noToolAccess:
			"You need Configure access to the session’s agent to see its tools.",
		exposureGuide:
			"Direct: the agent sees how to call the tool. Deferred: it sees only the name and looks up the rest. Hidden: it has to search for the tool. Disabled: it can’t use the tool.",
		direct: "Direct",
		deferred: "Deferred",
		grouped: "Grouped",
		hidden: "Hidden",
		disabled: "Disabled",
		mixed: "Mixed",
		resetTools: "Reset changes",
		resetTool: (mode: string) => "Reset to " + mode,
		toolSearch: "Find a tool or action",
		clearSearch: "Clear search",
		noTools: "No matching tools",
		applyTools: (count: number) =>
			count === 1 ? "Change 1 tool" : "Change " + count + " tools",
		chooseMode: "Set mode",
		toolCost: (count: number, tokens: number) =>
			count + " tools · ~" + tokens + " prompt tokens for this list",
		toolActions: (count: number) => count + " actions",
		unavailableTools: "Saved for other registrations",
		changedTool: "Edited",
		groupOverrides: "Model overrides",
		cells: "Run code in cells",
		cellsLine:
			"The agent works through short TypeScript cells that call its tools. Turn this off to use another execution plugin.",
		allowShell: "Allow shell commands",
		allowShellLine:
			"Let the agent run commands like git status on the conversation’s machine. Turn this off to close active PCC shells and keep using other tools without direct shell access.",
		modelScope: "Model scope",
		modelScopeLine:
			"Automatic covers Codex and GPT models. With All providers, you can turn off Roam’s Coding tools plugin. Keep it on for sessions that need native read, write, edit or bash.",
		modelScopeAll: "All providers",
		modelScopeAutomatic: "Automatic (Codex and GPT)",
		modelScopeSelected: "Selected models",
		autoReasoning: "Auto reasoning",
		autoReasoningLine:
			"Let the agent think harder when a task gets difficult. It never goes below the level you chose, and returns to it when the task ends. Only some models support this.",
		viewImageFallback: "Image description fallback",
		viewImageFallbackLine:
			"When a model can’t see images, ask another model to describe them.",
		imageDescriptionModel: "Image description model",
		timeReminder: "Current time reminders",
		timeReminderLine:
			"Tell the agent the current time while it works. Reminders never start a turn.",
		timeReminderOff: "Off",
		timeReminderMinutesValue: (minutes: number) => `${minutes} min`,
		overridesNote:
			"Turn PCC on or off for individual models. Remove an entry to follow the model scope again.",
		overrideAdd: "Add override",
		overrideAddPlaceholder: "provider/modelId",
		overrideOn: "On",
		overrideOff: "Off",
		overrideRemove: "Remove (follow scope)",
		overrideInvalid: "Use provider/modelId format without spaces.",
	},
});
