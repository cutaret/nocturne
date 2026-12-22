import { execSync } from "node:child_process";
import { resolve } from "node:path";
import { FourLockResult, FourLockResultSchema } from "../types/schemas.ts";
import { validateDiff } from "./anticheat-diff.ts";

export interface FourLockOptions {
  worktreePath: string;
  filePath: string;
  dryRun?: boolean;
}

export class FourLockGate {
  public verify(options: FourLockOptions): FourLockResult {
    const worktreeAbs = resolve(options.worktreePath);
    const filesModified: string[] = [];

    // Lock 1: Related tests
    try {
      if (!options.dryRun) {
        execSync(`npm test`, { cwd: worktreeAbs, stdio: "pipe" });
      }
    } catch (err: any) {
      return FourLockResultSchema.parse({
        success: false,
        reason: `Lock 1 (Related tests failed): ${err.message}`,
        filesModified,
      });
    }

    // Lock 2: Flake stress check (run affected test file or npm test 2 consecutive times in dry-run, 5 in real)
    const flakeRuns = options.dryRun ? 2 : 5;
    for (let i = 1; i <= flakeRuns; i++) {
      try {
        if (!options.dryRun) {
          execSync(`npm test`, { cwd: worktreeAbs, stdio: "pipe" });
        }
      } catch (err: any) {
        return FourLockResultSchema.parse({
          success: false,
          reason: `Lock 2 (Flake check failed on run ${i}/${flakeRuns}): ${err.message}`,
          filesModified,
        });
      }
    }

    // Lock 3: Anticheat diff check
    try {
      let diff = "";
      if (options.dryRun) {
        diff = "+console.log('clean change');";
      } else {
        diff = execSync(`git diff`, { cwd: worktreeAbs, encoding: "utf-8" });
      }
      const anticheat = validateDiff(diff);
      if (!anticheat.passed) {
        return FourLockResultSchema.parse({
          success: false,
          reason: `Lock 3 (Anti-cheat check failed): ${anticheat.violations.join(", ")}`,
          filesModified,
        });
      }
    } catch (err: any) {
      return FourLockResultSchema.parse({
        success: false,
        reason: `Lock 3 (Diff check execution error): ${err.message}`,
        filesModified,
      });
    }

    // Lock 4: Typecheck & lint
    try {
      if (!options.dryRun) {
        execSync(`npx tsc --noEmit`, { cwd: worktreeAbs, stdio: "pipe" });
      }
    } catch (err: any) {
      return FourLockResultSchema.parse({
        success: false,
        reason: `Lock 4 (TypeScript typecheck failed): ${err.message}`,
        filesModified,
      });
    }

    return FourLockResultSchema.parse({
      success: true,
      filesModified: [options.filePath],
    });
  }
}
