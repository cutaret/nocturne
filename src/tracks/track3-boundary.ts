import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join as joinPath } from "node:path";
import { join } from "node:path";

export interface MutantFinding {
  filePath: string;
  originalSnippet: string;
  mutatedSnippet: string;
  mutationType: string;
  survived: boolean;
}

export class Track3Boundary {
  private baseRepoPath: string;

  constructor(baseRepoPath: string) {
    this.baseRepoPath = baseRepoPath;
  }

  public hardenFile(filePath: string, maxMutantsPerFile: number = 5): MutantFinding[] {
    const fullPath = join(this.baseRepoPath, filePath);
    let originalContent: string;
    try {
      originalContent = readFileSync(fullPath, "utf-8");
    } catch {
      return [];
    }

    const mutations = this.generateMutations(originalContent);
    const findings: MutantFinding[] = [];
    let tried = 0;

    for (const mut of mutations) {
      if (tried >= maxMutantsPerFile) break;
      tried++;

      // Apply mutation
      const mutatedContent = originalContent.replace(mut.originalSnippet, mut.mutatedSnippet);
      if (mutatedContent === originalContent) continue;

      try {
        writeFileSync(fullPath, mutatedContent, "utf-8");
        // Run vitest related on file
        let survived = false;
        try {
          execFileSync(process.execPath, [joinPath(this.baseRepoPath, "node_modules", "vitest", "vitest.mjs"), "related", "--run", filePath], { cwd: this.baseRepoPath, stdio: "pipe", timeout: 30000 });
          survived = true; // Tests still passed -> surviving mutant!
        } catch {
          survived = false; // Tests failed -> mutant killed successfully by existing tests
        }

        findings.push({
          filePath,
          originalSnippet: mut.originalSnippet,
          mutatedSnippet: mut.mutatedSnippet,
          mutationType: mut.type,
          survived,
        });
      } finally {
        // Restore original content
        writeFileSync(fullPath, originalContent, "utf-8");
      }
    }

    return findings;
  }

  private generateMutations(content: string): Array<{ type: string; originalSnippet: string; mutatedSnippet: string }> {
    const mutations: Array<{ type: string; originalSnippet: string; mutatedSnippet: string }> = [];

    // Boundary mutations: < <-> <=, > <-> >=, === <-> !==
    const boundaryPairs = [
      { orig: " <= ", mut: " < " },
      { orig: " < ", mut: " <= " },
      { orig: " >= ", mut: " > " },
      { orig: " > ", mut: " >= " },
      { orig: " === ", mut: " !== " },
      { orig: " !== ", mut: " === " },
    ];

    for (const pair of boundaryPairs) {
      if (content.includes(pair.orig)) {
        mutations.push({
          type: "boundary",
          originalSnippet: pair.orig,
          mutatedSnippet: pair.mut,
        });
      }
    }

    // Guard negation / boolean mutations
    if (content.includes(" && ")) {
      mutations.push({
        type: "logical",
        originalSnippet: " && ",
        mutatedSnippet: " || ",
      });
    }

    return mutations;
  }
}
