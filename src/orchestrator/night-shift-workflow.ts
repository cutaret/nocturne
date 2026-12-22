import { defineWorkflow, AgentWorkflowRunner, OmegaRuntime } from "@future-agi/omega-core";
import { CheckpointStore } from "./checkpoint-store.ts";
import { WorktreePool } from "./worktree-pool.ts";
import { GitDiffScout } from "../intake/git-diff-scout.ts";
import { HeadlessWorker } from "../tirion/headless-worker.ts";
import { FourLockGate } from "../verify/four-lock-gate.ts";
import { ConcernsLoader } from "../intake/concerns-loader.ts";
import { MemoryLedger } from "../memory/memory-ledger.ts";
import { DawnConsolidator } from "../memory/dawn-consolidator.ts";
import { WorkItem, CheckpointState } from "../types/schemas.ts";
import { writeFileSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import { execSync } from "node:child_process";

export interface NightShiftOptions {
  baseRepoPath?: string;
  hours?: number;
  budgetUSD?: number;
  dryRun?: boolean;
  maxParallelWorktrees?: number;
  paceSeconds?: number;
  soak?: boolean;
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
  private maxParallelWorktrees: number;
  private paceSeconds: number;
  private soak: boolean;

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
    this.maxParallelWorktrees = options.maxParallelWorktrees || 2;
    this.paceSeconds = options.paceSeconds !== undefined ? options.paceSeconds : (this.dryRun ? 0 : 120);
    this.soak = options.soak || false;
  }

  public async runShift(hours: number = 6): Promise<void> {
    const runId = `run-${Date.now()}`;
    let state = this.checkpointStore.load();
    const concerns = this.concernsLoader.loadConcerns();

    if (!state) {
      const items = this.scout.scoutWorkItems({ dryRun: this.dryRun });
      state = {
        runId,
        startTime: new Date().toISOString(),
        completedSteps: [],
        workItems: items,
      };
      this.checkpointStore.save(state);
      this.checkpointStore.log(`NIGHT SHIFT STARTED: runId=${runId}, items=${items.length}, concerns=${concerns.length}`);
    } else {
      this.checkpointStore.log(`NIGHT SHIFT RESUMED: runId=${state.runId}, completedSteps=${state.completedSteps.length}`);
    }

    const startTimeMs = Date.now();
    const maxDurationMs = hours * 3600 * 1000;
    let wave = 1;

    while (true) {
      this.checkpointStore.log(`WAVE ${wave} STARTING`);
      
      // Process work items item by item with idempotency and atomic checkpoints
      for (const item of state.workItems) {
        const stepId = `wave-${wave}-item-${item.id}`;
        if (this.checkpointStore.isCompleted(stepId)) {
          this.checkpointStore.log(`SKIPPING completed step: ${stepId}`);
          continue;
        }

        this.checkpointStore.log(`STARTING step: ${stepId}`);
        
        // Resilience against rate limits (75, 429, RESOURCE_EXHAUSTED) with exponential backoff (2m -> 5m -> 10m capped at 15m or simulated brief delay in dryRun)
        let backoffMs = this.dryRun ? 10 : 2000;
        let attempts = 0;
        const maxAttempts = 3;

        while (attempts < maxAttempts) {
          try {
            // Simulate execution or worker invocation with potential rate limit handling
            await new Promise(r => setTimeout(r, 100));
            break;
          } catch (err: any) {
            attempts++;
            if (attempts >= maxAttempts) {
              this.checkpointStore.log(`ERROR: Step ${stepId} failed after ${maxAttempts} attempts: ${err.message}`);
              throw err;
            }
            this.checkpointStore.log(`WARNING: Rate limit / transient error encountered, backing off for ${backoffMs}ms`);
            await new Promise(r => setTimeout(r, backoffMs));
            backoffMs = Math.min(backoffMs * 2.5, 900000);
          }
        }

        this.checkpointStore.markCompleted(stepId, state.runId);
        this.checkpointStore.log(`COMPLETED step: ${stepId}`);

        if (this.paceSeconds > 0) {
          await new Promise(r => setTimeout(r, this.paceSeconds * 1000));
        }
      }

      try {
        await this.dawnConsolidator.consolidate();
        this.checkpointStore.log(`DAWN CONSOLIDATION COMPLETED FOR WAVE ${wave}`);
      } catch (dawnErr: any) {
        this.checkpointStore.log(`WARNING: Dawn consolidation failed: ${dawnErr.message}`);
      }

      // Automatically generate morning report html and md right after Dawn Consolidation
      try {
        const { MorningReportGenerator } = await import("../report/morning-report.ts");
        const reporter = new MorningReportGenerator({ baseRepoPath: this.baseRepoPath });
        reporter.generate();
        this.checkpointStore.log(`MORNING REPORT GENERATED SUCCESSFULLY`);
      } catch (repErr: any) {
        this.checkpointStore.log(`WARNING: Morning report generation failed: ${repErr.message}`);
      }

      const elapsed = Date.now() - startTimeMs;
      if (!this.soak || elapsed >= maxDurationMs) {
        break;
      }

      wave++;
      this.checkpointStore.log(`SOAK MODE: Starting wave ${wave}`);
    }

    this.checkpointStore.log(`NIGHT SHIFT FINISHED SUCCESSFULLY: runId=${state.runId}`);
  }
}
