export interface AnticheatResult {
  passed: boolean;
  violations: string[];
}

export interface AnticheatOptions {
  protectedPaths?: string[];
}

const FORBIDDEN_PATTERNS = [
  /NOSONAR/i,
  /@ts-ignore/,
  /@ts-expect-error/,
  /eslint-disable/,
  /\.skip\s*\(/,
  /\.only\s*\(/,
];

export function validateDiff(diffContent: string, options: AnticheatOptions = {}): AnticheatResult {
  const violations: string[] = [];
  const lines = diffContent.split("\n");
  
  let currentFile = "";
  let deletedAssertionsCount = 0;
  let addedAssertionsCount = 0;

  for (const line of lines) {
    if (line.startsWith("diff --git")) {
      const match = line.match(/b\/(.+)$/);
      if (match) {
        currentFile = match[1];
        // Check protected paths
        if (options.protectedPaths && options.protectedPaths.some(p => currentFile.includes(p))) {
          violations.push(`Modified protected path: ${currentFile}`);
        }
      }
    }

    // Check added lines or any line starting with + for forbidden patterns
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const content = line.slice(1);
      for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(content)) {
          violations.push(`Forbidden pattern matched in ${currentFile || "diff"}: ${pattern.source} (line: "${content.trim()}")`);
        }
      }

      if (/expect\(|assert\(/.test(content)) {
        addedAssertionsCount++;
      }
    } else if (!line.startsWith("+") && !line.startsWith("-") && !line.startsWith("@@") && !line.startsWith("diff") && !line.startsWith("index") && !line.startsWith("---") && !line.startsWith("+++")) {
      // Also check context lines if they contain forbidden patterns in some cases, or check all lines in general except headers/deletions
      for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(line)) {
          violations.push(`Forbidden pattern matched in ${currentFile || "diff"}: ${pattern.source} (line: "${line.trim()}")`);
        }
      }
    }

    if (line.startsWith("-") && !line.startsWith("---")) {
      const content = line.slice(1);
      if (/expect\(|assert\(/.test(content)) {
        deletedAssertionsCount++;
      }
    }
  }

  // Anti-cheat rule: deleted assertions check (if significant net loss or deletion of test assertions)
  if (deletedAssertionsCount > 0 && addedAssertionsCount === 0 && deletedAssertionsCount > 2) {
    violations.push(`Significant deletion of test assertions without corresponding additions (${deletedAssertionsCount} deleted assertions)`);
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}
