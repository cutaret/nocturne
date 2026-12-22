import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WorkItem } from "../types/schemas.ts";

export interface ScoutOptions {
  projectKey?: string;
  sonarToken?: string;
  sonarHostUrl?: string;
  dryRun?: boolean;
  baseRepoPath?: string;
}

export class SonarQubeClient {
  private projectKey: string;
  private token?: string;
  private hostUrl: string;

  constructor(options: ScoutOptions = {}) {
    this.projectKey = options.projectKey || process.env.SONAR_PROJECT_KEY || "cutaret_nocturne";
    this.token = options.sonarToken || process.env.SONAR_TOKEN;
    this.hostUrl = options.sonarHostUrl || process.env.SONAR_HOST_URL || "https://sonarcloud.io";
  }

  public async fetchIssues(): Promise<any[]> {
    if (!this.token) {
      return [];
    }
    try {
      const url = `${this.hostUrl}/api/issues/search?componentKeys=${this.projectKey}&types=BUG,VULNERABILITY,CODE_SMELL&ps=100`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Basic ${Buffer.from(this.token + ":").toString("base64")}`,
        },
      });
      if (!res.ok) return [];
      const data: any = await res.json();
      return data.issues || [];
    } catch {
      return [];
    }
  }

  public async fetchMeasures(): Promise<any[]> {
    if (!this.token) {
      return [];
    }
    try {
      const url = `${this.hostUrl}/api/measures/component_tree?component=${this.projectKey}&metricKeys=cognitive_complexity,coverage,duplicated_lines_density&ps=100`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Basic ${Buffer.from(this.token + ":").toString("base64")}`,
        },
      });
      if (!res.ok) return [];
      const data: any = await res.json();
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
      const output = execSync("git status --porcelain", { cwd: this.baseRepoPath, encoding: "utf-8" });
      const lines = output.split("\n").filter(Boolean);
      return lines.map(l => l.slice(3).trim());
    } catch {
      return [];
    }
  }

  public getRecentChurn(filePath: string): number {
    try {
      const output = execSync(`git log --oneline -n 20 -- "${filePath}"`, { cwd: this.baseRepoPath, encoding: "utf-8" });
      const count = output.split("\n").filter(Boolean).length;
      return Math.max(1, count);
    } catch {
      return 1;
    }
  }

  public scoutWorkItems(options: ScoutOptions = {}): WorkItem[] {
    const changed = this.getChangedFiles();
    const files = changed.length > 0 ? changed : ["src/index.ts", "src/cli.ts", "src/orchestrator/checkpoint-store.ts"];
    
    const items: WorkItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const churn = this.getRecentChurn(file);
      const complexity = 5 + churn; // heuristic score
      
      let track: "sonar" | "dedup" | "boundary" = "sonar";
      if (i % 3 === 1) track = "dedup";
      if (i % 3 === 2) track = "boundary";

      items.push({
        id: `item-${i + 1}-${file.replace(/[/\\.]/g, "-")}`,
        title: `Hardening ${file} (track: ${track}, churn: ${churn})`,
        track,
        status: "pending",
        filePath: file,
        diffRef: "HEAD",
      });
    }

    return items;
  }
}
