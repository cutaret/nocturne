import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";

export interface DuplicationFinding {
  filePathA: string;
  lineStartA: number;
  lineEndA: number;
  filePathB: string;
  lineStartB: number;
  lineEndB: number;
  blockHash: string;
  similarity: number;
}

export class Track2Dedup {
  private baseRepoPath: string;

  constructor(baseRepoPath: string) {
    this.baseRepoPath = baseRepoPath;
  }

  public detectDuplications(targetFiles?: string[]): DuplicationFinding[] {
    const files = targetFiles || this.findAllTsJsFiles(this.baseRepoPath);
    const blockMap = new Map<string, Array<{ filePath: string; startLine: number; endLine: number; normalizedContent: string }>>();

    for (const file of files) {
      try {
        const fullPath = join(this.baseRepoPath, file);
        const content = readFileSync(fullPath, "utf-8");
        const blocks = this.extractCodeBlocks(content);

        for (const block of blocks) {
          if (block.normalizedContent.length < 30) continue; // Skip tiny blocks
          const hash = createHash("sha256").update(block.normalizedContent).digest("hex");

          if (!blockMap.has(hash)) {
            blockMap.set(hash, []);
          }
          blockMap.get(hash)!.push({
            filePath: file,
            startLine: block.startLine,
            endLine: block.endLine,
            normalizedContent: block.normalizedContent,
          });
        }
      } catch {}
    }

    const findings: DuplicationFinding[] = [];
    for (const [hash, occurrences] of blockMap.entries()) {
      if (occurrences.length > 1) {
        // Compare pairs of occurrences
        for (let i = 0; i < occurrences.length; i++) {
          for (let j = i + 1; j < occurrences.length; j++) {
            const a = occurrences[i];
            const b = occurrences[j];
            // Avoid same file overlapping or identical exact ranges unless distinct
            if (a.filePath === b.filePath && Math.abs(a.startLine - b.startLine) < 5) continue;

            findings.push({
              filePathA: a.filePath,
              lineStartA: a.startLine,
              lineEndA: a.endLine,
              filePathB: b.filePath,
              lineStartB: b.startLine,
              lineEndB: b.endLine,
              blockHash: hash,
              similarity: 1.0,
            });
          }
        }
      }
    }

    return findings;
  }

  private findAllTsJsFiles(dir: string, base: string = dir): string[] {
    let results: string[] = [];
    try {
      const list = readdirSync(dir);
      for (const file of list) {
        if (file === "node_modules" || file === ".nocturne" || file === "dist" || file === ".git") continue;
        const full = join(dir, file);
        const stat = statSync(full);
        if (stat.isDirectory()) {
          results = results.concat(this.findAllTsJsFiles(full, base));
        } else if (file.endsWith(".ts") || file.endsWith(".js")) {
          results.push(relative(base, full));
        }
      }
    } catch {}
    return results;
  }

  private extractCodeBlocks(content: string): Array<{ startLine: number; endLine: number; normalizedContent: string }> {
    const lines = content.split("\n");
    const blocks: Array<{ startLine: number; endLine: number; normalizedContent: string }> = [];
    const windowSize = 10; // Sliding statement window of 10 lines

    if (lines.length < windowSize) {
      const norm = this.normalizeText(content);
      if (norm) {
        blocks.push({ startLine: 1, endLine: lines.length, normalizedContent: norm });
      }
      return blocks;
    }

    for (let i = 0; i <= lines.length - windowSize; i++) {
      const windowLines = lines.slice(i, i + windowSize);
      const normalizedContent = this.normalizeText(windowLines.join("\n"));
      if (normalizedContent) {
        blocks.push({
          startLine: i + 1,
          endLine: i + windowSize,
          normalizedContent,
        });
      }
    }

    return blocks;
  }

  private normalizeText(text: string): string {
    return text
      .replace(/\/\/.*/g, "") // remove line comments
      .replace(/\/\*[\s\S]*?\*\//g, "") // remove block comments
      .replace(/\s+/g, " ") // collapse whitespace
      .trim();
  }
}
