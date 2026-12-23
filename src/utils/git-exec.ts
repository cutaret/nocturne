import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
const KNOWN_GIT_PATHS =
  process.platform === "win32"
    ? [
        "C:\\Program Files\\Git\\cmd\\git.exe",
        "C:\\Program Files\\Git\\bin\\git.exe",
        "C:\\Program Files (x86)\\Git\\cmd\\git.exe",
      ]
    : ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];
let cachedGitBin: string | null = null;
export function resolveGitBin(): string {
  if (cachedGitBin) return cachedGitBin;
  if (process.env.GIT_BIN && existsSync(process.env.GIT_BIN)) {
    cachedGitBin = process.env.GIT_BIN;
    return cachedGitBin;
  }
  for (const candidate of KNOWN_GIT_PATHS) {
    if (existsSync(candidate)) {
      cachedGitBin = candidate;
      return cachedGitBin;
    }
  }
  const exeName = process.platform === "win32" ? "git.exe" : "git";
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const full = join(dir, exeName);
    if (existsSync(full)) {
      cachedGitBin = full;
      return cachedGitBin;
    }
  }
  cachedGitBin = process.platform === "win32" ? "C:\\Program Files\\Git\\cmd\\git.exe" : "/usr/bin/git";
  return cachedGitBin;
}
export function execGit(
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
  timeoutMs = 30000
): string {
  return execFileSync(resolveGitBin(), args, {
    cwd,
    env: env || process.env,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
  });
}