import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { WorkItem } from "../types/schemas.js";
import { execGit } from "../utils/git-exec.js";
export interface ScoutOptions {
  projectKey?: string;
  sonarToken?: string;
  sonarHostUrl?: string;
  dryRun?: boolean;
  baseRepoPath?: string;
}
export interface SonarIssue {
  key?: string;
  rule?: string;
  severity?: string;
  component?: string;
  message?: string;
  type?: string;
  line?: number;
}
export class SonarQubeClient {
  private projectKey: string;
  private token?: string;
  private hostUrl: string;
  constructor(options: ScoutOptions = {}) {
    this.projectKey = options.projectKey || process.env.SONAR_PROJECT_KEY || "cutaret_nocturne";
    this.token = options.sonarToken || process.env.SONAR_TOKEN;
    this.hostUrl = (options.sonarHostUrl || process.env.SONAR_HOST_URL || "https://sonarcloud.io").replace(/\/$/, "");
  }
  public async fetchIssues(): Promise<SonarIssue[]> {
    if (!this.token) return [];
    try {
      const url = `${this.hostUrl}/api/issues/search?componentKeys=${encodeURIComponent(this.projectKey)}&types=BUG,VULNERABILITY,CODE_SMELL&statuses=OPEN,CONFIRMED,REOPENED&ps=100`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.token}:`).toString("base64")}`,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { issues?: SonarIssue[] };
      return data.issues || [];
    } catch {
      return [];
    }
  }
  public async fetchMeasures(): Promise<unknown[]> {
    if (!this.token) return [];
    try {
      const url = `${this.hostUrl}/api/measures/component_tree?component=${encodeURIComponent(this.projectKey)}&metricKeys=cognitive_complexity,coverage,duplicated_lines_density&ps=100`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.token}:`).toString("base64")}`,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { components?: unknown[] };
      return data.components || [];
    } catch {
      return [];
    }
  }
}
export class GitDiffScout {
  private baseRepoPath: string;
  constructor(baseRepoPath = process.cwd()) {
    this.baseRepoPath = resolve(baseRepoPath);
  }
  public getChangedFiles(): string[] {
    try {
      const output = execGit(["status", "--porcelain"], this.baseRepoPath);
      return output
        .split("\n")
        .filter(Boolean)
        .map((l) => l.slice(3).trim().replace(/\\/g, "/"));
    } catch {
      return [];
    }
  }
  public getRecentChurn(filePath: string): number {
    try {
      const output = execGit(["log", "--oneline", "-n", "20", "--", filePath], this.baseRepoPath);
      return Math.max(1, output.split("\n").filter(Boolean).length);
    } catch {
      return 1;
    }
  }
  private discoverSrcFiles(): string[] {
    try {
      const srcDir = resolve(this.baseRepoPath, "src");
      if (!existsSync(srcDir)) return [];
      const results: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const resPath = join(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name !== "node_modules" && entry.name !== ".nocturne") {
              walk(resPath);
            }
          } else if (entry.isFile() && resPath.endsWith(".ts") && !resPath.endsWith(".d.ts")) {
            const rel = relative(this.baseRepoPath, resPath).replace(/\\/g, "/");
            if (!rel.includes("test")) results.push(rel);
          }
        }
      };
      walk(srcDir);
      return results;
    } catch {
      return [];
    }
  }
  public scoutWorkItems(_options: ScoutOptions = {}): WorkItem[] {
    const changed = this.getChangedFiles().filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"));
    const discovered = this.discoverSrcFiles();
    const mergedFilesSet = new Set<string>([...changed, ...discovered]);
    if (mergedFilesSet.size === 0) {
      mergedFilesSet.add("src/cli.ts");
    }
    const files = Array.from(mergedFilesSet);
    return files.map((file, i) => {
      const churn = this.getRecentChurn(file);
      let track: "sonar" | "dedup" | "boundary" = "sonar";
      if (i % 3 === 1) track = "dedup";
      if (i % 3 === 2) track = "boundary";
      return {
        id: `item-${i + 1}-${file.replace(/[/\\.]/g, "-")}`,
        title: `Hardening ${file} (track: ${track}, churn: ${churn})`,
        track,
        status: "pending",
        filePath: file,
        diffRef: "HEAD",
      };
    });
  }
  public async scoutWorkItemsAsync(options: ScoutOptions = {}): Promise<WorkItem[]> {
    const baseItems = this.scoutWorkItems(options);
    if (options.dryRun) return baseItems;
    const sonarClient = new SonarQubeClient(options);
    const issues = await sonarClient.fetchIssues();
    if (issues.length === 0) return baseItems;
    const issuesByFile = new Map<string, SonarIssue[]>();
    for (const issue of issues) {
      const comp = issue.component || "";
      const relFile = comp.includes(":") ? comp.split(":").slice(1).join(":") : comp;
      if (!relFile.endsWith(".ts")) continue;
      const list = issuesByFile.get(relFile) || [];
      list.push(issue);
      issuesByFile.set(relFile, list);
    }
    const enriched = baseItems.map((item) => {
      const fileIssues = issuesByFile.get(item.filePath);
      if (!fileIssues || fileIssues.length === 0) return item;
      const summary = fileIssues
        .slice(0, 3)
        .map((iss) => `[${iss.rule || iss.type || "SONAR"}] ${iss.message || ""}`.trim())
        .join("; ");
      return {
        ...item,
        track: "sonar" as const,
        title: `SonarQube (${fileIssues.length} issues) on ${item.filePath}: ${summary}`,
      };
    });
    enriched.sort((a, b) => {
      const aCount = issuesByFile.get(a.filePath)?.length || 0;
      const bCount = issuesByFile.get(b.filePath)?.length || 0;
      return bCount - aCount;
    });
    return enriched;
  }
}