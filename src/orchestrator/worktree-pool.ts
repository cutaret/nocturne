import { existsSync, lstatSync, mkdirSync, rmdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { execGit } from "../utils/git-exec.js";
export interface WorktreeInfo {
  shortId: string;
  worktreePath: string;
  branch: string;
}
function unlinkNodeModulesJunction(worktreeAbs: string): void {
  const wtModules = join(worktreeAbs, "node_modules");
  if (!existsSync(wtModules)) return;
  try {
    const stat = lstatSync(wtModules);
    if (!stat.isSymbolicLink()) return;
    if (process.platform === "win32") {
      rmdirSync(wtModules);
    } else {
      unlinkSync(wtModules);
    }
  } catch {
    // Ignore if already removed
  }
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
    const cleanBase = (shortId || Math.random().toString(36).slice(2, 8)).replace(/[^a-zA-Z0-9_-]/g, "");
    const suffix = Date.now().toString(36).slice(-5);
    const id = `${cleanBase}-${suffix}`;
    const worktreePath = join(this.worktreesDir, id);
    const branch = `nocturne-shift-${id}`;
    if (existsSync(worktreePath)) {
      this.removeWorktree(worktreePath, branch);
    }
    if (!existsSync(this.worktreesDir)) {
      mkdirSync(this.worktreesDir, { recursive: true });
    }
    const env = { ...process.env, TMP: this.tmpDir, TEMP: this.tmpDir };
    execGit(["worktree", "add", "-B", branch, worktreePath, "HEAD"], this.baseRepoPath, env);
    const baseModules = join(this.baseRepoPath, "node_modules");
    const wtModules = join(worktreePath, "node_modules");
    if (existsSync(baseModules) && !existsSync(wtModules)) {
      try {
        symlinkSync(baseModules, wtModules, "junction");
      } catch {
        // Continue even if junction creation is restricted
      }
    }
    return { shortId: id, worktreePath, branch };
  }
  public removeWorktree(worktreePath: string, branchToDelete?: string): void {
    const absPath = resolve(worktreePath);
    unlinkNodeModulesJunction(absPath);
    const maxAttempts = 3;
    let delay = 150;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        execGit(["worktree", "remove", "--force", absPath], this.baseRepoPath);
        break;
      } catch (err: unknown) {
        if (attempt === maxAttempts) {
          try {
            unlinkNodeModulesJunction(absPath);
            if (existsSync(absPath)) {
              rmSync(absPath, { recursive: true, force: true });
            }
            execGit(["worktree", "prune"], this.baseRepoPath);
            break;
          } catch {
            const msg = err instanceof Error ? err.message : String(err);
            throw new Error(`Failed to remove worktree at ${absPath} after ${maxAttempts} attempts: ${msg}`);
          }
        }
        const start = Date.now();
        while (Date.now() - start < delay) {
          // Brief sync backoff for Windows EBUSY/EPERM handle release
        }
        delay *= 2;
      }
    }
    if (branchToDelete) {
      try {
        execGit(["branch", "-D", branchToDelete], this.baseRepoPath);
      } catch {
        // Branch may not exist or already deleted
      }
    }
  }
  public cleanupOrphans(): void {
    try {
      execGit(["worktree", "prune"], this.baseRepoPath);
    } catch {
      // Ignore prune errors
    }
  }
}