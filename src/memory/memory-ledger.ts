import { SqliteVectorMemoryStore } from "@future-agi/omega-memory";
import { resolve, join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

export interface MemoryRecord {
  scope: string;
  workspaceId: string;
  content: string;
  tags: string[];
  importance: number;
}

export class MemoryLedger {
  private baseRepoPath: string;

  constructor(baseRepoPath: string) {
    this.baseRepoPath = baseRepoPath;
  }

  public record(record: MemoryRecord): void {
    if (!record.scope || !record.workspaceId || !record.content || !record.tags || typeof record.importance !== "number") {
      throw new Error("Every put() must pass { scope, workspaceId, content, tags, importance }");
    }
    this.fallbackRecord(record);
  }

  public recordHardening(info: { filePath: string; itemId: string; runId: string }): void {
    this.record({
      scope: "project",
      workspaceId: info.runId,
      content: `Hardened module ${info.filePath} (item ${info.itemId})`,
      tags: ["hardening", info.filePath],
      importance: 5,
    });
  }

  public getMemories(): MemoryRecord[] {
    return this.fallbackRead();
  }

  private fallbackRecord(record: MemoryRecord): void {
    try {
      const nocturneDir = join(this.baseRepoPath, ".nocturne");
      if (!existsSync(nocturneDir)) {
        mkdirSync(nocturneDir, { recursive: true });
      }
      const ledgerPath = join(nocturneDir, "memory_fallback.json");
      let list: MemoryRecord[] = [];
      if (existsSync(ledgerPath)) {
        list = JSON.parse(readFileSync(ledgerPath, "utf-8"));
      }
      list.push(record);
      writeFileSync(ledgerPath, JSON.stringify(list, null, 2), "utf-8");
    } catch {}
  }

  private fallbackRead(): MemoryRecord[] {
    try {
      const ledgerPath = join(this.baseRepoPath, ".nocturne", "memory_fallback.json");
      if (existsSync(ledgerPath)) {
        return JSON.parse(readFileSync(ledgerPath, "utf-8"));
      }
    } catch {}
    return [];
  }
}
