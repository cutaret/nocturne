import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { execGit } from "../utils/git-exec.js";
export interface PRPackagerOptions {
  baseRepoPath?: string;
  branchName?: string;
  openPRs?: boolean;
}
function resolveGhBin(): string | null {
  if (process.env.GH_BIN && existsSync(process.env.GH_BIN)) {
    return process.env.GH_BIN;
  }
  const known =
    process.platform === "win32"
      ? ["C:\\Program Files\\GitHub CLI\\gh.exe"]
      : ["/usr/bin/gh", "/usr/local/bin/gh", "/opt/homebrew/bin/gh"];
  for (const candidate of known) {
    if (existsSync(candidate)) return candidate;
  }
  const exeName = process.platform === "win32" ? "gh.exe" : "gh";
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    const full = join(dir, exeName);
    if (existsSync(full)) return full;
  }
  return null;
}
export class DraftPRPackager {
  private baseRepoPath: string;
  constructor(options: PRPackagerOptions = {}) {
    this.baseRepoPath = resolve(options.baseRepoPath || process.cwd());
  }
  public packageAndPush(options: { branchName?: string; openPRs?: boolean } = {}): {
    branch: string;
    packetPath: string;
    prCreated: boolean;
  } {
    const branch = options.branchName || `nocturne/shift-${Date.now()}`;
    const packetsDir = join(this.baseRepoPath, "runs", "pr-packets");
    if (!existsSync(packetsDir)) {
      mkdirSync(packetsDir, { recursive: true });
    }
    if (existsSync(join(this.baseRepoPath, ".git"))) {
      try {
        execGit(["checkout", "-b", branch], this.baseRepoPath);
      } catch {
        try {
          execGit(["checkout", branch], this.baseRepoPath);
        } catch {
          // Ignore branch switch errors on standalone repos
        }
      }
    }
    const packetContent = `# Nocturne Shift PR Packet
- **Branch:** ${branch}
- **Timestamp:** ${new Date().toISOString()}
- **Tracks:** Sonar Security, Copy-Paste Dedup, Boundary Mutation Hardening.
## Summary of Changes
Autonomous night-shift hardening pass executed via Nocturne & Tirion.
`;
    const packetPath = join(packetsDir, `packet-${Date.now()}.md`);
    writeFileSync(packetPath, packetContent, "utf-8");
    let prCreated = false;
    if (options.openPRs) {
      const ghBin = resolveGhBin();
      if (ghBin) {
        try {
          execGit(["add", "."], this.baseRepoPath);
          execGit(
            ["commit", "-m", "nocturne: autonomous night-shift hardened packet", "--allow-empty"],
            this.baseRepoPath
          );
          execGit(["push", "-u", "origin", branch], this.baseRepoPath);
          execFileSync(
            ghBin,
            [
              "pr",
              "create",
              "--draft",
              "--title",
              "Nocturne Autonomous Hardening Shift",
              "--body-file",
              packetPath,
            ],
            { cwd: this.baseRepoPath, stdio: "ignore" }
          );
          prCreated = true;
        } catch {
          // Leave prCreated false if remote push or gh auth is unavailable
        }
      }
    }
    return { branch, packetPath, prCreated };
  }
}