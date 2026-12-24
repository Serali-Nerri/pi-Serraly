### Eval

**You own the experiment design. Plan, blind, run, synthesize.** Scale the design to the change. Skip full evals for mechanical fixes and use only the controls that can change the merge decision.

**Non-negotiables for blinding:**

- No `eval`, `test`, `judge`, `experiment`, `rubric`, `score`, `compare`, `benchmark`, `candidate`, or `arena` in any directory, file, or prompt the candidate sees.
- The candidate prompt looks like an organic user request. State the goal, not the meta.
- No chain-eliciting cues. Don't ask the candidate to list which skills, principles, or files they applied. Ask for design notes generally and grade chain-following from code shape, not self-report.
- Sanitize directory and slug names. Use project-shaped names a user might pick.
- Don't tell the candidate other candidates exist.
- The judge can know it's judging but sees outputs by sanitized label only, never by profile or model name.
- When scoring two variants, have one judge score both sets in a single pass on one scale, blind to which set each output came from. For pairwise judging, swap A/B order across two passes. Count verdicts that flip as ties, and check whether the judge favors longer answers.

**Steps:**

1. **Frame and preregister.** Freeze the variants, tasks, grading checks, exclusion rule, and promotion threshold before running. Pair the variant with an unmodified control on identical `(task, profile)` cells. Add a negative-control task if the edit could trigger on unrelated work or make it more verbose. For an edit with multiple parts, run an ablation. Test a minimal subset or remove one part at a time. Define deterministic checks first. Write a rubric with three to six criteria only for aspects that need subjective grading. Keep the checks and rubric hidden from candidates.
2. **Set up sanitized environments.** Give each run its own working directory with its assigned version. Include the context the task would normally come with, such as a project skeleton and relevant skills.
3. **Write organic prompts.** Use what a user would type without revealing what's being measured. Pilot the baseline once to rule out ceiling or floor effects before scaling up.
4. **Spawn N parallel candidates** using independent subagents per the **arena** skill's Phase B. Use distinct profiles when available. Use the same prompt for both arms of each `(task, profile)` cell. Run `k >= 2` independent trials per arm in each cell when run-to-run variance could change the verdict. Report the spread or `pass^k` and call gaps within the noise inconclusive.
5. **Run deterministic checks first.** If they don't decide the outcome, use one blinded judge per the **arena** skill's Phase C. Prefer a separate judge profile when available. Give the judge outputs by sanitized label and the subjective rubric only. Omit profile and model names.
6. **Check adherence and contamination in transcripts.** Read only the [Pi saved session](../references/session-history.md) for each candidate you launched in its sanitized directory. Confirm that the treatment arm opened the variant. Check for reads of sibling variants, Git history, or other runs that could contaminate either arm. Grade chain-following from the files the candidate opened and the output, not self-report. If any run drops out or fails to follow its assignment, report intention-to-treat totals across all assigned runs before reporting results for runs that followed the protocol.
7. **Read every candidate output** end to end. If a judge ran, compare your assessment with its verdict. Check disagreements for bias or an ambiguous rubric. Include blinded baseline-vs-variant pairs for prose and other outputs that depend on human judgment.

**Reply:** variant under test, checks and rubric, per-candidate notes, judge's verdict (if run), blinded pairs (when prose or judgment matters), your synthesis, and a recommendation to promote, trim, or reject the variant.
