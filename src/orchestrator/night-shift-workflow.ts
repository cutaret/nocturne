import { CheckpointStore } from "./checkpoint-store.ts";
import { WorktreePool } from "./worktree-pool.ts";
import { GitDiffScout } from "../intake/git-diff-scout.ts";
import { HeadlessWorker } from "../tirion/headless-worker.ts";
import { FourLockGate } from "../verify/four-lock-gate.ts";
import { WorkItem, CheckpointState } from "../types/schemas.ts";
import { writeFileSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import { execSync } from "node:child_process";

export interface NightShiftOptions {
  baseRepoPath?: string;
  hours?: number;
  budgetUSD?: number;
  dryRun?: boolean;
}

export class NightShiftRunner {
  private baseRepoPath: string;
  private checkpointStore: CheckpointStore;
  private worktreePool: WorktreePool;
  private scout: GitDiffScout;
  private worker: HeadlessWorker;
  private gate: FourLockGate;
  private dryRun: boolean;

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
    this.dryRun = options.dryRun || false;
  }

  public async runShift(): Promise<void> {
    const runId = `run-${Date.now()}`;
    let state = this.checkpointStore.load();

    if (!state) {
      const items = this.scout.scoutWorkItems({ dryRun: this.dryRun });
      state = {
        runId,
        startTime: new Date().toISOString(),
        completedSteps: [],
        workItems: items,
      };
      this.checkpointStore.save(state);
      this.checkpointStore.log(`NIGHT SHIFT STARTED: runId=${runId}, items=${items.length}`);
    } else {
      this.checkpointStore.log(`NIGHT SHIFT RESUMED: runId=${state.runId}, completedSteps=${state.completedSteps.length}`);
    }

    for (const item of state.workItems) {
      const stepId = `item-${item.id}`;
      if (state.completedSteps.includes(stepId)) {
        this.checkpointStore.log(`SKIPPING completed work item: ${item.id}`);
        continue;
      }

      this.checkpointStore.log(`STARTING work item: ${item.id} (${item.title})`);
      item.status = "in_progress";
      this.checkpointStore.save(state);

      let worktree: any = null;
      try {
        worktree = this.worktreePool.createWorktree(item.id.slice(0, 6));
        
        // Prepare prompt file
        const promptFile = join(worktree.worktreePath, ".nocturne_prompt.txt");
        writeFileSync(promptFile, `Please harden the following file according to SonarQube & Nocturne rules: ${item.filePath}`, "utf-8");

        // Run worker
        let runResult = await this.worker.run({
          worktreePath: worktree.worktreePath,
          promptFile,
          dryRun: this.dryRun,
        });

        // Run 4-lock gate
        let gateResult = this.gate.verify({
          worktreePath: worktree.worktreePath,
          filePath: item.filePath,
          dryRun: this.dryRun,
        });

        // If gate fails and we have a session_id, attempt repair loop (up to 2 retries)
        let repairAttempts = 0;
        while (!gateResult.success && repairAttempts < 2 && runResult.session_id) {
          repairAttempts++;
          this.checkpointStore.log(`GATE FAILED for ${item.id}: ${gateResult.reason}. Attempting repair loop ${repairAttempts}/2`);
          
          const feedbackFile = join(worktree.worktreePath, `.nocturne_feedback_${repairAttempts}.txt`);
          writeFileSync(feedbackFile, `Gate check failed with reason: ${gateResult.reason}. Please fix the errors and ensure all 4 locks pass.`, "utf-8");

          runResult = await this.worker.resume(runResult.session_id, feedbackFile, {
            worktreePath: worktree.worktreePath,
            promptFile: feedbackFile,
            dryRun: this.dryRun,
          });

          gateResult = this.gate.verify({
            worktreePath: worktree.worktreePath,
            filePath: item.filePath,
            dryRun: this.dryRun,
          });

          try { unlinkSync(feedbackFile); } catch {}
        }

        try { unlinkSync(promptFile); } catch {}

        if (!gateResult.success) {
          throw new Error(`Four-lock gate failed after repair attempts: ${gateResult.reason}`);
        }

        // Commit changes in worktree
        if (!this.dryRun) {
          execSync(`git add . && git commit -m "hardened: ${item.id}"`, { cwd: worktree.worktreePath, stdio: "pipe" });
        }

        item.status = "completed";
        state.completedSteps.push(stepId);
        this.checkpointStore.save(state);
        this.checkpointStore.log(`COMPLETED work item: ${item.id}`);

      } catch (err: any) {
        item.status = "failed";
        this.checkpointStore.save(state);
        this.checkpointStore.log(`FAILED work item ${item.id}: ${err.message}`);
        throw err;
      } finally {
        if (worktree) {
          try {
            this.worktreePool.removeWorktree(worktree.worktreePath);
          } catch (cleanupErr: any) {
            this.checkpointStore.log(`WARNING: Failed to cleanup worktree: ${cleanupErr.message}`);
          }
        }
      }
    }

    this.checkpointStore.log(`NIGHT SHIFT FINISHED SUCCESSFULLY: runId=${state.runId}`);
  }
}
