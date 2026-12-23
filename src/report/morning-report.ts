import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
export interface ReportOptions {
  baseRepoPath?: string;
  targetPath?: string;
}
export interface ShiftItemOutcome {
  stepId: string;
  filePath: string;
  track: "sonar" | "dedup" | "boundary";
  status: "hardened" | "verified_clean" | "rolled_back" | "rate_limited";
  detail: string;
  branch?: string;
  patchPath?: string;
  timestamp: string;
}
export interface ShiftMetrics {
  runId: string;
  startTime: string;
  lastUpdated: string;
  wavesCompleted: number;
  modulesHardened: number;
  verifiedClean: number;
  mutantsKilled: number;
  duplicatesExtracted: number;
  rollbacks: number;
  rateLimitEvents: number;
  estimatedSpendUSD: number;
  items: ShiftItemOutcome[];
}
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function formatDuration(startIso: string, endIso: string): string {
  const ms = Math.max(0, Date.parse(endIso) - Date.parse(startIso));
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0 && m === 0) return `${Math.max(1, Math.floor(ms / 1000))}s`;
  return `${h}h ${m}m`;
}
export class MorningReportGenerator {
  private baseRepoPath: string;
  constructor(options: ReportOptions = {}) {
    this.baseRepoPath = resolve(options.targetPath || options.baseRepoPath || process.cwd());
  }
  private loadMetrics(): ShiftMetrics | null {
    const metricsPath = join(this.baseRepoPath, ".nocturne", "shift-metrics.json");
    if (!existsSync(metricsPath)) return null;
    try {
      return JSON.parse(readFileSync(metricsPath, "utf-8")) as ShiftMetrics;
    } catch {
      return null;
    }
  }
  private countCrashRecoveries(): number {
    const logPath = join(this.baseRepoPath, "runs", "night-shift.log");
    if (!existsSync(logPath)) return 0;
    try {
      const log = readFileSync(logPath, "utf-8");
      const matches = log.match(/NIGHT SHIFT RESUMED:/g);
      return matches ? matches.length : 0;
    } catch {
      return 0;
    }
  }
  public generate(): { htmlPath: string; mdPath: string } {
    const runsDir = join(this.baseRepoPath, "runs");
    if (!existsSync(runsDir)) {
      mkdirSync(runsDir, { recursive: true });
    }
    const metrics = this.loadMetrics();
    const checkpointPath = join(this.baseRepoPath, ".nocturne", "checkpoint.json");
    let startTime = metrics?.startTime || new Date().toISOString();
    let endTime = metrics?.lastUpdated || new Date().toISOString();
    let completedCount = 0;
    if (existsSync(checkpointPath)) {
      try {
        const cp = JSON.parse(readFileSync(checkpointPath, "utf-8")) as {
          startTime?: string;
          completedSteps?: string[];
        };
        if (cp.startTime && !metrics) startTime = cp.startTime;
        if (Array.isArray(cp.completedSteps)) completedCount = cp.completedSteps.length;
      } catch {
        // Ignore malformed checkpoint
      }
    }
    const shiftDuration = formatDuration(startTime, endTime);
    const modulesHardened = metrics ? metrics.modulesHardened + metrics.verifiedClean : completedCount;
    const mutantsKilled = metrics?.mutantsKilled ?? 0;
    const duplicatesExtracted = metrics?.duplicatesExtracted ?? 0;
    const rollbacks = metrics?.rollbacks ?? 0;
    const rateLimits = metrics?.rateLimitEvents ?? 0;
    const estimatedSpend = `$${(metrics?.estimatedSpendUSD ?? 0).toFixed(2)}`;
    const crashRecoveries = this.countCrashRecoveries();
    const items = metrics?.items || [];
    const dawnReportPath = join(this.baseRepoPath, ".nocturne", "dawn-report.md");
    const dawnContent = existsSync(dawnReportPath)
      ? readFileSync(dawnReportPath, "utf-8")
      : "No systemic cross-file patterns recorded yet.";
    const rollbackItems = items.filter((i) => i.status === "rolled_back");
    const audioScript = `Good morning. Nocturne completed a ${shiftDuration} autonomous night shift. ${modulesHardened} modules were hardened and verified through the 4-Lock Gate, with ${rollbacks} honest rollbacks, ${crashRecoveries} crash recoveries, and an estimated spend of ${estimatedSpend}.`;
    const itemCardsHtml =
      items.length > 0
        ? items
            .map(
              (item) => `<div class="card" data-track="${item.track}">
  <div class="card-head">
    <span class="badge track-${item.track}">${item.track.toUpperCase()}</span>
    <span class="badge status-${item.status}">${item.status.replace("_", " ").toUpperCase()}</span>
    <strong>${escapeHtml(item.filePath)}</strong>
  </div>
  <p>${escapeHtml(item.detail)}</p>
  ${item.branch ? `<div class="meta">Branch: <code>${escapeHtml(item.branch)}</code></div>` : ""}
  ${item.patchPath ? `<div class="meta">Patch: <code>${escapeHtml(item.patchPath)}</code></div>` : ""}
</div>`
            )
            .join("\n")
        : `<p class="muted">No individual work item outcomes recorded yet.</p>`;
    const rollbackHtml =
      rollbackItems.length > 0
        ? rollbackItems
            .map(
              (r) =>
                `<li><strong>${escapeHtml(r.filePath)}</strong> (${r.track}): ${escapeHtml(r.detail)}</li>`
            )
            .join("\n")
        : `<li class="muted">Zero rollbacks recorded — all verified changes passed the 4-Lock Gate.</li>`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Nocturne Morning Shift Briefing</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0b1020; color: #e2e8f0; margin: 0; padding: 2rem; line-height: 1.5; }
  .container { max-width: 1080px; margin: 0 auto; }
  header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #1e293b; padding-bottom: 1rem; margin-bottom: 1.5rem; gap: 1rem; flex-wrap: wrap; }
  h1 { margin: 0; font-size: 1.75rem; color: #f8fafc; }
  .btn { background: #6366f1; color: #fff; border: none; padding: 0.65rem 1.1rem; border-radius: 8px; cursor: pointer; font-weight: 600; }
  .btn:hover { background: #4f46e5; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 0.85rem; margin-bottom: 2rem; }
  .kpi { background: #131b31; border: 1px solid #1e293b; border-radius: 10px; padding: 1rem; }
  .kpi-val { font-size: 1.5rem; font-weight: 700; color: #38bdf8; }
  .kpi-lbl { font-size: 0.8rem; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.04em; }
  .tabs { display: flex; gap: 0.5rem; margin-bottom: 1rem; flex-wrap: wrap; }
  .tab { background: #131b31; color: #cbd5e1; border: 1px solid #334155; padding: 0.4rem 0.9rem; border-radius: 6px; cursor: pointer; }
  .tab.active { background: #38bdf8; color: #0b1020; border-color: #38bdf8; font-weight: 600; }
  .card { background: #131b31; border: 1px solid #1e293b; border-radius: 10px; padding: 1rem; margin-bottom: 0.75rem; }
  .card-head { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; margin-bottom: 0.4rem; }
  .badge { font-size: 0.72rem; font-weight: 700; padding: 0.2rem 0.5rem; border-radius: 999px; }
  .track-sonar { background: #1d4ed8; color: #dbeafe; }
  .track-dedup { background: #6d28d9; color: #ede9fe; }
  .track-boundary { background: #0f766e; color: #ccfbf1; }
  .status-hardened, .status-verified_clean { background: #166534; color: #dcfce7; }
  .status-rolled_back { background: #991b1b; color: #fee2e2; }
  .status-rate_limited { background: #92400e; color: #fef3c7; }
  .panel { background: #131b31; border: 1px solid #1e293b; border-radius: 10px; padding: 1.25rem; margin-top: 1.5rem; }
  pre { background: #080c17; padding: 1rem; border-radius: 8px; overflow-x: auto; color: #cbd5e1; }
  .muted { color: #94a3b8; }
  .meta { font-size: 0.85rem; color: #94a3b8; margin-top: 0.25rem; }
</style>
</head>
<body>
<div class="container">
  <header>
    <div>
      <h1>Nocturne Morning Shift Briefing</h1>
      <div class="muted">Generated ${escapeHtml(new Date().toISOString())} &middot; Waves: ${metrics?.wavesCompleted ?? 0} &middot; Rate-limit cooldowns: ${rateLimits}</div>
    </div>
    <button class="btn" id="audioBtn">Play 30s Audio Handover</button>
  </header>
  <section class="kpi-grid">
    <div class="kpi"><div class="kpi-val">${escapeHtml(shiftDuration)}</div><div class="kpi-lbl">Shift Duration</div></div>
    <div class="kpi"><div class="kpi-val">${modulesHardened}</div><div class="kpi-lbl">Modules Verified</div></div>
    <div class="kpi"><div class="kpi-val">${mutantsKilled}</div><div class="kpi-lbl">Mutants Killed</div></div>
    <div class="kpi"><div class="kpi-val">${duplicatesExtracted}</div><div class="kpi-lbl">Duplicates Extracted</div></div>
    <div class="kpi"><div class="kpi-val">${rollbacks}</div><div class="kpi-lbl">Honest Rollbacks</div></div>
    <div class="kpi"><div class="kpi-val">${crashRecoveries}</div><div class="kpi-lbl">Crash Recoveries</div></div>
    <div class="kpi"><div class="kpi-val">${escapeHtml(estimatedSpend)}</div><div class="kpi-lbl">Estimated Spend</div></div>
  </section>
  <section>
    <h2>Hardening Activity by Track</h2>
    <div class="tabs">
      <button class="tab active" data-filter="all">All</button>
      <button class="tab" data-filter="sonar">Track 1: Sonar/Security</button>
      <button class="tab" data-filter="dedup">Track 2: Dedup</button>
      <button class="tab" data-filter="boundary">Track 3: Boundary</button>
    </div>
    <div id="cards">${itemCardsHtml}</div>
  </section>
  <section class="panel">
    <h2>Honest Rollback Ledger</h2>
    <ul>${rollbackHtml}</ul>
  </section>
  <section class="panel">
    <h2>Dawn Consolidation</h2>
    <pre>${escapeHtml(dawnContent)}</pre>
  </section>
</div>
<script>
  const summaryText = ${JSON.stringify(audioScript)};
  document.getElementById("audioBtn").addEventListener("click", () => {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(summaryText));
    }
  });
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const filter = btn.getAttribute("data-filter");
      document.querySelectorAll(".card").forEach((c) => {
        c.style.display = filter === "all" || c.getAttribute("data-track") === filter ? "block" : "none";
      });
    });
  });
</script>
</body>
</html>`;
    const mdLines = [
      `# Nocturne Morning Shift Briefing`,
      ``,
      `- **Shift Duration:** ${shiftDuration}`,
      `- **Modules Hardened / Verified:** ${modulesHardened}`,
      `- **Mutants Killed:** ${mutantsKilled}`,
      `- **Duplicates Extracted:** ${duplicatesExtracted}`,
      `- **Honest Rollbacks:** ${rollbacks}`,
      `- **Crash Recoveries:** ${crashRecoveries}`,
      `- **Rate-Limit Cooldowns:** ${rateLimits}`,
      `- **Estimated Spend:** ${estimatedSpend}`,
      ``,
      `## Hardening Activity`,
      ...(items.length > 0
        ? items.map(
            (i) =>
              `- **[${i.track.toUpperCase()} | ${i.status.toUpperCase()}]** \`${i.filePath}\` — ${i.detail}${i.patchPath ? ` (patch: \`${i.patchPath}\`)` : ""}`
          )
        : [`- No work item outcomes recorded yet.`]),
      ``,
      `## Honest Rollback Ledger`,
      ...(rollbackItems.length > 0
        ? rollbackItems.map((r) => `- \`${r.filePath}\` (${r.track}): ${r.detail}`)
        : [`- Zero rollbacks recorded.`]),
      ``,
      `## Dawn Consolidation`,
      dawnContent,
    ];
    const htmlPath = join(runsDir, "morning-report.html");
    const mdPath = join(runsDir, "morning-report.md");
    writeFileSync(htmlPath, html, "utf-8");
    writeFileSync(mdPath, mdLines.join("\n"), "utf-8");
    return { htmlPath, mdPath };
  }
}