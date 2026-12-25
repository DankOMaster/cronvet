import type { CronJobEntry, Extractor } from '../types.js';

/**
 * Strip TOML `#` comments outside of double-quoted or single-quoted strings.
 */
function stripTomlComment(line: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote === '"') {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
    } else if (quote === "'") {
      out += ch;
      if (ch === "'") {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === '#') {
      break;
    } else {
      out += ch;
    }
  }

  return out;
}

const FUNCTION_SECTION_RE =
  /^functions\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*$/;
const SCHEDULE_ASSIGN_RE = /^schedule\s*=\s*(?:"([^"]*)"|'([^']*)')\s*$/;
const DOTTED_UNDER_FUNCTIONS_RE =
  /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\.\s*schedule\s*=\s*(?:"([^"]*)"|'([^']*)')\s*$/;
const TOP_LEVEL_DOTTED_RE =
  /^functions\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\.\s*schedule\s*=\s*(?:"([^"]*)"|'([^']*)')\s*$/;
const INLINE_TABLE_UNDER_FUNCTIONS_RE =
  /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=\s*\{(.*)\}\s*$/;
const INLINE_SCHEDULE_RE = /\bschedule\s*=\s*(?:"([^"]*)"|'([^']*)')/;

/**
 * Extracts Netlify Scheduled Functions schedules from `netlify.toml`.
 *
 * Supports:
 * - `[functions."daily-digest"]` / `[functions.daily_digest]` with `schedule = "..."`
 * - `[functions]` with `"daily-digest".schedule = "..."` or `daily_digest = { schedule = "..." }`
 * - Top-level `functions."daily-digest".schedule = "..."`
 *
 * Netlify Scheduled Functions run in UTC and support standard 5-field POSIX cron
 * as well as `@hourly`, `@daily`, `@weekly`, `@monthly`, and `@yearly` aliases.
 */
export const netlifyExtractor: Extractor = {
  id: 'netlify',
  name: 'Netlify Scheduled Functions',

  matches(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    return /(^|\/)netlify\.toml$/i.test(normalized);
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    const lines = content.split(/\r?\n/);
    const entries: CronJobEntry[] = [];

    // Section state:
    // - `currentSection === ''`: top-level (before any table header)
    // - `currentFunction !== null`: inside `[functions.<name>]`
    // - `inFunctionsTable === true`: inside `[functions]`
    let currentSection = '';
    let currentFunction: string | null = null;
    let inFunctionsTable = false;

    const pushEntry = (expression: string, line: number, jobName: string): void => {
      entries.push({
        expression: expression.trim(),
        platform: 'netlify',
        file: relativePath,
        line,
        jobName,
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      });
    };

    for (let i = 0; i < lines.length; i++) {
      const clean = stripTomlComment(lines[i]!).trim();
      if (!clean) continue;

      // Array-of-tables header `[[...]]` resets function context
      if (clean.startsWith('[[')) {
        currentSection = clean;
        currentFunction = null;
        inFunctionsTable = false;
        continue;
      }

      // Standard table header `[...]`
      if (clean.startsWith('[') && clean.endsWith(']')) {
        const header = clean.slice(1, -1).trim();
        currentSection = header;
        const fnMatch = FUNCTION_SECTION_RE.exec(header);
        if (fnMatch) {
          currentFunction = fnMatch[1] ?? fnMatch[2] ?? fnMatch[3] ?? null;
          inFunctionsTable = false;
        } else if (header === 'functions') {
          currentFunction = null;
          inFunctionsTable = true;
        } else {
          currentFunction = null;
          inFunctionsTable = false;
        }
        continue;
      }

      if (currentFunction) {
        const schedMatch = SCHEDULE_ASSIGN_RE.exec(clean);
        if (schedMatch) {
          const expr = schedMatch[1] ?? schedMatch[2] ?? '';
          pushEntry(expr, i + 1, currentFunction);
        }
        continue;
      }

      if (inFunctionsTable) {
        const dottedMatch = DOTTED_UNDER_FUNCTIONS_RE.exec(clean);
        if (dottedMatch) {
          const fnName = dottedMatch[1] ?? dottedMatch[2] ?? dottedMatch[3] ?? '';
          const expr = dottedMatch[4] ?? dottedMatch[5] ?? '';
          pushEntry(expr, i + 1, fnName);
          continue;
        }

        const inlineMatch = INLINE_TABLE_UNDER_FUNCTIONS_RE.exec(clean);
        if (inlineMatch) {
          const fnName = inlineMatch[1] ?? inlineMatch[2] ?? inlineMatch[3] ?? '';
          const body = inlineMatch[4] ?? '';
          const schedMatch = INLINE_SCHEDULE_RE.exec(body);
          if (schedMatch) {
            const expr = schedMatch[1] ?? schedMatch[2] ?? '';
            pushEntry(expr, i + 1, fnName);
          }
        }
        continue;
      }

      if (currentSection === '') {
        const topMatch = TOP_LEVEL_DOTTED_RE.exec(clean);
        if (topMatch) {
          const fnName = topMatch[1] ?? topMatch[2] ?? topMatch[3] ?? '';
          const expr = topMatch[4] ?? topMatch[5] ?? '';
          pushEntry(expr, i + 1, fnName);
        }
      }
    }

    return entries;
  },
};
