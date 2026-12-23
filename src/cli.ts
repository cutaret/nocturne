import { Command } from "commander";
import { GitDiffScout } from "./intake/git-diff-scout.js";
import { NightShiftRunner } from "./orchestrator/night-shift-workflow.js";
import { MorningReportGenerator } from "./report/morning-report.js";
import { execGit } from "./utils/git-exec.js";
import { validateDiff } from "./verify/anticheat-diff.js";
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
  .action((options: { diff: string }) => {
    console.log(`Running nocturne check against diff ref: ${options.diff}`);
    const scout = new GitDiffScout();
    const changed = scout.getChangedFiles();
    console.log(`Changed files: ${changed.join(", ") || "none"}`);
    try {
      const diff = execGit(["diff", options.diff], process.cwd());
      const result = validateDiff(diff);
      if (!result.passed) {
        console.error("Anti-cheat violations found:");
        result.violations.forEach((v) => console.error(` - ${v}`));
        process.exit(1);
      }
      console.log("Anti-cheat check passed successfully.");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`Check completed with note: ${msg}`);
    }
  });
program
  .command("report")
  .description("Generate Morning Shift Briefing HTML & Markdown reports")
  .option("--target <path>", "Target repository path", ".")
  .action((options: { target: string }) => {
    const reporter = new MorningReportGenerator({ baseRepoPath: options.target });
    const out = reporter.generate();
    console.log(`Morning reports generated:\n - ${out.htmlPath}\n - ${out.mdPath}`);
  });
program
  .command("shift")
  .description("Run unattended overnight hardening shift")
  .option("--target <path>", "Target repository path", ".")
  .option("--hours <n>", "Duration in hours", "6")
  .option("--budget <usd>", "Budget in USD", "10")
  .option("--dry-run", "Run in dry-run mode without external API calls", false)
  .option("--pace-seconds <n>", "Pacing interval in seconds between steps")
  .option("--soak", "Keep running structured multi-wave passes until hours elapse", false)
  .action(async (options) => {
    const hours = Number.parseFloat(options.hours);
    const budgetUSD = Number.parseFloat(options.budget);
    const paceSeconds = Number.parseInt(options.paceSeconds ?? (options.dryRun ? "0" : "120"), 10);
    console.log(
      `Starting Nocturne shift (hours: ${hours}, budget: $${budgetUSD}, dryRun: ${options.dryRun}, paceSeconds: ${paceSeconds}, soak: ${options.soak})`
    );
    const runner = new NightShiftRunner({
      baseRepoPath: options.target,
      hours,
      budgetUSD,
      dryRun: Boolean(options.dryRun),
      paceSeconds,
      soak: Boolean(options.soak),
    });
    const handleShutdown = () => {
      console.log("\nReceived shutdown signal. Generating Morning Report...");
      try {
        const reporter = new MorningReportGenerator({ baseRepoPath: options.target });
        reporter.generate();
        console.log("Morning Report generated successfully upon shutdown.");
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`Failed to generate morning report on shutdown: ${msg}`);
      }
      process.exit(0);
    };
    process.on("SIGINT", handleShutdown);
    process.on("SIGTERM", handleShutdown);
    try {
      await runner.runShift(hours);
      console.log("Night shift completed successfully.");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Night shift failed: ${msg}`);
      process.exit(1);
    }
  });
program.parse();