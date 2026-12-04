import { execFileSync } from "node:child_process";
import { parseSourceFile } from "../parsers/source-parser.js";

/**
 * @zettly-code ZC-ZETTLY-CODE-DIFF-001
 * @purpose Extract changed 1-based line numbers for a file from git diff (-U0) so the gate can pinpoint which functions/methods were actually modified.
 */
export function extractModifiedLineNumbers(resolvedRoot, relPath) {
  const candidates = [
    ["diff", "-U0", "HEAD", "--", relPath],
    ["diff", "--cached", "-U0", "--", relPath],
  ];
  let diffText = "";
  for (const args of candidates) {
    try {
      const out = execFileSync("git", ["-C", resolvedRoot, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (out && out.trim()) {
        diffText = out;
        break;
      }
    } catch {
      // Not a git repo or HEAD missing; skip diff-hunk narrowing
    }
  }
  if (!diffText) return [];

  const lines = new Set();
  const hunkRe = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;
  let m;
  while ((m = hunkRe.exec(diffText)) !== null) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < Math.max(count, 1); i++) {
      lines.add(start + i);
    }
  }
  return Array.from(lines);
}

/**
 * @zettly-code ZC-ZETTLY-CODE-FN-CHECK-001
 * @purpose Identify modified functions/methods in a source file that lack their own function-level @zettly-code annotation (preventing class-level annotations from masking undocumented method edits).
 */
export function findUncoveredModifiedFunctions({
  resolvedRoot,
  relPath,
  content,
  fileAnnotations,
  isBugFixTask = false,
}) {
  const modifiedLines = extractModifiedLineNumbers(resolvedRoot, relPath);
  if (modifiedLines.length === 0) return [];

  const parsedSource = parseSourceFile({ relPath, content });
  const callables = (parsedSource.entities || [])
    .filter((e) => e.kind === "function" || e.kind === "method")
    .sort((a, b) => a.line - b.line);

  if (callables.length === 0) return [];

  const totalLines = String(content || "").split(/\r?\n/).length;
  const uncovered = [];

  for (let i = 0; i < callables.length; i++) {
    const fn = callables[i];
    const shortName = fn.name.includes(".") ? fn.name.split(".").pop() : fn.name;
    const startLine = fn.line;
    const endLine = i + 1 < callables.length ? callables[i + 1].line - 1 : totalLines;
    const touched = modifiedLines.some((ln) => ln >= startLine && ln <= endLine);
    if (!touched) continue;

    const matchingAnn = (fileAnnotations || []).find((a) => {
      const symbolMatches = a.attached_symbol === fn.name || a.attached_symbol === shortName;
      const unattachedLineMatches =
        !a.attached_symbol &&
        typeof a.end_line === "number" &&
        a.end_line < startLine &&
        startLine - a.end_line <= 2;
      if (!symbolMatches && !unattachedLineMatches) return false;
      if (isBugFixTask) {
        return Boolean(
          a.id &&
            a.purpose &&
            a.bugFixes &&
            a.bugFixes.length > 0 &&
            (a.rootCause || a.hypothesis) &&
            a.fix
        );
      }
      return Boolean(a.id && a.purpose);
    });

    if (!matchingAnn) {
      uncovered.push({ name: shortName, fullName: fn.name, kind: fn.kind, line: startLine });
    }
  }

  return uncovered;
}
