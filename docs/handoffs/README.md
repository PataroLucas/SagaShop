# Cross-provider recovery protocol

Before reassigning an unfinished task, save a document named for its task ID in this directory and update [state](../../PROJECT_STATE.md) and [tasks](../../TASKS.md). A parallel design contribution has its own owner and does not by itself switch the lead. Preserve uncommitted work. Never copy credentials, private logs or unrelated changes into a handoff.

1. Record ID, sprint, phase, gate, objective, original provider and model, requested effort, reason, proposed fallback, quota group if known and existing authorization.
2. Record branch, absolute worktree path, base and current commit, tracked diff and untracked file inventory, allowed files, dependencies and relevant ADR, API, event and review references.
3. Capture completed decisions, unresolved objections, last successful command, actual validation evidence, failed or skipped checks, remaining work, acceptance criteria and exactly one next action.
4. Include a self-contained brief specifying role, objective, non-goals, allowed changes, validation, deliverable, stop condition and where to record the result. Verify that the recipient can see the same material. Never assume another checkout contains uncommitted work.
5. On interruption reconstruct from status, diff, files, available sanitized evidence and current documentation. Continue from the first incomplete action. If cross-provider execution is unavailable, give the owner the brief to open with the specified provider. Continue authorized independent work. If no eligible route remains, checkpoint and suspend.
