import { execSync, spawn } from "node:child_process";
import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { TirionRunResult, TirionRunResultSchema } from "../types/schemas.ts";

export interface HeadlessWorkerOptions {
  worktreePath: string;
  promptFile: string;
  timeoutSec?: number;
  dryRun?: boolean;
  dryRunDelayMs?: number;
}

export class HeadlessWorker {
  public async run(options: HeadlessWorkerOptions): Promise<TirionRunResult> {
    const timeoutSec = options.timeoutSec || 300;
    const worktreeAbs = resolve(options.worktreePath);
    const promptAbs = resolve(options.promptFile);

    if (options.dryRun) {
      const delay = options.dryRunDelayMs || 250;
      await new Promise(resolve => setTimeout(resolve, delay));
      return {
        final_text: "Successfully hardened file in dry-run mode.",
        outcome: "success",
        session_id: `session-dry-${Date.now()}`,
        usage: { tokens: 100 },
      };
    }

    // Check if running on Windows or POSIX
    const isWin = process.platform === "win32";
    const tmpDir = resolve(worktreeAbs, ".nocturne/tmp");

    const env = {
      ...process.env,
      TMP: tmpDir,
      TEMP: tmpDir,
      TIRION_HOME: resolve(worktreeAbs, ".tirion"),
    };

    const cmdArgs = [
      "tirion",
      "--cd",
      worktreeAbs,
      "--prompt",
      `@${promptAbs}`,
      "--format",
      "result-json",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--timeout",
      timeoutSec.toString(),
    ];

    return new Promise((resolveP, rejectP) => {
      let stdoutData = "";
      let stderrData = "";

      const child = spawn(isWin ? "npx.cmd" : "npx", cmdArgs, {
        cwd: worktreeAbs,
        env,
        shell: isWin,
      });

      child.stdout.on("data", (data) => {
        stdoutData += data.toString();
      });

      child.stderr.on("data", (data) => {
        stderrData += data.toString();
      });

      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        rejectP(new Error(`Tirion worker timed out after ${timeoutSec}s`));
      }, timeoutSec * 1000);

      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 75) {
          // Exit code 75: transient provider disconnect, retryable
          rejectP(new Error("TRANSIENT_PROVIDER_DISCONNECT (exit 75)"));
          return;
        }
        if (code !== 0 && code !== null) {
          rejectP(new Error(`Tirion exited with code ${code}: ${stderrData || stdoutData}`));
          return;
        }

        try {
          // Try to parse JSON output from stdout
          const parsed = JSON.parse(stdoutData.trim());
          const validated = TirionRunResultSchema.parse(parsed);
          resolveP(validated);
        } catch {
          // If stdout wasn't pure JSON, wrap text
          resolveP({
            final_text: stdoutData || "Completed with no output text",
            outcome: "success",
            session_id: `session-${Date.now()}`,
          });
        }
      });
    });
  }

  public async resume(sessionId: string, feedbackFile: string, options: HeadlessWorkerOptions): Promise<TirionRunResult> {
    const timeoutSec = options.timeoutSec || 300;
    const worktreeAbs = resolve(options.worktreePath);
    const feedbackAbs = resolve(feedbackFile);

    if (options.dryRun) {
      const delay = options.dryRunDelayMs || 250;
      await new Promise(resolve => setTimeout(resolve, delay));
      return {
        final_text: "Successfully repaired and hardened file in dry-run resume mode.",
        outcome: "success",
        session_id: sessionId,
        usage: { tokens: 50 },
      };
    }

    const isWin = process.platform === "win32";
    const tmpDir = resolve(worktreeAbs, ".nocturne/tmp");

    const env = {
      ...process.env,
      TMP: tmpDir,
      TEMP: tmpDir,
      TIRION_HOME: resolve(worktreeAbs, ".tirion"),
    };

    const cmdArgs = [
      "tirion",
      "--cd",
      worktreeAbs,
      "--resume",
      sessionId,
      "--prompt",
      `@${feedbackAbs}`,
      "--format",
      "result-json",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--timeout",
      timeoutSec.toString(),
    ];

    let attempts = 0;
    const maxRetries = 2;

    while (attempts <= maxRetries) {
      try {
        return await new Promise<TirionRunResult>((resolveP, rejectP) => {
          let stdoutData = "";
          let stderrData = "";

          const child = spawn(isWin ? "npx.cmd" : "npx", cmdArgs, {
            cwd: worktreeAbs,
            env,
            shell: isWin,
          });

          child.stdout.on("data", (data) => {
            stdoutData += data.toString();
          });

          child.stderr.on("data", (data) => {
            stderrData += data.toString();
          });

          child.on("close", (code) => {
            if (code === 75) {
              rejectP(new Error("TRANSIENT_PROVIDER_DISCONNECT (exit 75)"));
              return;
            }
            if (code !== 0 && code !== null) {
              rejectP(new Error(`Tirion resume exited with code ${code}: ${stderrData || stdoutData}`));
              return;
            }
            try {
              const parsed = JSON.parse(stdoutData.trim());
              resolveP(TirionRunResultSchema.parse(parsed));
            } catch {
              resolveP({
                final_text: stdoutData || "Resumed and completed",
                outcome: "success",
                session_id: sessionId,
              });
            }
          });
        });
      } catch (err: any) {
        if (err.message.includes("TRANSIENT_PROVIDER_DISCONNECT") && attempts < maxRetries) {
          attempts++;
          await new Promise(r => setTimeout(r, 1000 * attempts));
          continue;
        }
        throw err;
      }
    }
    throw new Error("Max retries exceeded for Tirion resume");
  }
}
