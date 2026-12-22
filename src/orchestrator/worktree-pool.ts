import { execSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";

export interface WorktreeInfo {
  shortId: string;
  worktreePath: string;
  branch: string;
}

export class WorktreePool {
  private baseRepoPath: string;
  private worktreesDir: string;
  private tmpDir: string;

  constructor(baseRepoPath = process.cwd(), worktreesDir = ".nocturne/worktrees", tmpDir = ".nocturne/tmp") {
    this.baseRepoPath = resolve(baseRepoPath);
    this.worktreesDir = resolve(this.baseRepoPath, worktreesDir);
    this.tmpDir = resolve(this.baseRepoPath, tmpDir);

    if (!existsSync(this.worktreesDir)) {
      mkdirSync(this.worktreesDir, { recursive: true });
    }
    if (!existsSync(this.tmpDir)) {
      mkdirSync(this.tmpDir, { recursive: true });
    }
  }

  public createWorktree(shortId?: string): WorktreeInfo {
    const id = shortId || Math.random().toString(36).slice(2, 8);
    const worktreePath = join(this.worktreesDir, id);
    const branch = `nocturne-shift-${id}`;

    if (existsSync(worktreePath)) {
      this.removeWorktree(worktreePath);
    }

    // Ensure parent dir exists
    if (!existsSync(this.worktreesDir)) {
      mkdirSync(this.worktreesDir, { recursive: true });
    }

    // Set TMP/TEMP env variables for child processes to avoid C: drive issues
    const env = {
      ...process.env,
      TMP: this.tmpDir,
      TEMP: this.tmpDir,
    };

    // Create worktree
    execSync(`git worktree add -b ${branch} "${worktreePath}" HEAD`, {
      cwd: this.baseRepoPath,
      env,
      stdio: "pipe",
    });

    return { shortId: id, worktreePath, branch };
  }

  public removeWorktree(worktreePath: string): void {
    const absPath = resolve(worktreePath);
    const maxAttempts = 3;
    let delay = 100;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        execSync(`git worktree remove --force "${absPath}"`, {
          cwd: this.baseRepoPath,
          stdio: "pipe",
        });
        return;
      } catch (err: any) {
        if (attempt === maxAttempts) {
          // If git worktree remove fails after retries due to EBUSY/EPERM, force remove folder and prune
          try {
            if (existsSync(absPath)) {
              rmSync(absPath, { recursive: true, force: true });
            }
            execSync(`git worktree prune`, { cwd: this.baseRepoPath, stdio: "pipe" });
            return;
          } catch (pruneErr) {
            throw new Error(`Failed to remove worktree at ${absPath} after ${maxAttempts} attempts: ${err.message}`);
          }
        }
        // Wait with backoff
        const start = Date.now();
        while (Date.now() - start < delay) {
          // busy wait
        }
        delay *= 2;
      }
    }
  }

  public cleanupOrphans(): void {
    try {
      execSync(`git worktree prune`, { cwd: this.baseRepoPath, stdio: "pipe" });
    } catch {
      // Ignore prune errors
    }
  }
}
