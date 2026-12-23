# Nocturne

**Autonomous Overnight Code-Hardening Agent** built with **Node 22 (ESM)**, **Omega (`@future-agi/omega-core` & `@future-agi/omega-memory`)**, **Tirion (headless mode)**, and **SonarQube Cloud**.

Nocturne runs unattended multi-wave hardening shifts in isolated Git worktrees, verifies every candidate change through a strict **4-Lock Trust Gate**, recovers cleanly from mid-shift crashes via atomic checkpoints, consolidates cross-file patterns in SQLite memory, and leaves an interactive **Morning Shift Briefing** (`runs/morning-report.html`) ready for engineers at dawn.

---

## Architecture

1. **Intake & Prioritization (`src/intake/git-diff-scout.ts`, `src/intake/concerns-loader.ts`)**
   - Queries **SonarQube Cloud** (`api/issues/search`) for live Bugs, Vulnerabilities, and Code Smells alongside Git churn and `.nocturne/concerns.md` project invariants.
   - Routes modules across three tracks: **Track 1 (Sonar/Security)**, **Track 2 (Copy-Paste Dedup)** (`src/tracks/track2-dedup.ts`), and **Track 3 (Boundary Mutation Hardening)** (`src/tracks/track3-boundary.ts`).

2. **Isolated Worktree Execution (`src/orchestrator/worktree-pool.ts`, `src/tirion/headless-worker.ts`)**
   - Spins up a disposable Git worktree per work item (`git worktree add -B`) with Windows-safe `node_modules` junctions and `.nocturne/tmp` isolation.
   - Orchestrates each step via `@future-agi/omega-core` workflows (`createOmega`, `defineWorkflow`, `toolStep`) and invokes headless `tirion` (`--in-process --access workspace --format result-json`) with automatic rate-limit detection, bounded cooldown backoff, and `--resume` feedback loops on gate failures.

3. **4-Lock Trust Gate (`src/verify/four-lock-gate.ts`, `src/verify/anticheat-diff.ts`)**
   - **Lock 1 — Unit Tests:** Runs the test suite inside the isolated worktree.
   - **Lock 2 — Flake Stress:** Repeats tests consecutively to catch flaky edits.
   - **Lock 3 — Anti-Cheat Diff Guard:** Blocks diffs introducing static-analysis suppressions, TypeScript ignore directives, skipped/focused tests, or protected-path edits.
   - **Lock 4 — TypeScript Check:** Runs `tsc --noEmit` strictly before accepting any change.
   - Unverified or failing changes are rolled back cleanly and logged in the **Honest Rollback Ledger**.

4. **Crash-Safe Checkpointing, Memory Ledger & Dawn Consolidation**
   - Atomic temp-file-and-rename checkpoints (`src/orchestrator/checkpoint-store.ts`) verified by `tests/checkpoint-crash.test.ts` (spawns a live shift, kills it mid-run, and verifies resumption skips completed steps).
   - Persistent SQLite vector memory via `@future-agi/omega-memory` (`SqliteVectorMemoryStore` in `src/memory/memory-ledger.ts`) synthesized after each wave by `src/memory/dawn-consolidator.ts`.
   - Interactive HTML & Markdown Morning Report (`src/report/morning-report.ts`) with Wave Throughput charts, Module Health Matrix, Honest Rollback Ledger, and Web Speech API 30-second audio handover.

---

## Verified Unattended Shift Proof (`runs/`)

Committed directly from a real **6.25-hour continuous shift** (`run-1797964167138`, resuming a prior checkpoint across sessions):

| Metric | Recorded Value | Artifact |
| :--- | :--- | :--- |
| Continuous Run & Waves | 7 waves (89 completed checkpoint steps) | [`runs/night-shift.log`](runs/night-shift.log) |
| Modules Verified via 4-Lock Gate | 79 verified passes | [`runs/morning-report.md`](runs/morning-report.md) |
| Honest Rollbacks Logged | 5 (zero unverified changes merged) | [`runs/morning-report.html`](runs/morning-report.html) |
| Graceful Rate-Limit Cooldowns | 5 (180s–900s bounded backoff, 0 crashes) | [`runs/night-shift.log`](runs/night-shift.log) |
| Cross-Session Crash Recoveries | 1 (`NIGHT SHIFT RESUMED`) | [`runs/night-shift.log`](runs/night-shift.log) |
| Dawn Consolidation Events | 79 cross-file shift events synthesized | [`runs/dawn-report.md`](runs/dawn-report.md) |

---

## Quickstart

~~~bash
npm install
npm run build
npm test
~~~

### CLI Commands

~~~bash
# Fast pre-PR anti-cheat check against current Git diff
node dist/cli.js check --diff HEAD

# Run an unattended multi-wave hardening shift (uses .env for SONAR_TOKEN / SONAR_PROJECT_KEY)
node --env-file=.env dist/cli.js shift --target /path/to/repo --hours 6 --budget 10 --pace-seconds 180 --soak

# Regenerate the Morning Shift Briefing HTML & Markdown reports
node dist/cli.js report --target /path/to/repo
~~~

---

## Stack

- **Runtime:** Node.js 22 (ESM, built-in `node:test` + `node:sqlite`) & TypeScript
- **Agent Orchestration & Memory:** `@future-agi/omega-core`, `@future-agi/omega-memory` (`SqliteVectorMemoryStore`)
- **Headless Coding Worker:** `tirion` CLI (`--in-process`, `--format result-json`, `--resume`)
- **Static Quality Gate:** [SonarQube Cloud (`cutaret_nocturne`)](https://sonarcloud.io/project/overview?id=cutaret_nocturne) — Quality Gate Passed (0 open issues, 0.0% duplication)

---

## AI Tools Used

- **Tirion** — Headless coding worker executing code-hardening passes in isolated Git worktrees (powered by Google Gemini models).
- **Google Gemini** — Used alongside Tirion for architecture planning, debugging, and documentation assistance.
