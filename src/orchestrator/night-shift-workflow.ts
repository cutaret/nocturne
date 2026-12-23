import {
  createOmega,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
} from "@future-agi/omega-core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ConcernsLoader } from "../intake/concerns-loader.js";
import { GitDiffScout } from "../intake/git-diff-scout.js";
import { DawnConsolidator } from "../memory/dawn-consolidator.js";
import { MemoryLedger } from "../memory/memory-ledger.js";
import { MorningReportGenerator, ShiftItemOutcome, ShiftMetrics } from "../report/morning-report.js";
import { HeadlessWorker } from "../tirion/headless-worker.js";
import { FourLockResult, WorkItem } from "../types/schemas.js";
import { execGit } from "../utils/git-exec.js";
import { FourLockGate } from "../verify/four-lock-gate.js";
import { CheckpointStore } from "./checkpoint-store.js";
import { WorktreeInfo, WorktreePool } from "./worktree-pool.js";
export interface NightShiftOptions {
  baseRepoPath?: string;
  hours?: number;
  budgetUSD?: number;
  dryRun?: boolean;
  maxParallelWorktrees?: number;
  paceSeconds?: number;
  soak?: boolean;
}
interface PendingStepContext {
  item: WorkItem;
  runId: string;
  concerns: string[];
  metrics: ShiftMetrics;
  deadlineMs: number;
}
function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
export function extractCostUSD(usage: unknown, seen = new Set<object>()): number {
  if (!usage || typeof usage !== "object") return 0;
  if (seen.has(usage)) return 0;
  seen.add(usage);
  if (Array.isArray(usage)) {
    return usage.reduce((sum, entry) => sum + extractCostUSD(entry, seen), 0);
  }
  const record = usage as Record<string, unknown>;
  if (typeof record.estimated_usd_micros === "number" && Number.isFinite(record.estimated_usd_micros)) {
    return record.estimated_usd_micros / 1_000_000;
  }
  for (const key of ["cost_usd", "costUsd", "total_cost_usd", "estimated_cost_usd"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  let nestedTotal = 0;
  for (const value of Object.values(record)) {
    if (value && typeof value === "object") {
      nestedTotal += extractCostUSD(value, seen);
    }
  }
  return nestedTotal;
}
export class NightShiftRunner {
  private baseRepoPath: string;
  private checkpointStore: CheckpointStore;
  private worktreePool: WorktreePool;
  private scout: GitDiffScout;
  private worker: HeadlessWorker;
  private gate: FourLockGate;
  private concernsLoader: ConcernsLoader;
  private memoryLedger: MemoryLedger;
  private dawnConsolidator: DawnConsolidator;
  private dryRun: boolean;
  private budgetUSD: number;
  private paceSeconds: number;
  private soak: boolean;
  private omegaApp: ReturnType<typeof createOmega>;
  private stepWorkflow: ReturnType<typeof defineWorkflow>;
  private pendingSteps = new Map<string, PendingStepContext>();
  private activeStepId = "";
  constructor(options: NightShiftOptions = {}) {
    this.baseRepoPath = resolve(options.baseRepoPath || process.cwd());
    this.checkpointStore = new CheckpointStore(
      resolve(this.baseRepoPath, ".nocturne/checkpoint.json"),
      resolve(this.baseRepoPath, "runs/night-shift.log")
    );
    this.worktreePool = new WorktreePool(this.baseRepoPath);
    this.scout = new GitDiffScout(this.baseRepoPath);
    this.worker = new HeadlessWorker();
    this.gate = new FourLockGate();
    this.concernsLoader = new ConcernsLoader(this.baseRepoPath);
    this.memoryLedger = new MemoryLedger(this.baseRepoPath);
    this.dawnConsolidator = new DawnConsolidator(this.baseRepoPath, this.memoryLedger);
    this.dryRun = options.dryRun || false;
    this.budgetUSD = options.budgetUSD ?? 10;
    this.paceSeconds = options.paceSeconds !== undefined ? options.paceSeconds : this.dryRun ? 0 : 120;
    this.soak = options.soak || false;
    const hardenStepTool = tool({
      name: "nocturne_harden_step",
      description: "Execute one isolated Nocturne hardening step and 4-Lock verification",
      inputSchema: {
        type: "object",
        properties: {
          stepId: { type: "string" },
        },
        required: ["stepId"],
      },
      execute: async (input) => {
        const stepId = typeof input.stepId === "string" ? input.stepId : this.activeStepId;
        const ctx = this.pendingSteps.get(stepId);
        if (!ctx) {
          return { stepId, status: "skipped" };
        }
        this.pendingSteps.delete(stepId);
        if (this.dryRun) {
          await new Promise((r) => setTimeout(r, 300));
          return { stepId, status: "dry_run_ok" };
        }
        await this.processLiveItem(
          ctx.item,
          stepId,
          ctx.runId,
          ctx.concerns,
          ctx.metrics,
          ctx.deadlineMs
        );
        return { stepId, status: "completed" };
      },
    });
    this.omegaApp = createOmega();
    this.stepWorkflow = defineWorkflow({
      id: "nocturne-hardening-step",
      name: "Nocturne Hardening Step",
      steps: [
        inputStep("intake"),
        toolStep("harden", hardenStepTool),
        outputStep("done"),
      ],
    });
  }
  private getMetricsPath(): string {
    return join(this.baseRepoPath, ".nocturne", "shift-metrics.json");
  }
  private loadOrInitMetrics(runId: string, startTime: string): ShiftMetrics {
    const p = this.getMetricsPath();
    if (existsSync(p)) {
      try {
        return JSON.parse(readFileSync(p, "utf-8")) as ShiftMetrics;
      } catch {
        // Re-initialize metrics below if file is unreadable
      }
    }
    return {
      runId,
      startTime,
      lastUpdated: new Date().toISOString(),
      wavesCompleted: 0,
      modulesHardened: 0,
      verifiedClean: 0,
      mutantsKilled: 0,
      duplicatesExtracted: 0,
      rollbacks: 0,
      rateLimitEvents: 0,
      estimatedSpendUSD: 0,
      items: [],
    };
  }
  private saveMetrics(metrics: ShiftMetrics): void {
    const dir = join(this.baseRepoPath, ".nocturne");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    metrics.lastUpdated = new Date().toISOString();
    writeFileSync(this.getMetricsPath(), JSON.stringify(metrics, null, 2), "utf-8");
  }
  private generateReportSafely(): void {
    try {
      const reporter = new MorningReportGenerator({ baseRepoPath: this.baseRepoPath });
      reporter.generate();
    } catch (err: unknown) {
      this.checkpointStore.log(`WARNING: Morning report generation failed: ${getErrorMessage(err)}`);
    }
  }
  private async sleepBounded(ms: number, deadlineMs: number): Promise<void> {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0 || ms <= 0) return;
    await new Promise((r) => setTimeout(r, Math.min(ms, remaining)));
  }
  private preserveVerifiedChanges(
    worktreeInfo: WorktreeInfo,
    stepId: string,
    item: WorkItem
  ): { hasDiff: boolean; patchPath?: string } {
    const status = execGit(["status", "--porcelain"], worktreeInfo.worktreePath).trim();
    if (!status) {
      return { hasDiff: false };
    }
    const diff = execGit(["diff", "HEAD"], worktreeInfo.worktreePath);
    let patchPath: string | undefined;
    if (diff.trim()) {
      const patchesDir = join(this.baseRepoPath, "runs", "patches");
      if (!existsSync(patchesDir)) mkdirSync(patchesDir, { recursive: true });
      const safeStep = stepId.replace(/[^a-zA-Z0-9_-]/g, "-");
      patchPath = join("runs", "patches", `${safeStep}.patch`);
      writeFileSync(join(this.baseRepoPath, patchPath), diff, "utf-8");
    }
    try {
      execGit(["add", "-A"], worktreeInfo.worktreePath);
      execGit(["commit", "-m", `nocturne(${item.track}): harden ${item.filePath}`], worktreeInfo.worktreePath);
    } catch {
      // Patch file preserves the verified diff even if git identity is unset
    }
    return { hasDiff: true, patchPath };
  }
  private buildHardeningPrompt(item: WorkItem, concerns: string[]): string {
    const concernBlock =
      concerns.length > 0
        ? `\nProject invariants from .nocturne/concerns.md:\n${concerns.map((c) => `- ${c}`).join("\n")}\n`
        : "";
    return [
      `Target file: ${item.filePath}`,
      `Track: ${item.track}`,
      `Task: ${item.title}`,
      concernBlock,
      `Hard rules:`,
      `1. Make focused, minimal improvements to ${item.filePath} (and add a regression test only if appropriate).`,
      `2. NEVER add static-analysis suppression comments, TypeScript ignore directives, linter disables, or skipped/focused test modifiers.`,
      `3. NEVER weaken or delete existing test assertions.`,
      `4. Keep functions concise (<= 40 lines, low cognitive complexity).`,
      `5. If ${item.filePath} is already clean and well-typed, leave it untouched and briefly confirm.`,
    ].join("\n");
  }
  private recordOutcome(metrics: ShiftMetrics, outcome: ShiftItemOutcome): void {
    metrics.items.push(outcome);
    if (outcome.status === "hardened") {
      metrics.modulesHardened++;
      if (outcome.track === "boundary") metrics.mutantsKilled++;
      if (outcome.track === "dedup") metrics.duplicatesExtracted++;
    } else if (outcome.status === "verified_clean") {
      metrics.verifiedClean++;
    } else if (outcome.status === "rolled_back") {
      metrics.rollbacks++;
    } else if (outcome.status === "rate_limited") {
      metrics.rateLimitEvents++;
    }
    this.saveMetrics(metrics);
  }
  private recordRollback(
    metrics: ShiftMetrics,
    stepId: string,
    item: WorkItem,
    reason: string,
    tags: string[]
  ): void {
    this.checkpointStore.log(`ROLLBACK: ${item.filePath} rolled back — ${reason}`);
    try {
      this.memoryLedger.record({
        scope: "workspace",
        workspaceId: this.baseRepoPath,
        content: `Rollback on ${item.filePath} (${item.track}): ${reason}`,
        tags,
        importance: 0.85,
      });
    } catch {
      // Do not fail rollback logging if memory store is busy
    }
    this.recordOutcome(metrics, {
      stepId,
      filePath: item.filePath,
      track: item.track,
      status: "rolled_back",
      detail: reason.slice(0, 300),
      timestamp: new Date().toISOString(),
    });
  }
  private async runGateWithRetries(
    worktreePath: string,
    promptDir: string,
    item: WorkItem,
    initialSessionId: string,
    metrics: ShiftMetrics,
    deadlineMs: number
  ): Promise<FourLockResult> {
    let gateResult = this.gate.verify({ worktreePath, filePath: item.filePath, dryRun: false });
    let sessionId = initialSessionId;
    for (let attempt = 1; !gateResult.success && attempt <= 2 && Date.now() < deadlineMs - 30000; attempt++) {
      this.checkpointStore.log(
        `WARNING: 4-Lock Gate failed on ${item.filePath} (${gateResult.reason}). Resuming Tirion session (${attempt}/2)...`
      );
      const feedbackPath = join(promptDir, `feedback-${attempt}.md`);
      writeFileSync(
        feedbackPath,
        `Validation failed:\n${gateResult.reason}\n\nFix the issue cleanly without suppression comments or weakening tests.`,
        "utf-8"
      );
      const resumed = await this.worker.resume(sessionId, feedbackPath, {
        worktreePath,
        promptFile: feedbackPath,
        timeoutSec: Math.max(60, Math.min(180, Math.floor((deadlineMs - Date.now()) / 1000))),
        dryRun: false,
      });
      sessionId = resumed.session_id || sessionId;
      metrics.estimatedSpendUSD += extractCostUSD(resumed.usage);
      gateResult = this.gate.verify({ worktreePath, filePath: item.filePath, dryRun: false });
    }
    return gateResult;
  }
  private async handleLiveItemError(
    err: unknown,
    item: WorkItem,
    stepId: string,
    metrics: ShiftMetrics,
    deadlineMs: number
  ): Promise<void> {
    const msg = getErrorMessage(err);
    if (msg.includes("RATE_LIMITED") || msg.includes("RESOURCE_EXHAUSTED")) {
      const cooldownMs = Math.min(180000 * Math.max(1, Math.min(metrics.rateLimitEvents + 1, 5)), 900000);
      this.checkpointStore.log(
        `RATE_LIMIT: Provider quota hit on ${item.filePath}. Cooling down ${Math.round(cooldownMs / 1000)}s.`
      );
      this.recordOutcome(metrics, {
        stepId,
        filePath: item.filePath,
        track: item.track,
        status: "rate_limited",
        detail: `Provider rate-limited; entered graceful ${Math.round(cooldownMs / 1000)}s cooldown.`,
        timestamp: new Date().toISOString(),
      });
      await this.sleepBounded(cooldownMs, deadlineMs);
      return;
    }
    this.recordRollback(metrics, stepId, item, msg, ["rollback", "error", item.track]);
  }
  private async processLiveItem(
    item: WorkItem,
    stepId: string,
    runId: string,
    concerns: string[],
    metrics: ShiftMetrics,
    deadlineMs: number
  ): Promise<void> {
    if (metrics.estimatedSpendUSD >= this.budgetUSD) {
      this.checkpointStore.log(
        `BUDGET CAP REACHED ($${metrics.estimatedSpendUSD.toFixed(2)} >= $${this.budgetUSD.toFixed(2)}): running zero-token verification on ${item.filePath}`
      );
      const localGate = this.gate.verify({
        worktreePath: this.baseRepoPath,
        filePath: item.filePath,
        dryRun: false,
      });
      this.recordOutcome(metrics, {
        stepId,
        filePath: item.filePath,
        track: item.track,
        status: localGate.success ? "verified_clean" : "rolled_back",
        detail: localGate.success
          ? "Zero-token local 4-Lock verification passed (budget cap preserved)."
          : localGate.reason || "Local verification failed",
        timestamp: new Date().toISOString(),
      });
      return;
    }
    let worktreeInfo: WorktreeInfo | null = null;
    let keepBranch = false;
    try {
      worktreeInfo = this.worktreePool.createWorktree(item.id.slice(0, 12));
      const promptDir = join(worktreeInfo.worktreePath, ".nocturne", "tmp");
      if (!existsSync(promptDir)) mkdirSync(promptDir, { recursive: true });
      const promptFilePath = join(promptDir, `prompt-${item.id}.md`);
      writeFileSync(promptFilePath, this.buildHardeningPrompt(item, concerns), "utf-8");
      const remainingSec = Math.max(60, Math.min(240, Math.floor((deadlineMs - Date.now()) / 1000)));
      const workerResult = await this.worker.run({
        worktreePath: worktreeInfo.worktreePath,
        promptFile: promptFilePath,
        timeoutSec: remainingSec,
        dryRun: false,
      });
      metrics.estimatedSpendUSD += extractCostUSD(workerResult.usage);
      const gateResult = await this.runGateWithRetries(
        worktreeInfo.worktreePath,
        promptDir,
        item,
        workerResult.session_id || "session-resume",
        metrics,
        deadlineMs
      );
      if (!gateResult.success) {
        this.recordRollback(
          metrics,
          stepId,
          item,
          gateResult.reason || "4-Lock Gate failed after resume retries",
          ["rollback", item.track]
        );
        return;
      }
      const saved = this.preserveVerifiedChanges(worktreeInfo, stepId, item);
      keepBranch = saved.hasDiff;
      this.memoryLedger.recordHardening({
        filePath: item.filePath,
        itemId: item.id,
        runId,
      });
      this.recordOutcome(metrics, {
        stepId,
        filePath: item.filePath,
        track: item.track,
        status: saved.hasDiff ? "hardened" : "verified_clean",
        detail: saved.hasDiff
          ? `Hardened and passed all 4 locks (${workerResult.final_text.slice(0, 140)})`
          : "Verified clean through 4-Lock Gate (no edits required).",
        branch: saved.hasDiff ? worktreeInfo.branch : undefined,
        patchPath: saved.patchPath,
        timestamp: new Date().toISOString(),
      });
    } catch (err: unknown) {
      await this.handleLiveItemError(err, item, stepId, metrics, deadlineMs);
    } finally {
      if (worktreeInfo) {
        try {
          this.worktreePool.removeWorktree(
            worktreeInfo.worktreePath,
            keepBranch ? undefined : worktreeInfo.branch
          );
        } catch (cleanErr: unknown) {
          this.checkpointStore.log(`WARNING: Worktree cleanup warning: ${getErrorMessage(cleanErr)}`);
        }
      }
    }
  }
  public async runShift(hours: number = 6): Promise<void> {
    if (!this.dryRun) {
      this.worktreePool.cleanupOrphans();
    }
    const runId = `run-${Date.now()}`;
    let state = this.checkpointStore.load();
    const concerns = this.concernsLoader.loadConcerns();
    if (!state) {
      const items = await this.scout.scoutWorkItemsAsync({ dryRun: this.dryRun });
      state = {
        runId,
        startTime: new Date().toISOString(),
        completedSteps: [],
        workItems: items,
      };
      this.checkpointStore.save(state);
      this.checkpointStore.log(
        `NIGHT SHIFT STARTED: runId=${runId}, items=${items.length}, concerns=${concerns.length}`
      );
    } else {
      this.checkpointStore.log(
        `NIGHT SHIFT RESUMED: runId=${state.runId}, completedSteps=${state.completedSteps.length}`
      );
    }
    const metrics = this.loadOrInitMetrics(state.runId, state.startTime);
    const deadlineMs = Date.now() + hours * 3600 * 1000;
    let wave = 1;
    try {
      while (true) {
        this.checkpointStore.log(`WAVE ${wave} STARTING`);
        for (const item of state.workItems) {
          if (!this.dryRun && Date.now() >= deadlineMs) {
            this.checkpointStore.log(`DEADLINE REACHED: Wrapping up shift cleanly during wave ${wave}`);
            break;
          }
          const stepId = `wave-${wave}-item-${item.id}`;
          if (this.checkpointStore.isCompleted(stepId)) {
            this.checkpointStore.log(`SKIPPING completed step: ${stepId}`);
            continue;
          }
          this.checkpointStore.log(`STARTING step: ${stepId}`);
          this.activeStepId = stepId;
          this.pendingSteps.set(stepId, {
            item,
            runId: state.runId,
            concerns,
            metrics,
            deadlineMs,
          });
          await this.omegaApp.runWorkflow(this.stepWorkflow, { stepId });
          this.checkpointStore.markCompleted(stepId, state.runId);
          this.checkpointStore.log(`COMPLETED step: ${stepId}`);
          this.generateReportSafely();
          if (this.paceSeconds > 0 && Date.now() < deadlineMs) {
            await this.sleepBounded(this.paceSeconds * 1000, deadlineMs);
          }
        }
        metrics.wavesCompleted = Math.max(metrics.wavesCompleted, wave);
        this.saveMetrics(metrics);
        try {
          await this.dawnConsolidator.consolidate();
          this.checkpointStore.log(`DAWN CONSOLIDATION COMPLETED FOR WAVE ${wave}`);
        } catch (dawnErr: unknown) {
          this.checkpointStore.log(`WARNING: Dawn consolidation failed: ${getErrorMessage(dawnErr)}`);
        }
        this.generateReportSafely();
        this.checkpointStore.log(`MORNING REPORT GENERATED SUCCESSFULLY`);
        if (!this.soak || Date.now() >= deadlineMs) {
          break;
        }
        wave++;
        this.checkpointStore.log(`SOAK MODE: Starting wave ${wave}`);
      }
    } finally {
      this.saveMetrics(metrics);
      this.generateReportSafely();
    }
    this.checkpointStore.log(`NIGHT SHIFT FINISHED SUCCESSFULLY: runId=${state.runId}`);
  }
}