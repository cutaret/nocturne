import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { execSync } from "node:child_process";

export interface PRPackagerOptions {
  baseRepoPath?: string;
  branchName?: string;
  openPRs?: boolean;
}

export class DraftPRPackager {
  private baseRepoPath: string;

  constructor(options: PRPackagerOptions = {}) {
    this.baseRepoPath = resolve(options.baseRepoPath || process.cwd());
  }

  public packageAndPush(options: { branchName?: string; openPRs?: boolean } = {}): { branch: string; packetPath: string; prCreated: boolean } {
    const branch = options.branchName || `nocturne/shift-${Date.now()}`;
    const packetsDir = join(this.baseRepoPath, "runs", "pr-packets");
    if (!existsSync(packetsDir)) {
      mkdirSync(packetsDir, { recursive: true });
    }

    try {
      execSync(`git checkout -b ${branch}`, { cwd: this.baseRepoPath, stdio: "ignore" });
    } catch {
      try {
        execSync(`git checkout ${branch}`, { cwd: this.baseRepoPath, stdio: "ignore" });
      } catch {}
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
      try {
        execSync(`git add .`, { cwd: this.baseRepoPath, stdio: "ignore" });
        execSync(`git commit -m "nocturne: autonomous night-shift hardened packet" --allow-empty`, { cwd: this.baseRepoPath, stdio: "ignore" });
        execSync(`git push -u origin ${branch}`, { cwd: this.baseRepoPath, stdio: "ignore" });
        execSync(`gh pr create --draft --title "Nocturne Autonomous Hardening Shift" --body-file "${packetPath}"`, { cwd: this.baseRepoPath, stdio: "ignore" });
        prCreated = true;
      } catch {}
    }

    return { branch, packetPath, prCreated };
  }
}
