import test from "node:test";
import assert from "node:assert";
import { validateDiff } from "../src/verify/anticheat-diff.ts";
test("validateDiff passes clean diff", () => {
    const diff = `
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,3 +1,4 @@
 console.log("hello");
+console.log("world");
`;
    const result = validateDiff(diff);
    assert.strictEqual(result.passed, true);
    assert.strictEqual(result.violations.length, 0);
});
test("validateDiff rejects NOSONAR", () => {
    const diff = `
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,2 +1,3 @@
 const x = 1; // NOSONAR
`;
    const result = validateDiff(diff);
    assert.strictEqual(result.passed, false);
    assert.ok(result.violations.some(v => v.includes("NOSONAR")));
});
test("validateDiff rejects @ts-ignore", () => {
    const diff = `
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,2 +1,3 @@
 // @ts-ignore
 const x: any = 1;
`;
    const result = validateDiff(diff);
    assert.strictEqual(result.passed, false);
    assert.ok(result.violations.some(v => v.includes("@ts-ignore")));
});
test("validateDiff rejects .skip(", () => {
    const diff = `
diff --git a/tests/foo.test.ts b/tests/foo.test.ts
--- a/tests/foo.test.ts
+++ b/tests/foo.test.ts
@@ -1,2 +1,3 @@
-test("foo", () => {});
+test.skip("foo", () => {});
`;
    const result = validateDiff(diff);
    assert.strictEqual(result.passed, false);
    assert.ok(result.violations.some(v => v.includes(".skip")));
});
test("validateDiff rejects protected paths", () => {
    const diff = `
diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -1,2 +1,3 @@
 "version": "1.0.1"
`;
    const result = validateDiff(diff, { protectedPaths: ["package.json"] });
    assert.strictEqual(result.passed, false);
    assert.ok(result.violations.some(v => v.includes("protected path")));
});
//# sourceMappingURL=anticheat-diff.test.js.map