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
  private store: any = null;

  constructor(baseRepoPath: string) {
    this.baseRepoPath = baseRepoPath;
    try {
      const nocturneDir = join(this.baseRepoPath, ".nocturne");
      if (!existsSync(nocturneDir)) {
        mkdirSync(nocturneDir, { recursive: true });
      }
      const dbPath = join(nocturneDir, "memory.db");
      // SqliteVectorMemoryStore.open may be async or sync depending on omega-memory
      const opened = SqliteVectorMemoryStore.open(dbPath);
      if (opened && typeof opened.then === "function") {
        opened.then((s: any) => { this.store = s; }).catch(() => {});
      } else {
        this.store = opened;
      }
    } catch {
      this.store = null;
    }
  }

  public record(record: MemoryRecord): void {
    if (!record.scope || !record.workspaceId || !record.content || !record.tags || typeof record.importance !== "number") {
      throw new Error("Every put() must pass { scope, workspaceId, content, tags, importance }");
    }
    if (this.store && typeof this.store.put === "function") {
      try {
        const res = this.store.put({
          scope: record.scope as any,
          workspaceId: record.workspaceId,
          content: record.content,
          tags: record.tags,
          importance: record.importance,
        });
        if (res && typeof res.catch === "function") {
          res.catch(() => this.fallbackRecord(record));
        }
        return;
      } catch {
        // fallback
      }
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
    if (this.store && typeof this.store.search === "function") {
      try {
        const queryText = "night shift hardening";
        const results = this.store.search({ text: queryText, scopes: ["project"] });
        if (results && !results.then && Array.isArray(results) && results.length > 0) {
          return results.map((r: any) => ({
            scope: r.scope || "project",
            workspaceId: r.workspaceId || "unknown",
            content: r.content || "",
            tags: r.tags || [],
            importance: r.importance || 1,
          }));
        }
      } catch (err) {
        // Safe fallback to local ledger records
      }
    }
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
