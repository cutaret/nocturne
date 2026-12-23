import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { TirionRunResult, TirionRunResultSchema } from "../types/schemas.js";
export interface HeadlessWorkerOptions {
  worktreePath: string;
  promptFile: string;
  timeoutSec?: number;
  dryRun?: boolean;
  dryRunDelayMs?: number;
  maxModelRequests?: number;
  reasoningEffort?: string;
}
function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
function resolveTirionBin(): string {
  if (process.env.TIRION_BIN && process.env.TIRION_BIN.trim()) {
    return process.env.TIRION_BIN.trim();
  }
  if (process.platform === "win32") {
    const knownWinBin = "D:\\dev\\tirion\\bin\\tirion.exe";
    if (existsSync(knownWinBin)) return knownWinBin;
    return "tirion.exe";
  }
  return "tirion";
}
function buildWorkerEnv(worktreeAbs: string): NodeJS.ProcessEnv {
  const tmpDir = resolve(worktreeAbs, ".nocturne", "tmp");
  if (!existsSync(tmpDir)) {
    mkdirSync(tmpDir, { recursive: true });
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TMP: tmpDir,
    TEMP: tmpDir,
  };
  if (!env.TIRION_HOME && process.platform === "win32" && existsSync("D:\\dev\\tirion\\home")) {
    env.TIRION_HOME = "D:\\dev\\tirion\\home";
  }
  return env;
}
function isRateLimitOutput(code: number | null, combined: string): boolean {
  if (code === 75) return true;
  return /RESOURCE_EXHAUSTED|rate[\s_-]*limit|exceeded your current quota|out of quota|\b429\b|too many requests/i.test(
    combined
  );
}
function parseTirionResult(
  resultFile: string,
  stdoutData: string,
  fallbackSessionId: string
): TirionRunResult {
  let rawJson = "";
  if (existsSync(resultFile)) {
    try {
      rawJson = readFileSync(resultFile, "utf-8").trim();
      unlinkSync(resultFile);
    } catch {
      // Ignore cleanup errors
    }
  }
  const candidate = rawJson || stdoutData.trim();
  if (candidate) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const sessionObj = parsed.session as Record<string, unknown> | undefined;
      const sessionId =
        (typeof parsed.session_id === "string" && parsed.session_id) ||
        (typeof parsed.sessionId === "string" && parsed.sessionId) ||
        (sessionObj && typeof sessionObj.id === "string" && sessionObj.id) ||
        fallbackSessionId;
      const finalText =
        (typeof parsed.final_text === "string" && parsed.final_text) ||
        (typeof parsed.finalText === "string" && parsed.finalText) ||
        (typeof parsed.answer === "string" && parsed.answer) ||
        (typeof parsed.output === "string" && parsed.output) ||
        stdoutData.trim() ||
        "Completed";
      const outcome =
        (typeof parsed.outcome === "string" && parsed.outcome) ||
        (typeof parsed.status === "string" && parsed.status) ||
        "success";
      return TirionRunResultSchema.parse({
        final_text: finalText,
        outcome,
        session_id: sessionId,
        usage: parsed.usage ?? parsed.cost ?? parsed,
      });
    } catch {
      // Fall back to plain text wrapper
    }
  }
  return TirionRunResultSchema.parse({
    final_text: stdoutData.trim() || "Completed with no output text",
    outcome: "success",
    session_id: fallbackSessionId,
  });
}
function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    const taskkillPath = "C:\\Windows\\System32\\taskkill.exe";
    if (process.platform === "win32" && existsSync(taskkillPath)) {
      execFileSync(taskkillPath, ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    // Process already exited
  }
}
export class HeadlessWorker {
  private async execute(
    args: string[],
    worktreeAbs: string,
    timeoutSec: number,
    resultFile: string,
    fallbackSessionId: string
  ): Promise<TirionRunResult> {
    const bin = resolveTirionBin();
    const env = buildWorkerEnv(worktreeAbs);
    return new Promise<TirionRunResult>((resolveP, rejectP) => {
      let stdoutData = "";
      let stderrData = "";
      let settled = false;
      const child = spawn(bin, args, {
        cwd: worktreeAbs,
        env,
        shell: false,
        windowsHide: true,
      });
      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutData += chunk.toString();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrData += chunk.toString();
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        killProcessTree(child.pid);
        rejectP(new Error(`Tirion worker timed out after ${timeoutSec}s`));
      }, (timeoutSec + 15) * 1000);
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        rejectP(new Error(`Failed to spawn ${bin}: ${getErrorMessage(err)}`));
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const combined = `${stderrData}\n${stdoutData}`.trim();
        if (isRateLimitOutput(code, combined)) {
          rejectP(new Error(`RATE_LIMITED (exit ${code}): ${combined.slice(-400)}`));
          return;
        }
        if (code !== 0 && code !== null) {
          rejectP(new Error(`Tirion exited with code ${code}: ${combined.slice(-500)}`));
          return;
        }
        resolveP(parseTirionResult(resultFile, stdoutData, fallbackSessionId));
      });
    });
  }
  public async run(options: HeadlessWorkerOptions): Promise<TirionRunResult> {
    const timeoutSec = options.timeoutSec || 240;
    const worktreeAbs = resolve(options.worktreePath);
    const promptAbs = resolve(options.promptFile);
    if (options.dryRun) {
      const delay = options.dryRunDelayMs || 250;
      await new Promise((r) => setTimeout(r, delay));
      return {
        final_text: "Successfully hardened file in dry-run mode.",
        outcome: "success",
        session_id: `session-dry-${Date.now()}`,
        usage: { tokens: 100, estimated_usd_micros: 0 },
      };
    }
    const resultDir = resolve(worktreeAbs, ".nocturne", "tmp");
    if (!existsSync(resultDir)) mkdirSync(resultDir, { recursive: true });
    const resultFile = join(resultDir, `tirion-result-${Date.now()}.json`);
    const args = [
      "--cd",
      worktreeAbs,
      "--in-process",
      "--access",
      "workspace",
      "--reasoning-effort",
      options.reasoningEffort || "low",
      "--max-model-requests",
      String(options.maxModelRequests || 12),
      "--no-subagents",
      "--prompt",
      `@${promptAbs}`,
      "--format",
      "result-json",
      "--result-file",
      resultFile,
      "--prompt-permission-mode",
      "allow-and-record",
      "--timeout",
      String(timeoutSec),
    ];
    return this.execute(args, worktreeAbs, timeoutSec, resultFile, `session-${Date.now()}`);
  }
  public async resume(
    sessionId: string,
    feedbackFile: string,
    options: HeadlessWorkerOptions
  ): Promise<TirionRunResult> {
    const timeoutSec = options.timeoutSec || 240;
    const worktreeAbs = resolve(options.worktreePath);
    const feedbackAbs = resolve(feedbackFile);
    if (options.dryRun) {
      const delay = options.dryRunDelayMs || 250;
      await new Promise((r) => setTimeout(r, delay));
      return {
        final_text: "Successfully repaired and hardened file in dry-run resume mode.",
        outcome: "success",
        session_id: sessionId,
        usage: { tokens: 50, estimated_usd_micros: 0 },
      };
    }
    const resultDir = resolve(worktreeAbs, ".nocturne", "tmp");
    if (!existsSync(resultDir)) mkdirSync(resultDir, { recursive: true });
    const resultFile = join(resultDir, `tirion-resume-${Date.now()}.json`);
    const args = [
      "--cd",
      worktreeAbs,
      "--in-process",
      "--access",
      "workspace",
      "--reasoning-effort",
      options.reasoningEffort || "low",
      "--max-model-requests",
      String(options.maxModelRequests || 10),
      "--no-subagents",
      "--resume",
      sessionId,
      "--no-resume-picker",
      "--prompt",
      `@${feedbackAbs}`,
      "--format",
      "result-json",
      "--result-file",
      resultFile,
      "--prompt-permission-mode",
      "allow-and-record",
      "--timeout",
      String(timeoutSec),
    ];
    return this.execute(args, worktreeAbs, timeoutSec, resultFile, sessionId);
  }
}