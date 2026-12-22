import { renameSync, writeFileSync, readFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { CheckpointState, CheckpointStateSchema } from "../types/schemas.ts";

export class CheckpointStore {
  private checkpointPath: string;
  private logPath: string;

  constructor(checkpointPath = ".nocturne/checkpoint.json", logPath = "runs/night-shift.log") {
    this.checkpointPath = resolve(process.cwd(), checkpointPath);
    this.logPath = resolve(process.cwd(), logPath);
  }

  public save(state: CheckpointState): void {
    // Validate state against schema
    const validated = CheckpointStateSchema.parse(state);
    
    const dir = dirname(this.checkpointPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const tmpPath = `${this.checkpointPath}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(validated, null, 2), "utf-8");
    renameSync(tmpPath, this.checkpointPath);

    this.log(`CHECKPOINT SAVE: runId=${validated.runId}, completedSteps=${validated.completedSteps.length}`);
  }

  public load(): CheckpointState | null {
    if (!existsSync(this.checkpointPath)) {
      return null;
    }
    try {
      const content = readFileSync(this.checkpointPath, "utf-8");
      const json = JSON.parse(content);
      return CheckpointStateSchema.parse(json);
    } catch (err) {
      this.log(`ERROR loading checkpoint: ${err}`);
      return null;
    }
  }

  public isCompleted(stepId: string): boolean {
    const state = this.load();
    if (!state) return false;
    return state.completedSteps.includes(stepId);
  }

  public markCompleted(stepId: string, runId: string): CheckpointState {
    let state = this.load();
    if (!state) {
      state = {
        runId,
        startTime: new Date().toISOString(),
        completedSteps: [],
        workItems: [],
      };
    }
    if (!state.completedSteps.includes(stepId)) {
      state.completedSteps.push(stepId);
    }
    this.save(state);
    return state;
  }

  public log(message: string): void {
    const timestamp = new Date().toISOString();
    const formatted = `[${timestamp}] ${message}\n`;
    
    const dir = dirname(this.logPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    appendFileSync(this.logPath, formatted, "utf-8");
  }
}
