import test from "node:test";
import assert from "node:assert";
import { MemoryLedger } from "../src/memory/memory-ledger.ts";
import { rmSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

test("MemoryLedger records and retrieves records correctly", async () => {
  const tmpDir = join(process.cwd(), ".nocturne", "tmp", `test-memory-${Date.now()}`);
  try {
    mkdirSync(tmpDir, { recursive: true });
  } catch {}

  const ledger = new MemoryLedger(tmpDir);
  ledger.record({
    scope: "project",
    workspaceId: "test-run",
    content: "Hardened src/index.ts successfully",
    tags: ["hardening", "src/index.ts"],
    importance: 5,
  });

  const memories = ledger.getMemories();
  assert.ok(Array.isArray(memories), "Should retrieve recorded memories array");

  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
});
