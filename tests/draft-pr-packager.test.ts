import { describe, it } from "node:test";
import assert from "node:assert";
import { DraftPRPackager } from "../src/pr/draft-pr-packager.ts";
import { existsSync } from "node:fs";

describe("DraftPRPackager", () => {
  it("packages and creates packet file", () => {
    const packager = new DraftPRPackager({ baseRepoPath: process.cwd() });
    const { branch, packetPath, prCreated } = packager.packageAndPush({ openPRs: false });
    assert.ok(branch);
    assert.strictEqual(existsSync(packetPath), true);
    assert.strictEqual(prCreated, false);
  });
});
