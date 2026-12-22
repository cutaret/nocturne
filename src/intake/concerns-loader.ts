import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export class ConcernsLoader {
  private baseRepoPath: string;

  constructor(baseRepoPath: string) {
    this.baseRepoPath = baseRepoPath;
  }

  public loadConcerns(): string[] {
    const concernsPath = join(this.baseRepoPath, ".nocturne", "concerns.md");
    if (!existsSync(concernsPath)) {
      return [];
    }

    try {
      const content = readFileSync(concernsPath, "utf-8");
      const lines = content.split("\n");
      const concerns: string[] = [];

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) {
          // Remove bullet points if present
          const cleaned = trimmed.replace(/^[-*•]\s+/, "");
          if (cleaned) {
            concerns.push(cleaned);
          }
        }
      }

      return concerns;
    } catch {
      return [];
    }
  }
}
