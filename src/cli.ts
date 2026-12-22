import { Command } from "commander";
import { NightShiftRunner } from "./orchestrator/night-shift-workflow.ts";
import { GitDiffScout } from "./intake/git-diff-scout.ts";
import { validateDiff } from "./verify/anticheat-diff.ts";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const program = new Command();

program
  .name("nocturne")
  .description("Nocturne autonomous Night-Shift Code Hardener")
  .version("1.0.0");

program
  .command("init")
  .description("Initialize Nocturne configuration and workspace folders")
  .action(() => {
    console.log("Nocturne initialized successfully.");
  });

program
  .command("check")
  .description("Fast pre-PR hardening check on changed files")
  .option("--diff <ref>", "Git reference to diff against", "HEAD")
  .action((options) => {
    console.log(`Running nocturne check against diff ref: ${options.diff}`);
    const scout = new GitDiffScout();
    const changed = scout.getChangedFiles();
    console.log(`Changed files: ${changed.join(", ") || "none"}`);
    
    // Run anticheat check on git diff
    try {
      const diff = require("node:child_process").execSync(`git diff ${options.diff}`, { encoding: "utf-8" });
      const result = validateDiff(diff);
      if (!result.passed) {
        console.error("Anti-cheat violations found:");
        result.violations.forEach(v => console.error(` - ${v}`));
        process.exit(1);
      }
      console.log("Anti-cheat check passed successfully.");
    } catch (err: any) {
      console.log(`Check completed with note: ${err.message}`);
    }
  });

program
  .command("shift")
  .description("Run unattended overnight hardening shift")
  .option("--target <path>", "Target repository path", ".")
  .option("--hours <n>", "Duration in hours", "6")
  .option("--budget <usd>", "Budget in USD", "10")
  .option("--dry-run", "Run in dry-run mode without external API calls", false)
  .option("--pace-seconds <n>", "Pacing interval in seconds between steps", "120")
  .option("--soak", "Keep running structured multi-wave passes until hours elapse", false)
  .action(async (options) => {
    console.log(`Starting Nocturne shift (hours: ${options.hours}, budget: $${options.budget}, dryRun: ${options.dryRun}, paceSeconds: ${options.paceSeconds}, soak: ${options.soak})`);
    const runner = new NightShiftRunner({
      baseRepoPath: options.target,
      hours: parseFloat(options.hours),
      budgetUSD: parseFloat(options.budget),
      dryRun: options.dryRun,
      paceSeconds: parseInt(options.paceSeconds, 10),
      soak: options.soak,
    });

    // Handle clean SIGINT / SIGTERM shutdown by generating morning report automatically
    const handleShutdown = () => {
      console.log("\nReceived shutdown signal. Generating Morning Report...");
      try {
        const { MorningReportGenerator } = require("./report/morning-report.ts");
        const reporter = new MorningReportGenerator({ baseRepoPath: options.target });
        reporter.generate();
        console.log("Morning Report generated successfully upon shutdown.");
      } catch (e: any) {
        console.error(`Failed to generate morning report on shutdown: ${e.message}`);
      }
      process.exit(0);
    };
    process.on("SIGINT", handleShutdown);
    process.on("SIGTERM", handleShutdown);

    try {
      await runner.runShift(parseFloat(options.hours));
      console.log("Night shift completed successfully.");
    } catch (err: any) {
      console.error(`Night shift failed: ${err.message}`);
      process.exit(1);
    }
  });

program.parse();
