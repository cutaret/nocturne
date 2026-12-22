import test from "node:test";
import assert from "node:assert";
import { Track3Boundary } from "../src/tracks/track3-boundary.ts";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

test("Track3Boundary executes mutants and records findings", () => {
  const tmpDir = join(process.cwd(), ".nocturne", "tmp", `test-boundary-${Date.now()}`);
  mkdirSync(tmpDir, { recursive: true });

  const targetFile = join(tmpDir, "calc.ts");
  const code = `
export function checkLimit(val: number): boolean {
  return val < 10;
}
`;
  writeFileSync(targetFile, code, "utf-8");

  const boundary = new Track3Boundary(tmpDir);
  const findings = boundary.hardenFile("calc.ts", 2);

  assert.ok(Array.isArray(findings), "Should return mutant findings array");

  rmSync(tmpDir, { recursive: true, force: true });
});
