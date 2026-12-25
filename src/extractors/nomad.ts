import { isValidTimeZone } from '../simulator.js';
import type { CronJobEntry, Extractor } from '../types.js';

interface Token {
  kind: 'word' | 'string' | 'symbol' | 'opaque';
  text: string;
  line: number;
}

/** Find the end of a quoted template, including nested interpolation expressions. */
function quotedEnd(content: string, start: number): number {
  const stack: ('quote' | 'expression')[] = ['quote'];
  let i = start + 1;
  while (i < content.length && stack.length > 0) {
    const ch = content[i]!;
    const next = content[i + 1];
    if (stack.at(-1) === 'quote') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if ((ch === '$' || ch === '%') && next === ch && content[i + 2] === '{') {
        i += 3;
        continue;
      }
      if ((ch === '$' || ch === '%') && next === '{') {
        stack.push('expression');
        i += 2;
        continue;
      }
      if (ch === '"') stack.pop();
    } else {
      if (ch === '"') stack.push('quote');
      else if (ch === '{') stack.push('expression');
      else if (ch === '}') stack.pop();
      else if (ch === '#' || (ch === '/' && next === '/')) {
        const end = content.indexOf('\n', i);
        i = end < 0 ? content.length : end;
        continue;
      } else if (ch === '/' && next === '*') {
        const end = content.indexOf('*/', i + 2);
        i = end < 0 ? content.length : end + 2;
        continue;
      }
    }
    i++;
  }
  return i;
}

/**
 * Scan only the HCL syntax needed to locate literal schedules, not evaluate HCL.
 * Comments, quoted strings and heredocs are consumed as units so braces inside
 * them can't accidentally open or close a job or periodic block.
 */
function tokenize(content: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\s+|#[^\r\n]*|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"|<<-?([A-Za-z_][\w-]*)[^\r\n]*\r?\n|[A-Za-z_][\w-]*|./gy;
  let line = 1;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    let text = match[0];
    if (text === '"') {
      const start = match.index;
      pattern.lastIndex = quotedEnd(content, start);
      text = content.slice(start, pattern.lastIndex);
    }
    const startLine = line;
    line += (text.match(/\n/g) ?? []).length;
    if (/^\s|^#|^\/\/|^\/\*/.test(text)) continue;

    if (match[1]) {
      // HCL << / <<- heredoc: ignore the whole body, including fake job blocks.
      const marker = match[1];
      const terminator = new RegExp(`^[ \\t]*${marker}[ \\t]*\\r?$`, 'gm');
      terminator.lastIndex = pattern.lastIndex;
      const end = terminator.exec(content);
      const endIndex = end ? terminator.lastIndex : content.length;
      line += (content.slice(pattern.lastIndex, endIndex).match(/\n/g) ?? []).length;
      pattern.lastIndex = endIndex;
      tokens.push({ kind: 'opaque', text, line: startLine });
    } else if (text.startsWith('"') && text.endsWith('"') && text.length > 1) {
      tokens.push({ kind: 'string', text, line: startLine });
    } else if (/^[A-Za-z_]/.test(text)) {
      tokens.push({ kind: 'word', text, line: startLine });
    } else {
      tokens.push({ kind: 'symbol', text, line: startLine });
    }
  }
  return tokens;
}

function isSymbol(token: Token | undefined, text: string): boolean {
  return token?.kind === 'symbol' && token.text === text;
}

function literal(token: Token | undefined): string | undefined {
  // Do not mistake HCL interpolations or directives for constant strings.
  if (token?.kind !== 'string' || /\$\{|%\{/.test(token.text)) return undefined;
  try {
    return JSON.parse(token.text) as string;
  } catch {
    return undefined;
  }
}

interface Schedule {
  expression: string;
  line: number;
}

/**
 * Nomad's cronexpr dialect treats six fields as minute..weekday + year,
 * while cronvet interprets six fields as seconds..weekday. Normalize only
 * schedules that the minute-resolution simulator can represent faithfully.
 */
function normalizeCron(expression: string): string | undefined {
  const raw = expression.trim();
  const fields = raw.split(/\s+/);
  if (fields.length === 6 || fields.length === 7) {
    if (fields.pop() !== '*') return undefined;
    if (fields.length === 6 && !/^0+$/.test(fields.shift()!)) return undefined;
  }
  if (fields.length === 5) {
    // cronexpr supports extended date selectors that cronvet cannot simulate.
    if (/[LW?]/i.test(fields[2]!) || /[L#?]/i.test(fields[4]!)) return undefined;
    return fields.join(' ');
  }
  // Let the existing linter report malformed short expressions and aliases.
  // Do not pass any remaining expression with unsupported extra fields.
  return fields.length < 5 ? raw : undefined;
}

/** Parse a list of literal strings; ignore computed lists rather than partially extracting them. */
function readCrons(tokens: Token[], start: number, end: number): Schedule[] | undefined {
  if (!isSymbol(tokens[start], '[') || !isSymbol(tokens[end - 1], ']')) return undefined;
  const result: Schedule[] = [];
  let i = start + 1;
  while (i < end - 1) {
    const expression = literal(tokens[i]);
    if (expression === undefined) return undefined;
    result.push({ expression: expression.trim(), line: tokens[i]!.line });
    i++;
    if (i === end - 1) break;
    if (!isSymbol(tokens[i++], ',')) return undefined;
  }
  return result;
}

function readPeriodic(tokens: Token[], start: number, end: number, jobName: string, file: string): CronJobEntry[] {
  const schedules: Schedule[] = [];
  let timeZone = 'UTC';
  let timeZoneSource: CronJobEntry['timeZoneSource'] = 'platform-default';

  // A top-level HCL attribute ends at a newline or the closing block brace.
  // Newlines within bracketed/parenthesized expressions do not end the attribute.
  for (let i = start; i < end;) {
    const key = tokens[i]!;
    if (key.kind !== 'word' || !isSymbol(tokens[i + 1], '=')) {
      // Ignore arbitrary nested blocks/expressions. A valid periodic block
      // only contains attributes; do not guess at malformed HCL.
      return [];
    }
    const valueStart = i + 2;
    let next = valueStart;
    let depth = 0;
    for (; next < end; next++) {
      const token = tokens[next]!;
      if (next > valueStart && depth === 0 && token.line > tokens[next - 1]!.line) break;
      if (token.kind === 'symbol') {
        if ('([{'.includes(token.text)) depth++;
        if (')]}'.includes(token.text)) depth--;
      }
    }
    if (key.text === 'cron' && next === valueStart + 1) {
      const expression = literal(tokens[valueStart]);
      if (expression !== undefined) schedules.push({ expression: expression.trim(), line: tokens[valueStart]!.line });
    } else if (key.text === 'crons') {
      schedules.push(...(readCrons(tokens, valueStart, next) ?? []));
    } else if (key.text === 'time_zone') {
      const zone = next === valueStart + 1 ? literal(tokens[valueStart]) : undefined;
      // Unknown or invalid explicit zones must not be mistaken for omitted UTC
      // or passed to the Intl-based simulator, which cannot evaluate them.
      if (zone === undefined || (zone !== '' && !isValidTimeZone(zone))) return [];
      timeZone = zone || 'UTC';
      timeZoneSource = zone === '' ? 'platform-default' : 'explicit';
    }
    i = next;
  }

  return schedules.flatMap((schedule) => {
    const expression = normalizeCron(schedule.expression);
    if (expression === undefined) return [];
    return [{
      ...schedule, expression, platform: 'nomad', file, jobName, timeZone, timeZoneSource,
    }];
  });
}

/** Extract literal cron and crons attributes from job-level periodic blocks. */
export const nomadExtractor: Extractor = {
  id: 'nomad',
  name: 'HashiCorp Nomad',

  matches(relativePath: string): boolean {
    return /\.nomad(?:\.hcl)?$/i.test(relativePath);
  },

  extract(content: string, file: string): CronJobEntry[] {
    const tokens = tokenize(content);
    const entries: CronJobEntry[] = [];
    let depth = 0;
    let jobName: string | undefined;
    let periodicStart: number | undefined;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (depth === 0 && token.kind === 'word' && token.text === 'job' &&
          isSymbol(tokens[i + 2], '{')) {
        jobName = literal(tokens[i + 1]);
      } else if (depth === 1 && jobName !== undefined && token.kind === 'word' &&
                 token.text === 'periodic' && isSymbol(tokens[i + 1], '{')) {
        periodicStart = i + 2;
      }

      if (isSymbol(token, '{')) {
        depth++;
      } else if (isSymbol(token, '}')) {
        if (depth === 2 && periodicStart !== undefined && jobName !== undefined) {
          entries.push(...readPeriodic(tokens, periodicStart, i, jobName, file));
          periodicStart = undefined;
        }
        depth--;
        if (depth === 0) jobName = undefined;
      }
    }
    return entries;
  },
};
