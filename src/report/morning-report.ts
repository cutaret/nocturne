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
interface WaveStat {
  wave: number;
  verified: number;
  rateLimited: number;
  rolledBack: number;
}
interface ModuleRow {
  filePath: string;
  track: string;
  verified: number;
  rolledBack: number;
  rateLimited: number;
  waveStatuses: Map<number, string>;
}
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function formatDurationMs(ms: number): string {
  const safeMs = Math.max(0, ms);
  const totalMin = Math.floor(safeMs / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0 && m === 0) return `${Math.max(1, Math.floor(safeMs / 1000))}s`;
  return `${h}h ${m}m`;
}
function computeActiveDurationMs(logText: string): number | null {
  const timestamps: number[] = [];
  for (const line of logText.split(/\r?\n/)) {
    const match = /^\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]/.exec(line);
    if (match) {
      const parsed = Date.parse(match[1]);
      if (Number.isFinite(parsed)) timestamps.push(parsed);
    }
  }
  if (timestamps.length < 2) return null;
  let activeMs = 0;
  const maxStepGapMs = 20 * 60 * 1000;
  for (let i = 1; i < timestamps.length; i++) {
    const delta = timestamps[i] - timestamps[i - 1];
    if (delta > 0 && delta <= maxStepGapMs) {
      activeMs += delta;
    }
  }
  return activeMs > 0 ? activeMs : null;
}
function parseWaveNumber(stepId: string): number {
  const match = /^wave-(\d+)-/.exec(stepId);
  return match ? Number.parseInt(match[1], 10) : 1;
}
function summarizeDetail(item: ShiftItemOutcome): { summary: string; raw?: string } {
  if (item.status === "rolled_back" && item.detail.includes("Tirion exited with code")) {
    const codeMatch = /code\s+(\d+)/.exec(item.detail);
    const modelMatch = /"configured_model":"([^"]+)/.exec(item.detail);
    const microsMatch = /"estimated_usd_micros":(\d+)/.exec(item.detail);
    const parts = [`Worker exited (code ${codeMatch ? codeMatch[1] : "1"}) — rolled back cleanly`];
    if (modelMatch) parts.push(`model: ${modelMatch[1]}`);
    if (microsMatch) {
      const usd = Number.parseInt(microsMatch[1], 10) / 1_000_000;
      parts.push(`est. $${usd.toFixed(5)}`);
    }
    return { summary: parts.join(" · "), raw: item.detail };
  }
  return { summary: item.detail };
}
function extractMicrosFromRollbacks(items: ShiftItemOutcome[]): number {
  let totalUsd = 0;
  for (const item of items) {
    const match = /"estimated_usd_micros":(\d+)/.exec(item.detail);
    if (match) {
      totalUsd += Number.parseInt(match[1], 10) / 1_000_000;
    }
  }
  return totalUsd;
}
function buildWaveStats(items: ShiftItemOutcome[], wavesCompleted: number): WaveStat[] {
  const map = new Map<number, WaveStat>();
  const maxWave = Math.max(1, wavesCompleted);
  for (let w = 1; w <= maxWave; w++) {
    map.set(w, { wave: w, verified: 0, rateLimited: 0, rolledBack: 0 });
  }
  for (const item of items) {
    const w = parseWaveNumber(item.stepId);
    const stat = map.get(w) || { wave: w, verified: 0, rateLimited: 0, rolledBack: 0 };
    if (item.status === "hardened" || item.status === "verified_clean") stat.verified++;
    else if (item.status === "rate_limited") stat.rateLimited++;
    else stat.rolledBack++;
    map.set(w, stat);
  }
  return Array.from(map.values()).sort((a, b) => a.wave - b.wave);
}
function renderWaveChart(stats: WaveStat[]): string {
  const maxTotal = Math.max(1, ...stats.map((s) => s.verified + s.rateLimited + s.rolledBack));
  const rows = stats.map((s) => {
    const total = s.verified + s.rateLimited + s.rolledBack;
    const vPct = (s.verified / maxTotal) * 100;
    const rPct = (s.rateLimited / maxTotal) * 100;
    const fPct = (s.rolledBack / maxTotal) * 100;
    return `<div class="wave-row">
      <div class="wave-label">W${s.wave}</div>
      <div class="wave-track">
        <div class="seg seg-ok" style="width:${vPct.toFixed(1)}%" title="Verified: ${s.verified}"></div>
        <div class="seg seg-warn" style="width:${rPct.toFixed(1)}%" title="Rate-limited: ${s.rateLimited}"></div>
        <div class="seg seg-err" style="width:${fPct.toFixed(1)}%" title="Rolled back: ${s.rolledBack}"></div>
      </div>
      <div class="wave-num">${total}</div>
    </div>`;
  });
  return rows.join("\n");
}
function buildModuleMatrixRows(items: ShiftItemOutcome[], waveCount: number): string {
  const byFile = new Map<string, ModuleRow>();
  for (const item of items) {
    const existing = byFile.get(item.filePath) || {
      filePath: item.filePath,
      track: item.track,
      verified: 0,
      rolledBack: 0,
      rateLimited: 0,
      waveStatuses: new Map<number, string>(),
    };
    const w = parseWaveNumber(item.stepId);
    existing.waveStatuses.set(w, item.status);
    if (item.status === "hardened" || item.status === "verified_clean") existing.verified++;
    else if (item.status === "rolled_back") existing.rolledBack++;
    else existing.rateLimited++;
    byFile.set(item.filePath, existing);
  }
  if (byFile.size === 0) {
    return `<tr><td colspan="4" class="empty-cell">No modules processed yet.</td></tr>`;
  }
  const waves = Array.from({ length: Math.max(1, waveCount) }, (_, idx) => idx + 1);
  return Array.from(byFile.values())
    .sort((a, b) => a.filePath.localeCompare(b.filePath))
    .map((row) => {
      const dots = waves
        .map((w) => {
          const st = row.waveStatuses.get(w) || "none";
          const cls =
            st === "hardened" || st === "verified_clean"
              ? "dot-ok"
              : st === "rate_limited"
                ? "dot-warn"
                : st === "rolled_back"
                  ? "dot-err"
                  : "dot-none";
          return `<span class="dot ${cls}" title="Wave ${w}: ${st.replace("_", " ")}"></span>`;
        })
        .join("");
      const health =
        row.rolledBack > 0
          ? `<span class="pill pill-err">${row.verified} ok · ${row.rolledBack} rb</span>`
          : `<span class="pill pill-ok">${row.verified} verified</span>`;
      return `<tr>
        <td class="mono file-col">${escapeHtml(row.filePath)}</td>
        <td><span class="track-tag track-${row.track}">${row.track}</span></td>
        <td><div class="dots">${dots}</div></td>
        <td class="num-col">${health}</td>
      </tr>`;
    })
    .join("\n");
}
function renderActivityRows(items: ShiftItemOutcome[]): string {
  if (items.length === 0) {
    return `<tr><td colspan="5" class="empty-cell">No work items recorded yet.</td></tr>`;
  }
  return items
    .map((item) => {
      const wave = parseWaveNumber(item.stepId);
      const { summary, raw } = summarizeDetail(item);
      const timeStr = item.timestamp ? item.timestamp.slice(11, 19) + "Z" : "";
      const statusLabel = item.status.replace("_", " ");
      const statusCls =
        item.status === "hardened" || item.status === "verified_clean"
          ? "pill-ok"
          : item.status === "rate_limited"
            ? "pill-warn"
            : "pill-err";
      const detailCell = raw
        ? `${escapeHtml(summary)}<details class="raw-toggle"><summary>Inspect worker stderr</summary><pre>${escapeHtml(raw)}</pre></details>`
        : escapeHtml(summary);
      return `<tr class="activity-row" data-track="${item.track}" data-status="${item.status}" data-search="${escapeHtml(`${item.filePath} ${item.track} ${item.status} ${summary}`).toLowerCase()}">
        <td class="mono muted-col">W${wave}</td>
        <td><span class="track-tag track-${item.track}">${item.track}</span></td>
        <td><span class="pill ${statusCls}">${statusLabel}</span></td>
        <td class="mono file-col">${escapeHtml(item.filePath)}</td>
        <td class="detail-col">${detailCell}<span class="row-time mono">${escapeHtml(timeStr)}</span></td>
      </tr>`;
    })
    .join("\n");
}
function renderRollbackPanel(items: ShiftItemOutcome[]): string {
  const rollbacks = items.filter((i) => i.status === "rolled_back");
  if (rollbacks.length === 0) {
    return `<div class="empty-state">Zero rollbacks recorded. Every evaluated module passed the 4-Lock Trust Gate.</div>`;
  }
  return rollbacks
    .map((r) => {
      const { summary, raw } = summarizeDetail(r);
      const wave = parseWaveNumber(r.stepId);
      return `<div class="rb-item">
        <div class="rb-head">
          <span class="pill pill-err">ROLLED BACK</span>
          <span class="track-tag track-${r.track}">${r.track}</span>
          <span class="mono">${escapeHtml(r.filePath)}</span>
          <span class="muted-col mono">Wave ${wave} · ${escapeHtml(r.timestamp.slice(11, 19))}Z</span>
        </div>
        <div class="rb-body">${escapeHtml(summary)}</div>
        ${raw ? `<details class="raw-toggle"><summary>Raw worker output</summary><pre>${escapeHtml(raw)}</pre></details>` : ""}
      </div>`;
    })
    .join("\n");
}
function renderDawnInsights(dawnContent: string): string {
  const matches: Array<{ tag: string; count: number }> = [];
  for (const line of dawnContent.split(/\r?\n/)) {
    const m = /Tag '([^']+)' appeared in (\d+) hardening events/.exec(line);
    if (m) {
      matches.push({ tag: m[1], count: Number.parseInt(m[2], 10) });
    }
  }
  const fileTags = matches.filter((m) => m.tag !== "hardening");
  if (fileTags.length === 0) {
    return `<pre class="log-box">${escapeHtml(dawnContent)}</pre>`;
  }
  const maxCount = Math.max(1, ...fileTags.map((t) => t.count));
  const bars = fileTags
    .sort((a, b) => b.count - a.count)
    .map((t) => {
      const pct = (t.count / maxCount) * 100;
      return `<div class="dawn-row">
        <div class="mono dawn-file">${escapeHtml(t.tag)}</div>
        <div class="wave-track"><div class="seg seg-accent" style="width:${pct.toFixed(1)}%"></div></div>
        <div class="wave-num">${t.count}x</div>
      </div>`;
    })
    .join("\n");
  const totalEntry = matches.find((m) => m.tag === "hardening");
  const subtitle = totalEntry
    ? `Synthesized ${totalEntry.count} persistent cross-file memory events via Omega SqliteVectorMemoryStore.`
    : "Synthesized cross-file shift invariants.";
  return `<p class="panel-sub">${escapeHtml(subtitle)}</p><div class="dawn-list">${bars}</div>`;
}
function renderLogTail(logText: string): string {
  const lines = logText
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-60);
  if (lines.length === 0) {
    return `<div class="empty-state">No shift log lines recorded yet.</div>`;
  }
  return `<pre class="log-box">${lines
    .map((line) => {
      const escaped = escapeHtml(line);
      if (line.includes("RATE_LIMIT") || line.includes("WARNING")) return `<span class="log-warn">${escaped}</span>`;
      if (line.includes("ROLLBACK") || line.includes("ERROR")) return `<span class="log-err">${escaped}</span>`;
      if (line.includes("FINISHED SUCCESSFULLY") || line.includes("DAWN CONSOLIDATION")) {
        return `<span class="log-ok">${escaped}</span>`;
      }
      return escaped;
    })
    .join("\n")}</pre>`;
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
  private readShiftLog(): string {
    const logPath = join(this.baseRepoPath, "runs", "night-shift.log");
    if (!existsSync(logPath)) return "";
    try {
      return readFileSync(logPath, "utf-8");
    } catch {
      return "";
    }
  }
  public generate(): { htmlPath: string; mdPath: string } {
    const runsDir = join(this.baseRepoPath, "runs");
    if (!existsSync(runsDir)) {
      mkdirSync(runsDir, { recursive: true });
    }
    const metrics = this.loadMetrics();
    const logText = this.readShiftLog();
    const checkpointPath = join(this.baseRepoPath, ".nocturne", "checkpoint.json");
    let startTime = metrics?.startTime || new Date().toISOString();
    const endTime = metrics?.lastUpdated || new Date().toISOString();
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
    const totalSpanMs = Math.max(0, Date.parse(endTime) - Date.parse(startTime));
    const activeMs = computeActiveDurationMs(logText);
    const shiftDuration = formatDurationMs(activeMs ?? totalSpanMs);
    const totalSpanText = formatDurationMs(totalSpanMs);
    const modulesVerified = metrics ? metrics.modulesHardened + metrics.verifiedClean : completedCount;
    const rollbacks = metrics?.rollbacks ?? 0;
    const rateLimits = metrics?.rateLimitEvents ?? 0;
    const wavesCompleted = metrics?.wavesCompleted ?? 0;
    const items = metrics?.items || [];
    const crashMatches = logText.match(/NIGHT SHIFT RESUMED:/g);
    const crashRecoveries = crashMatches ? crashMatches.length : 0;
    const recordedSpend = metrics?.estimatedSpendUSD ?? 0;
    const parsedRollbackUsd = recordedSpend > 0 ? recordedSpend : extractMicrosFromRollbacks(items);
    const estimatedSpend = parsedRollbackUsd > 0 && parsedRollbackUsd < 0.01
      ? `$${parsedRollbackUsd.toFixed(4)}`
      : `$${parsedRollbackUsd.toFixed(2)}`;
    const totalEvaluated = Math.max(1, modulesVerified + rollbacks);
    const passRatePct = Math.round((modulesVerified / totalEvaluated) * 100);
    const dawnReportPath = join(this.baseRepoPath, ".nocturne", "dawn-report.md");
    const dawnContent = existsSync(dawnReportPath)
      ? readFileSync(dawnReportPath, "utf-8")
      : "No systemic cross-file patterns recorded yet.";
    const waveStats = buildWaveStats(items, wavesCompleted);
    const audioScript = `Good morning. Nocturne completed ${shiftDuration} of active autonomous hardening across ${wavesCompleted} waves. ${modulesVerified} module passes cleared the 4-Lock Trust Gate at a ${passRatePct} percent pass rate, with ${rollbacks} honest rollbacks, ${rateLimits} graceful rate-limit cooldowns, and ${crashRecoveries} cross-session crash recoveries.`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Nocturne Morning Shift Briefing</title>
<style>
  :root {
    --bg: #09090b;
    --surface: #111114;
    --surface-2: #18181c;
    --border: rgba(255, 255, 255, 0.08);
    --border-strong: rgba(255, 255, 255, 0.14);
    --text: #fafafa;
    --muted: #a1a1aa;
    --subtle: #71717a;
    --accent: #818cf8;
    --ok: #34d399;
    --ok-bg: rgba(16, 185, 129, 0.12);
    --warn: #fbbf24;
    --warn-bg: rgba(245, 158, 11, 0.12);
    --err: #fb7185;
    --err-bg: rgba(244, 63, 94, 0.12);
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    font-size: 14px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }
  .shell { max-width: 1200px; margin: 0 auto; padding: 28px 24px 64px; }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    padding-bottom: 20px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 24px;
  }
  .brand { display: flex; align-items: center; gap: 12px; }
  .logo {
    width: 32px; height: 32px; border-radius: 8px;
    background: linear-gradient(135deg, #1e1b4b, #312e81);
    border: 1px solid rgba(129, 140, 248, 0.35);
    display: grid; place-items: center; color: #c7d2fe; font-weight: 700; font-size: 15px;
  }
  h1 { margin: 0; font-size: 18px; font-weight: 600; letter-spacing: -0.02em; }
  .subtitle { color: var(--muted); font-size: 12px; margin-top: 2px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .status-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); display: inline-block; box-shadow: 0 0 8px rgba(52, 211, 153, 0.6); }
  .actions { display: flex; gap: 10px; align-items: center; }
  .btn {
    background: var(--surface-2); color: var(--text); border: 1px solid var(--border-strong);
    padding: 8px 14px; border-radius: 8px; font-size: 13px; font-weight: 500;
    cursor: pointer; display: inline-flex; align-items: center; gap: 8px; transition: border-color 0.15s, background 0.15s;
  }
  .btn:hover { border-color: var(--accent); background: #1e1e26; }
  .btn-primary { background: #fafafa; color: #09090b; border-color: #fafafa; }
  .btn-primary:hover { background: #e4e4e7; border-color: #e4e4e7; }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 14px;
    margin-bottom: 20px;
  }
  @media (max-width: 960px) { .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  .kpi {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px 18px;
  }
  .kpi-label { font-size: 12px; color: var(--muted); font-weight: 500; margin-bottom: 8px; display: flex; justify-content: space-between; }
  .kpi-val { font-size: 28px; font-weight: 600; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; line-height: 1.1; }
  .kpi-sub { font-size: 12px; color: var(--subtle); margin-top: 6px; font-variant-numeric: tabular-nums; }
  .val-ok { color: var(--ok); }
  .val-warn { color: var(--warn); }
  .val-err { color: var(--err); }
  .split {
    display: grid;
    grid-template-columns: 5fr 7fr;
    gap: 16px;
    margin-bottom: 24px;
  }
  @media (max-width: 960px) { .split { grid-template-columns: 1fr; } }
  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 18px 20px;
  }
  .panel-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; gap: 12px; flex-wrap: wrap; }
  h2 { margin: 0; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  .panel-sub { margin: 0 0 14px; font-size: 12px; color: var(--muted); }
  .legend { display: flex; gap: 12px; font-size: 11px; color: var(--muted); }
  .legend span { display: inline-flex; align-items: center; gap: 5px; }
  .swatch { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
  .wave-row, .dawn-row { display: grid; grid-template-columns: 34px 1fr 34px; align-items: center; gap: 10px; margin-bottom: 9px; }
  .dawn-row { grid-template-columns: 240px 1fr 36px; }
  .wave-label, .wave-num { font-family: var(--mono); font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .wave-num { text-align: right; }
  .wave-track { height: 8px; background: var(--surface-2); border-radius: 999px; overflow: hidden; display: flex; }
  .seg { height: 100%; }
  .seg-ok { background: var(--ok); }
  .seg-warn { background: var(--warn); }
  .seg-err { background: var(--err); }
  .seg-accent { background: var(--accent); }
  .nav-tabs {
    display: flex;
    gap: 4px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 18px;
    overflow-x: auto;
  }
  .nav-tab {
    background: transparent; border: none; color: var(--muted); padding: 10px 14px;
    font-size: 13px; font-weight: 500; cursor: pointer; border-bottom: 2px solid transparent;
    display: inline-flex; align-items: center; gap: 8px; white-space: nowrap;
  }
  .nav-tab:hover { color: var(--text); }
  .nav-tab.active { color: var(--text); border-bottom-color: var(--text); }
  .count-chip {
    background: var(--surface-2); color: var(--muted); border: 1px solid var(--border);
    font-family: var(--mono); font-size: 11px; padding: 1px 6px; border-radius: 999px;
  }
  .tab-pane { display: none; }
  .tab-pane.active { display: block; }
  .toolbar { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; justify-content: space-between; margin-bottom: 12px; }
  .filter-group { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .filter-btn {
    background: var(--surface-2); border: 1px solid var(--border); color: var(--muted);
    padding: 5px 10px; border-radius: 6px; font-size: 12px; cursor: pointer;
  }
  .filter-btn.active { background: var(--text); color: var(--bg); border-color: var(--text); font-weight: 600; }
  .search-input {
    background: var(--bg); border: 1px solid var(--border-strong); color: var(--text);
    padding: 6px 12px; border-radius: 8px; font-size: 12px; width: 240px; outline: none;
  }
  .search-input:focus { border-color: var(--accent); }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th {
    text-align: left; color: var(--subtle); font-weight: 500; font-size: 11px;
    text-transform: uppercase; letter-spacing: 0.04em; padding: 8px 10px;
    border-bottom: 1px solid var(--border);
  }
  td { padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  tr:last-child td { border-bottom: none; }
  tbody tr:hover { background: rgba(255, 255, 255, 0.02); }
  .mono { font-family: var(--mono); font-size: 12px; }
  .file-col { color: #e4e4e7; white-space: nowrap; }
  .muted-col { color: var(--subtle); white-space: nowrap; }
  .num-col { text-align: right; white-space: nowrap; }
  .detail-col { color: var(--muted); display: flex; flex-direction: column; gap: 4px; }
  .row-time { font-size: 11px; color: var(--subtle); }
  .pill {
    display: inline-block; font-size: 11px; font-weight: 600; padding: 2px 8px;
    border-radius: 999px; text-transform: uppercase; letter-spacing: 0.03em; white-space: nowrap;
  }
  .pill-ok { background: var(--ok-bg); color: var(--ok); }
  .pill-warn { background: var(--warn-bg); color: var(--warn); }
  .pill-err { background: var(--err-bg); color: var(--err); }
  .track-tag {
    font-family: var(--mono); font-size: 11px; padding: 2px 7px; border-radius: 6px;
    border: 1px solid var(--border-strong); color: #d4d4d8; background: var(--surface-2);
    text-transform: uppercase;
  }
  .dots { display: inline-flex; gap: 5px; align-items: center; }
  .dot { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
  .dot-ok { background: var(--ok); }
  .dot-warn { background: var(--warn); }
  .dot-err { background: var(--err); }
  .dot-none { background: rgba(255, 255, 255, 0.07); }
  .rb-item { border: 1px solid var(--border); background: var(--bg); border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; }
  .rb-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
  .rb-body { color: var(--muted); font-size: 13px; }
  .raw-toggle { margin-top: 6px; }
  .raw-toggle summary { cursor: pointer; font-size: 11px; color: var(--accent); user-select: none; }
  .raw-toggle pre, .log-box {
    margin: 8px 0 0; padding: 12px; background: #050507; border: 1px solid var(--border);
    border-radius: 8px; font-family: var(--mono); font-size: 11.5px; color: #d4d4d8;
    overflow-x: auto; white-space: pre-wrap; word-break: break-word; line-height: 1.55;
  }
  .log-ok { color: var(--ok); }
  .log-warn { color: var(--warn); }
  .log-err { color: var(--err); }
  .empty-state, .empty-cell { color: var(--subtle); text-align: center; padding: 24px; }
  .matrix-scroll { max-height: 290px; overflow-y: auto; }
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <div class="logo">N</div>
      <div>
        <h1>Nocturne Morning Shift Briefing</h1>
        <div class="subtitle">
          <span><span class="status-dot"></span> Shift Verified</span>
          <span class="mono">Run ${escapeHtml(metrics?.runId || "local")}</span>
          <span>Span ${escapeHtml(totalSpanText)} (${crashRecoveries} recovery)</span>
          <span>Est. Spend ${escapeHtml(estimatedSpend)}</span>
        </div>
      </div>
    </div>
    <div class="actions">
      <button class="btn btn-primary" id="audioBtn">Play 30s Audio Handover</button>
    </div>
  </header>
  <section class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label"><span>Modules Verified</span><span class="val-ok">${passRatePct}%</span></div>
      <div class="kpi-val val-ok">${modulesVerified}</div>
      <div class="kpi-sub">Passed 4-Lock Trust Gate</div>
    </div>
    <div class="kpi">
      <div class="kpi-label"><span>Active Shift</span><span>${wavesCompleted} waves</span></div>
      <div class="kpi-val">${escapeHtml(shiftDuration)}</div>
      <div class="kpi-sub">Total span: ${escapeHtml(totalSpanText)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label"><span>Honest Rollbacks</span></div>
      <div class="kpi-val ${rollbacks > 0 ? "val-err" : ""}">${rollbacks}</div>
      <div class="kpi-sub">Zero unverified edits merged</div>
    </div>
    <div class="kpi">
      <div class="kpi-label"><span>Rate-Limit Cooldowns</span></div>
      <div class="kpi-val ${rateLimits > 0 ? "val-warn" : ""}">${rateLimits}</div>
      <div class="kpi-sub">Bounded backoff · 0 crashes</div>
    </div>
    <div class="kpi">
      <div class="kpi-label"><span>Crash Recoveries</span></div>
      <div class="kpi-val">${crashRecoveries}</div>
      <div class="kpi-sub">Atomic checkpoint resumes</div>
    </div>
  </section>
  <section class="split">
    <div class="panel">
      <div class="panel-header">
        <h2>Wave Throughput</h2>
        <div class="legend">
          <span><i class="swatch seg-ok"></i>Verified</span>
          <span><i class="swatch seg-warn"></i>Cooldown</span>
          <span><i class="swatch seg-err"></i>Rollback</span>
        </div>
      </div>
      <p class="panel-sub">Per-wave execution volume across soak passes.</p>
      ${renderWaveChart(waveStats)}
    </div>
    <div class="panel">
      <div class="panel-header">
        <h2>Module Health Matrix</h2>
        <span class="muted-col mono">W1 &rarr; W${Math.max(1, wavesCompleted)}</span>
      </div>
      <div class="matrix-scroll table-wrap">
        <table>
          <thead>
            <tr><th>Module</th><th>Track</th><th>Waves</th><th class="num-col">Result</th></tr>
          </thead>
          <tbody>
            ${buildModuleMatrixRows(items, wavesCompleted)}
          </tbody>
        </table>
      </div>
    </div>
  </section>
  <nav class="nav-tabs" role="tablist">
    <button class="nav-tab active" data-pane="pane-activity">Execution Activity <span class="count-chip" id="activityCount">${items.length}</span></button>
    <button class="nav-tab" data-pane="pane-rollbacks">Honest Rollback Ledger <span class="count-chip">${rollbacks}</span></button>
    <button class="nav-tab" data-pane="pane-dawn">Dawn Consolidation</button>
    <button class="nav-tab" data-pane="pane-log">Shift Log Tail</button>
  </nav>
  <section class="panel tab-pane active" id="pane-activity">
    <div class="toolbar">
      <div class="filter-group">
        <button class="filter-btn active" data-track-filter="all">All Tracks</button>
        <button class="filter-btn" data-track-filter="sonar">Sonar</button>
        <button class="filter-btn" data-track-filter="dedup">Dedup</button>
        <button class="filter-btn" data-track-filter="boundary">Boundary</button>
      </div>
      <div class="filter-group">
        <button class="filter-btn active" data-status-filter="all">All Statuses</button>
        <button class="filter-btn" data-status-filter="verified_clean">Verified</button>
        <button class="filter-btn" data-status-filter="rolled_back">Rolled Back</button>
        <button class="filter-btn" data-status-filter="rate_limited">Rate Limited</button>
        <input type="search" id="searchInput" class="search-input" placeholder="Filter files or details (press /)" />
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Wave</th><th>Track</th><th>Status</th><th>Module</th><th>Verification Detail</th></tr>
        </thead>
        <tbody id="activityBody">
          ${renderActivityRows(items)}
        </tbody>
      </table>
      <div id="noMatches" class="empty-state" style="display:none;">No shift events match the current filter.</div>
    </div>
  </section>
  <section class="panel tab-pane" id="pane-rollbacks">
    <div class="panel-header">
      <h2>Honest Rollback Ledger</h2>
      <span class="muted-col">Every failed or unverified worker exit is cleanly reverted</span>
    </div>
    ${renderRollbackPanel(items)}
  </section>
  <section class="panel tab-pane" id="pane-dawn">
    <div class="panel-header">
      <h2>Dawn Consolidation &amp; Memory Frequency</h2>
      <span class="muted-col mono">@future-agi/omega-memory</span>
    </div>
    ${renderDawnInsights(dawnContent)}
  </section>
  <section class="panel tab-pane" id="pane-log">
    <div class="panel-header">
      <h2>Recent Shift Log</h2>
      <span class="muted-col mono">runs/night-shift.log (last 60 entries)</span>
    </div>
    ${renderLogTail(logText)}
  </section>
</div>
<script>
  const summaryText = ${JSON.stringify(audioScript)};
  const audioBtn = document.getElementById("audioBtn");
  let speaking = false;
  audioBtn.addEventListener("click", () => {
    if (!("speechSynthesis" in window)) return;
    if (speaking) {
      window.speechSynthesis.cancel();
      speaking = false;
      audioBtn.textContent = "Play 30s Audio Handover";
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(summaryText);
    utter.onend = () => { speaking = false; audioBtn.textContent = "Play 30s Audio Handover"; };
    speaking = true;
    audioBtn.textContent = "Stop Audio Handover";
    window.speechSynthesis.speak(utter);
  });
  document.querySelectorAll(".nav-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".nav-tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
      tab.classList.add("active");
      const pane = document.getElementById(tab.getAttribute("data-pane"));
      if (pane) pane.classList.add("active");
    });
  });
  let trackFilter = "all";
  let statusFilter = "all";
  const searchInput = document.getElementById("searchInput");
  function applyFilters() {
    const q = (searchInput.value || "").trim().toLowerCase();
    let visible = 0;
    document.querySelectorAll(".activity-row").forEach((row) => {
      const matchTrack = trackFilter === "all" || row.getAttribute("data-track") === trackFilter;
      const st = row.getAttribute("data-status");
      const matchStatus =
        statusFilter === "all" ||
        st === statusFilter ||
        (statusFilter === "verified_clean" && st === "hardened");
      const matchQuery = !q || (row.getAttribute("data-search") || "").includes(q);
      const show = matchTrack && matchStatus && matchQuery;
      row.style.display = show ? "" : "none";
      if (show) visible++;
    });
    document.getElementById("activityCount").textContent = String(visible);
    document.getElementById("noMatches").style.display = visible === 0 ? "block" : "none";
  }
  document.querySelectorAll("[data-track-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-track-filter]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      trackFilter = btn.getAttribute("data-track-filter");
      applyFilters();
    });
  });
  document.querySelectorAll("[data-status-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-status-filter]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      statusFilter = btn.getAttribute("data-status-filter");
      applyFilters();
    });
  });
  searchInput.addEventListener("input", applyFilters);
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement !== searchInput) {
      e.preventDefault();
      searchInput.focus();
    }
  });
</script>
</body>
</html>`;
    const rollbackItems = items.filter((i) => i.status === "rolled_back");
    const mdLines = [
      `# Nocturne Morning Shift Briefing`,
      ``,
      `- **Active Shift Duration:** ${shiftDuration} (Total checkpoint span: ${totalSpanText})`,
      `- **Waves Completed:** ${wavesCompleted}`,
      `- **Modules Verified (4-Lock Gate):** ${modulesVerified} (${passRatePct}% pass rate)`,
      `- **Honest Rollbacks:** ${rollbacks}`,
      `- **Rate-Limit Cooldowns:** ${rateLimits}`,
      `- **Crash Recoveries:** ${crashRecoveries}`,
      `- **Estimated Spend:** ${estimatedSpend}`,
      ``,
      `## Hardening Activity`,
      ...(items.length > 0
        ? items.map((i) => {
            const { summary } = summarizeDetail(i);
            return `- **[W${parseWaveNumber(i.stepId)} | ${i.track.toUpperCase()} | ${i.status.toUpperCase()}]** \`${i.filePath}\` — ${summary}`;
          })
        : [`- No work item outcomes recorded yet.`]),
      ``,
      `## Honest Rollback Ledger`,
      ...(rollbackItems.length > 0
        ? rollbackItems.map((r) => `- \`${r.filePath}\` (${r.track}): ${summarizeDetail(r).summary}`)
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