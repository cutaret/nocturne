import test from "node:test";
import assert from "node:assert";
import { Track2Dedup } from "../src/tracks/track2-dedup.ts";
import { writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

test("Track2Dedup detects identical duplicated blocks across files", () => {
  const tmpDir = join(process.cwd(), ".nocturne", "tmp", `test-dedup-${Date.now()}`);
  mkdirSync(tmpDir, { recursive: true });

  const fileA = join(tmpDir, "fileA.ts");
  const fileB = join(tmpDir, "fileB.ts");

  const duplicateCode = `
export function computeExpensiveResult(a: number, b: number): number {
  let result = 0;
  for (let i = 0; i < 100; i++) {
    result += a * b + i;
  }
  return result;
}
`;

  writeFileSync(fileA, duplicateCode, "utf-8");
  writeFileSync(fileB, duplicateCode, "utf-8");

  const dedup = new Track2Dedup(tmpDir);
  const findings = dedup.detectDuplications(["fileA.ts", "fileB.ts"]);

  assert.ok(findings.length > 0, "Should find duplications");
  assert.strictEqual(findings[0].filePathA, "fileA.ts");
  assert.strictEqual(findings[0].filePathB, "fileB.ts");

  rmSync(tmpDir, { recursive: true, force: true });
});
