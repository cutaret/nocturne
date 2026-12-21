# Nocturne — Engineering & Verification Rules
## Project Summary
Nocturne is an autonomous, crash-safe Night-Shift Code Hardener built with Tirion and orchestrated on Future AGI's Omega framework. It runs in two modes:
- \
octurne check --diff <ref>\: fast 3-5 min pre-PR hardening on changed files.
- \
octurne shift --hours <n> --budget <usd>\: 6+ hour unattended overnight hardening across 3 tracks (SonarQube security/slop cleanup, copy-paste deduplication, surgical boundary hardening).
## Mandatory Tech Stack & Verified APIs
- Runtime: Node.js >= 22.18, TypeScript (ESM, \"type": "module"\), \itest\ for tests.
- Omega packages: \@future-agi/omega-core\, \@future-agi/omega-sdk\, \@future-agi/omega-memory\. Never install \@omega/*\.
- Workflow & crash safety: Follow \uture-agi/omega\ Cookbook 39 (\39-crash-safe-workflow\) using \defineWorkflow\, \AgentWorkflowRunner\, \OmegaRuntime\, \ProviderRegistry\, \ToolRegistry\, \	oolStep\, \gentStep\, \inputStep\, \outputStep\, and atomic disk checkpoints (\writeFileSync(tmp)\ + \enameSync(tmp, target)\).
- CLI subagent supervision: Follow Cookbook 52 (\52-supervise-cli-subagents\) using \CommandSubagentRunner\, \createShellSubagentProfile\, and \LocalSandbox\ to supervise headless \	irion\.
- Persistent memory: Use \SqliteVectorMemoryStore.open(dbPath)\ from \@future-agi/omega-memory\ (built-in \
ode:sqlite\, zero external DB). Every \put()\ must pass \{ scope, workspaceId, content, tags, importance }\.
- Headless Tirion invocation flags:
  - \	irion --cd <worktreePath> --prompt @<promptFile> --format result-json --prompt-permission-mode fail-on-ask --timeout <sec>\
  - Parse JSON stdout fields: \inal_text\, \outcome\, \session_id\, \usage\.
  - Repair loops use \	irion --cd <worktreePath> --resume <session_id> --prompt @<feedbackFile> --format result-json --prompt-permission-mode fail-on-ask --timeout <sec>\.
  - Exit code \75\ is a transient provider disconnect and should be retried with backoff. Exit code \143\ is timeout/signal.
## Non-Negotiable Safety, Crash & Windows D: Drive Rules
1. Place all git worktrees and temp directories inside the repo (\.nocturne/worktrees/<shortId>\, \.nocturne/tmp/\) and propagate \TEMP\/\TMP\ to \.nocturne/tmp\ on child processes so nothing writes to \C:\.
2. Keep worktree IDs short (6-char hashes or \w1\, \w2\) to stay well under Windows path limits.
3. On Windows, retry \git worktree remove\ with short backoff (3 attempts) on \EBUSY\/\EPERM\ before \git worktree prune\.
4. Every completed module/step writes an idempotency key to the atomic checkpoint file BEFORE starting the next unit. On restart after a kill, finished tasks must never be re-executed.
5. For the automated pull-the-plug test (\checkpoint-crash.test.ts\), terminate the spawned child process tree cleanly on Windows (\	askkill /PID <pid> /T /F\ on \win32\, \SIGKILL\ on POSIX).
6. Append ISO-8601 timestamped structured lines to \uns/night-shift.log\.
7. Anti-cheat invariant: Reject any generated diff containing \NOSONAR\, \@ts-ignore\, \@ts-expect-error\, \eslint-disable\, \.skip(\, \.only(\, or deleted assertions.
## Code Quality Rules (SonarQube Cloud Gate)
- Keep functions <= 40 lines and cognitive complexity <= 12. Extract helpers early.
- Never leave empty \catch\ blocks or swallow errors; log or rethrow with typed error context.
- Avoid \ny\, unused variables, and \// NOSONAR\.
- Prefer \
ode:\ prefix for built-in imports (\
ode:fs\, \
ode:path\, \
ode:child_process\).
- Write deterministic unit tests for every module in \	ests/\.