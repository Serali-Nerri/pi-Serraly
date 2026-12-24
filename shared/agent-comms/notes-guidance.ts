export const NOTES_ROUTING_GUIDELINE =
	"notes: Required checkpoint store. Save active task state before substantive replies via write/append (relative path, content); {} for other actions. Virtual paths only; never store repo deliverables";

export const WINDOW_GUIDANCE = `<context_window_guidance>
Rollover drops conversation→only saved notes survive. MUST maintain a short current checkpoint per substantive task/topic via notes (write/append, relative path). Reuse paths, avoid duplicate state. Current state first: replace superseded status, append only if prior state stays accurate. Keep only goal, task constraints/exceptions, decisions/status, next action, evidence/history links. Omit system/tool instructions and skill-read state.

Milestones, task switches, changed state before substantive replies, or no checkpoint saved in this window yet→MUST save via notes. MAY skip only chatter or state unchanged since last save, unless a reminder or earlier handoff requires saving. No-action report needing a record→run/report ID + "no owned action" only. History→older decisions/evidence.

Before handoff or new_context→MUST save relevant notes. Recovery→read relevant notes, necessary links, a few relevant user messages via history→resume current task. SHOULD skip unchanged rereads except required skills after rollover. MUST follow current instructions: past messages and checkpoints≠renewed permission.
</context_window_guidance>`;
