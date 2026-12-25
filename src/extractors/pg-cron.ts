import type { CronJobEntry, Extractor } from '../types.js';

const PG_CRON_INTERVAL_RE = /^\d+\s+seconds?$/i;

interface SqlStringArg {
  value: string;
  line: number;
}

/**
 * Mask SQL `--` line comments and `/* ... *\/` block comments with spaces while
 * preserving newlines so 1-indexed line numbers stay exact.
 */
function stripSqlCommentsPreservingLines(content: string): string {
  let out = '';
  let i = 0;
  let inSingleQuote = false;
  let dollarTag: string | null = null;

  while (i < content.length) {
    const ch = content[i]!;
    const next = content[i + 1];

    if (dollarTag) {
      if (content.startsWith(dollarTag, i)) {
        out += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
      } else {
        out += ch;
        i++;
      }
      continue;
    }

    if (inSingleQuote) {
      out += ch;
      if (ch === "'" && next === "'") {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = false;
      }
      i++;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '$') {
      const tagMatch = /^\$[A-Za-z0-9_]*\$/.exec(content.slice(i));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        out += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }

    // Line comment --
    if (ch === '-' && next === '-') {
      while (i < content.length && content[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < content.length && !(content[i] === '*' && content[i + 1] === '/')) {
        out += content[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < content.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/**
 * Parse top-level comma-separated arguments starting right after `(` until the matching `)`.
 * Extracts single-quoted string literals with their 1-indexed line number.
 */
function parseCallStringArgs(
  text: string,
  openParenOffset: number,
): Array<SqlStringArg | null> {
  const args: Array<SqlStringArg | null> = [];
  let i = openParenOffset + 1;
  let depth = 1;
  let argStart = i;

  const finalizeArg = (start: number, end: number): SqlStringArg | null => {
    const slice = text.slice(start, end);
    const trimmed = slice.trim();
    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
      const inner = trimmed.slice(1, -1).replace(/''/g, "'");
      const firstQuoteOffset = start + slice.indexOf("'");
      return { value: inner, line: lineNumberAt(text, firstQuoteOffset) };
    }
    return null;
  };

  let inSingleQuote = false;
  let dollarTag: string | null = null;

  while (i < text.length && depth > 0) {
    const ch = text[i]!;
    const next = text[i + 1];

    if (dollarTag) {
      if (text.startsWith(dollarTag, i)) {
        i += dollarTag.length;
        dollarTag = null;
      } else {
        i++;
      }
      continue;
    }

    if (inSingleQuote) {
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = false;
      }
      i++;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      i++;
      continue;
    }

    if (ch === '$') {
      const tagMatch = /^\$[A-Za-z0-9_]*\$/.exec(text.slice(i));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        args.push(finalizeArg(argStart, i));
        break;
      }
    } else if (ch === ',' && depth === 1) {
      args.push(finalizeArg(argStart, i));
      argStart = i + 1;
    }
    i++;
  }

  return args;
}

/**
 * PostgreSQL / Supabase `pg_cron` SQL migration extractor.
 * Detects `cron.schedule(...)` (2-arg and 3-arg) and `cron.schedule_in_database(...)`.
 */
export const pgCronExtractor: Extractor = {
  id: 'pg-cron',
  name: 'PostgreSQL pg_cron',

  matches(relativePath: string): boolean {
    return /\.sql$/i.test(relativePath);
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    if (!/\bcron\.schedule(?:_in_database)?\s*\(/i.test(content)) {
      return [];
    }

    const masked = stripSqlCommentsPreservingLines(content);
    const callRe = /\bcron\.(schedule_in_database|schedule)\s*\(/gi;
    const jobs: CronJobEntry[] = [];

    let match: RegExpExecArray | null;
    while ((match = callRe.exec(masked)) !== null) {
      const fnName = match[1]!.toLowerCase();
      const openParenOffset = match.index + match[0].length - 1;
      const args = parseCallStringArgs(masked, openParenOffset);

      let jobName: string | undefined;
      let scheduleArg: SqlStringArg | null = null;

      if (fnName === 'schedule_in_database') {
        // cron.schedule_in_database(job_name, schedule, command, database, ...)
        jobName = args[0]?.value;
        scheduleArg = args[1] ?? null;
      } else if (args.length >= 3) {
        // cron.schedule(job_name, schedule, command)
        jobName = args[0]?.value;
        scheduleArg = args[1] ?? null;
      } else if (args.length === 2) {
        // cron.schedule(schedule, command)
        scheduleArg = args[0] ?? null;
      }

      if (!scheduleArg) continue;
      const expr = scheduleArg.value.trim();
      if (!expr) continue;

      // pg_cron 1.5+ supports native sub-minute intervals like '30 seconds'
      if (PG_CRON_INTERVAL_RE.test(expr)) continue;

      jobs.push({
        expression: expr,
        platform: 'pg-cron',
        file: relativePath,
        line: scheduleArg.line,
        jobName,
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      });
    }

    return jobs;
  },
};
