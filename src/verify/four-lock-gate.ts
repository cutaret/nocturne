import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { FourLockResult, FourLockResultSchema } from "../types/schemas.js";
import { execGit } from "../utils/git-exec.js";
import { validateDiff } from "./anticheat-diff.js";
export interface FourLockOptions {
  worktreePath: string;
  filePath: string;
  dryRun?: boolean;
}
function formatExecError(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { stderr?: Buffer | string; stdout?: Buffer | string; message?: string };
    const stderr = e.stderr ? e.stderr.toString().trim() : "";
    const stdout = e.stdout ? e.stdout.toString().trim() : "";
    return (stderr || stdout || e.message || "Unknown command error").slice(-600);
  }
  return String(err);
}
function getFastTestArgs(worktreeAbs: string): string[] {
  const testsDir = join(worktreeAbs, "tests");
  if (existsSync(testsDir)) {
    const fastTests = readdirSync(testsDir)
      .filter((f) => f.endsWith(".test.ts") && !f.includes("checkpoint-crash"))
      .map((f) => join("tests", f));
    if (fastTests.length > 0) {
      return ["--test", "--import", "tsx/esm", ...fastTests];
    }
  }
  return ["--test"];
}
export class FourLockGate {
  public verify(options: FourLockOptions): FourLockResult {
    const worktreeAbs = resolve(options.worktreePath);
    const filesModified: string[] = [];
    const tmpDir = resolve(worktreeAbs, ".nocturne", "tmp");
    const env = { ...process.env, TMP: tmpDir, TEMP: tmpDir };
    const testArgs = getFastTestArgs(worktreeAbs);
    // Lock 1: Related / fast unit tests
    try {
      if (!options.dryRun) {
        execFileSync(process.execPath, testArgs, { cwd: worktreeAbs, env, stdio: "pipe", timeout: 90000 });
      }
    } catch (err: unknown) {
      return FourLockResultSchema.parse({
        success: false,
        reason: `Lock 1 (Related tests failed): ${formatExecError(err)}`,
        filesModified,
      });
    }
    // Lock 2: Flake stress check (3 consecutive fast runs in live mode, 2 in dry-run)
    const flakeRuns = options.dryRun ? 2 : 3;
    for (let i = 1; i <= flakeRuns; i++) {
      try {
        if (!options.dryRun) {
          execFileSync(process.execPath, testArgs, { cwd: worktreeAbs, env, stdio: "pipe", timeout: 90000 });
        }
      } catch (err: unknown) {
        return FourLockResultSchema.parse({
          success: false,
          reason: `Lock 2 (Flake check failed on run ${i}/${flakeRuns}): ${formatExecError(err)}`,
          filesModified,
        });
      }
    }
    // Lock 3: Anti-cheat diff check
    try {
      const diff = options.dryRun
        ? "+console.log('clean change');"
        : execGit(["diff", "HEAD"], worktreeAbs, env, 30000);
      const anticheat = validateDiff(diff);
      if (!anticheat.passed) {
        return FourLockResultSchema.parse({
          success: false,
          reason: `Lock 3 (Anti-cheat check failed): ${anticheat.violations.join(", ")}`,
          filesModified,
        });
      }
    } catch (err: unknown) {
      return FourLockResultSchema.parse({
        success: false,
        reason: `Lock 3 (Diff check execution error): ${formatExecError(err)}`,
        filesModified,
      });
    }
    // Lock 4: TypeScript typecheck
    try {
      if (!options.dryRun) {
        const localTsc = join(worktreeAbs, "node_modules", "typescript", "bin", "tsc");
        if (existsSync(localTsc)) {
          execFileSync(process.execPath, [localTsc, "--noEmit"], {
            cwd: worktreeAbs,
            env,
            stdio: "pipe",
            timeout: 90000,
          });
        }
      }
    } catch (err: unknown) {
      return FourLockResultSchema.parse({
        success: false,
        reason: `Lock 4 (TypeScript typecheck failed): ${formatExecError(err)}`,
        filesModified,
      });
    }
    return FourLockResultSchema.parse({
      success: true,
      filesModified: [options.filePath],
    });
  }
}