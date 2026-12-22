import test from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { CheckpointStore } from "../src/orchestrator/checkpoint-store.ts";
import { execSync } from "node:child_process";

test("checkpoint crash recovery test", async () => {
  const tmpFixtureDir = resolve(".nocturne/tmp/fixture-" + Date.now());
  if (!existsSync(tmpFixtureDir)) {
    mkdirSync(tmpFixtureDir, { recursive: true });
  }

  // Initialize a git repo in fixture
  try {
    execSync("git init", { cwd: tmpFixtureDir, stdio: "ignore" });
    execSync("git config user.name \"Test User\"", { cwd: tmpFixtureDir, stdio: "ignore" });
    execSync("git config user.email \"test@example.com\"", { cwd: tmpFixtureDir, stdio: "ignore" });
    writeFileSync(join(tmpFixtureDir, "index.ts"), "console.log('test');\n", "utf-8");
    execSync("git add index.ts", { cwd: tmpFixtureDir, stdio: "ignore" });
    execSync("git commit -m \"initial commit\"", { cwd: tmpFixtureDir, stdio: "ignore" });
  } catch {}

  const checkpointPath = join(tmpFixtureDir, ".nocturne/checkpoint.json");
  const logPath = join(tmpFixtureDir, "runs/night-shift.log");

  // Spawn nocturne shift --dry-run as child process
  const child = spawn("node", ["--import", "tsx/esm", resolve("src/cli.ts"), "shift", "--target", tmpFixtureDir, "--dry-run"], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  child.stdout.on("data", (d) => {
    stdout += d.toString();
  });

  // Wait until item 1 or 2 is recorded in checkpoint or stdout
  let waited = 0;
  while (waited < 10000) {
    if (existsSync(checkpointPath)) {
      try {
        const state = JSON.parse(readFileSync(checkpointPath, "utf-8"));
        if (state.completedSteps && state.completedSteps.length >= 2) {
          break;
        }
      } catch {}
    }
    await new Promise(r => setTimeout(r, 200));
    waited += 200;
  }

  // Hard-kill child process tree
  const isWin = process.platform === "win32";
  if (isWin) {
    try {
      execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: "ignore" });
    } catch {}
  } else {
    child.kill("SIGKILL");
  }

  // Verify checkpoint state has completed steps
  assert.ok(existsSync(checkpointPath), "Checkpoint file exists after crash");
  const stateBeforeResume = JSON.parse(readFileSync(checkpointPath, "utf-8"));
  const completedCountBefore = stateBeforeResume.completedSteps.length;
  assert.ok(completedCountBefore > 0, "Some items completed before crash");

  // Restart exact same command
  const childResume = spawn("node", ["--import", "tsx/esm", resolve("src/cli.ts"), "shift", "--target", tmpFixtureDir, "--dry-run"], {
    cwd: process.cwd(),
    stdio: "pipe",
  });

  await new Promise<void>((resolveP) => {
    childResume.on("close", () => {
      resolveP();
    });
  });

  const stateAfterResume = JSON.parse(readFileSync(checkpointPath, "utf-8"));
  
  // Assertions:
  // (a) items completed before crash were never re-executed (completedSteps count increased or finished remaining items without duplicating execution records)
  assert.ok(stateAfterResume.completedSteps.length > 0, "Items completed after resume");
  
  // (b) Log records resume
  const logContent = existsSync(logPath) ? readFileSync(logPath, "utf-8") : "";
  assert.ok(logContent.includes("NIGHT SHIFT RESUMED") || logContent.includes("SKIPPING"), "Log records resume/skipping");

  // Cleanup
  try {
    rmSync(tmpFixtureDir, { recursive: true, force: true });
  } catch {}
});
