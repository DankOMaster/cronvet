import type { CronJobEntry } from './types.js';

const DIRECTIVE_RE =
  /(?:#|\/\/|--|\/\*)\s*cronvet-ignore(?:-next-line)?(?:\s*:\s*|\s+|$)([^\r\n]*)/i;

const COMMENT_ONLY_LINE_RE = /^\s*(?:#|\/\/|--|\/\*.*\*\/)\s*/;

const RULE_TOKEN_RE = /^(?:\*|all|CV\d+|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)$/i;

/**
 * Parse a single comment line for a `cronvet-ignore` directive.
 *
 * Examples:
 * - `# cronvet-ignore` -> `['*']`
 * - `# cronvet-ignore CV005, CV006` -> `['CV005', 'CV006']`
 * - `// cronvet-ignore platform-limits -- intentional top-of-hour` -> `['PLATFORM-LIMITS']`
 * - `-- cronvet-ignore CV004` -> `['CV004']`
 */
export function parseIgnoreComment(line: string): string[] | null {
  const match = DIRECTIVE_RE.exec(line);
  if (!match) return null;

  let tail = (match[1] ?? '').trim();
  // Strip closing block-comment delimiter or `-- reason` explanation
  const blockEnd = tail.indexOf('*/');
  if (blockEnd !== -1) {
    tail = tail.slice(0, blockEnd).trim();
  }
  const reasonIdx = tail.indexOf('--');
  if (reasonIdx !== -1) {
    tail = tail.slice(0, reasonIdx).trim();
  }

  if (!tail) {
    return ['*'];
  }

  const rawTokens = tail.split(/[\s,]+/).filter(Boolean);
  const rules: string[] = [];

  for (const token of rawTokens) {
    if (!RULE_TOKEN_RE.test(token)) {
      // Stop parsing once free-form prose begins
      break;
    }
    const upper = token.toUpperCase();
    if (upper === '*' || upper === 'ALL') {
      return ['*'];
    }
    rules.push(upper);
  }

  return rules.length > 0 ? rules : ['*'];
}

/**
 * Inspect the job's own line and any contiguous comment-only lines immediately above it
 * for `cronvet-ignore` directives.
 */
export function getInlineIgnoredRules(
  lines: readonly string[],
  lineNumber: number,
): string[] | undefined {
  const idx = lineNumber - 1;
  if (idx < 0 || idx >= lines.length) return undefined;

  const collected = new Set<string>();

  const sameLine = parseIgnoreComment(lines[idx]!);
  if (sameLine) {
    for (const r of sameLine) collected.add(r);
  }

  // Walk upward through contiguous comment-only lines immediately preceding the schedule
  for (let i = idx - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!COMMENT_ONLY_LINE_RE.test(line)) break;
    const prevRules = parseIgnoreComment(line);
    if (prevRules) {
      for (const r of prevRules) collected.add(r);
    }
  }

  if (collected.size === 0) return undefined;
  if (collected.has('*')) return ['*'];
  return Array.from(collected);
}

/**
 * Attach inline `cronvet-ignore` directives from `content` onto extracted jobs.
 */
export function applyInlineSuppressions(
  content: string,
  jobs: CronJobEntry[],
): CronJobEntry[] {
  if (jobs.length === 0) return jobs;
  const lines = content.split(/\r?\n/);

  return jobs.map((job) => {
    const inline = getInlineIgnoredRules(lines, job.line);
    if (!inline) return job;
    const merged = new Set<string>([
      ...(job.ignoredRules ?? []).map((r) => r.toUpperCase()),
      ...inline,
    ]);
    return {
      ...job,
      ignoredRules: merged.has('*') ? ['*'] : Array.from(merged),
    };
  });
}
