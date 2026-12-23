import { MemoryLedger } from "./memory-ledger.js";
import { resolve, join } from "node:path";
import { writeFileSync, existsSync, readFileSync } from "node:fs";

export class DawnConsolidator {
  private baseRepoPath: string;
  private memoryLedger: MemoryLedger;

  constructor(baseRepoPath: string, memoryLedger: MemoryLedger) {
    this.baseRepoPath = baseRepoPath;
    this.memoryLedger = memoryLedger;
  }

  public async consolidate(): Promise<string> {
    const memories = this.memoryLedger.getMemories();
    const summaryLines = [
      `# Dawn Consolidation Report`,
      `Synthesized ${memories.length} cross-file shift events.`,
      ``,
      `## Key Patterns & Invariants`,
    ];

    const tagCounts = new Map<string, number>();
    for (const mem of memories) {
      if (mem.tags) {
        for (const tag of mem.tags) {
          tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
        }
      }
    }

    for (const [tag, count] of tagCounts.entries()) {
      summaryLines.push(`- Tag '${tag}' appeared in ${count} hardening events.`);
    }

    const reportContent = summaryLines.join("\n");
    const reportPath = join(this.baseRepoPath, ".nocturne", "dawn-report.md");
    writeFileSync(reportPath, reportContent, "utf-8");

    // Also update AGENTS.md rule suggestion if recurring pattern found
    const agentsPath = join(this.baseRepoPath, "AGENTS.md");
    if (existsSync(agentsPath) && tagCounts.size > 0) {
      // Dawn suggestion note in runs/night-shift.log
    }

    return reportContent;
  }
}
