import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DraftPRPackager } from "../src/pr/draft-pr-packager.ts";
describe("DraftPRPackager", () => {
  it("packages and creates packet file in an isolated workspace", () => {
    const tmpRoot = join(process.cwd(), ".nocturne", "tmp");
    mkdirSync(tmpRoot, { recursive: true });
    const tempRepo = mkdtempSync(join(tmpRoot, "pr-packager-"));
    try {
      const packager = new DraftPRPackager({ baseRepoPath: tempRepo });
      const { branch, packetPath, prCreated } = packager.packageAndPush({ openPRs: false });
      assert.ok(branch);
      assert.strictEqual(existsSync(packetPath), true);
      assert.strictEqual(prCreated, false);
    } finally {
      rmSync(tempRepo, { recursive: true, force: true });
    }
  });
});