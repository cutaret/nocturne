import { describe, it } from "node:test";
import assert from "node:assert";
import { MorningReportGenerator } from "../src/report/morning-report.ts";
import { resolve } from "node:path";
import { existsSync, rmSync } from "node:fs";

describe("MorningReportGenerator", () => {
  it("generates html and md morning reports", () => {
    const generator = new MorningReportGenerator({ baseRepoPath: process.cwd() });
    const { htmlPath, mdPath } = generator.generate();
    assert.strictEqual(existsSync(htmlPath), true);
    assert.strictEqual(existsSync(mdPath), true);
  });
});
