import { parseCron } from '../parser.js';
import { isValidTimeZone } from '../simulator.js';
import type { CronJobEntry, Extractor } from '../types.js';

interface Token {
  kind: 'word' | 'number' | 'string' | 'symbol' | 'opaque';
  text: string;
  line: number;
}

const STRING_START = /(?:[rRuUbBfFtT]|[fFtT][rR]|[rR][fFtT]|[bB][rR]|[rR][bB])?(?:"""|'''|"|')/y;

/** Consume string literals, including triple quotes and formatted-string
 * replacement fields. Never inspect string contents as Python source. */
function stringEnd(source: string, start: number, opener: string): number {
  const delimiter = opener.match(/"""|'''|"|'$/)?.[0] ?? opener.at(-1)!;
  const formatted = /[ft]/i.test(opener.slice(0, -delimiter.length));
  const stack: ({ kind: 'string'; delimiter: string; formatted: boolean } |
    { kind: 'field'; depth: number; brackets: number; format: boolean })[] = [{ kind: 'string', delimiter, formatted }];
  let i = start + opener.length;
  while (i < source.length) {
    const top = stack.at(-1)!;
    const ch = source[i]!;
    if (top.kind === 'string') {
      if (ch === '\\') { i += 2; continue; }
      if (source.startsWith(top.delimiter, i)) {
        i += top.delimiter.length;
        stack.pop();
        if (!stack.length) return i;
        continue;
      }
      if (top.formatted && ch === '{') {
        if (source[i + 1] === '{') { i += 2; continue; }
        stack.push({ kind: 'field', depth: 1, brackets: 0, format: false });
      }
      i++;
      continue;
    }
    if (top.format) {
      if (ch === '{') stack.push({ kind: 'field', depth: 1, brackets: 0, format: false });
      else if (ch === '}') stack.pop();
      i++;
      continue;
    }
    if (ch === ':' && top.depth === 1 && top.brackets === 0) {
      top.format = true;
      i++;
      continue;
    }
    if (ch === '(' || ch === '[') top.brackets++;
    if (ch === ')' || ch === ']') top.brackets--;
    if (ch === '#') {
      const end = source.indexOf('\n', i);
      i = end < 0 ? source.length : end;
      continue;
    }
    STRING_START.lastIndex = i;
    const nested = STRING_START.exec(source)?.[0];
    if (nested) {
      const quote = nested.match(/"""|'''|"|'$/)?.[0] ?? nested.at(-1)!;
      stack.push({ kind: 'string', delimiter: quote, formatted: /[ft]/i.test(nested.slice(0, -quote.length)) });
      i += nested.length;
      continue;
    }
    if (ch === '{') top.depth++;
    if (ch === '}' && --top.depth === 0) stack.pop();
    i++;
  }
  return source.length;
}

function tokenize(source: string): Token[] {
  const pattern = /\s+|#[^\r\n]*|(?:[rRuUbBfFtT]|[fFtT][rR]|[rR][fFtT]|[bB][rR]|[rR][bB])?(?:"""|'''|"|')|[_\p{ID_Start}][_\p{ID_Continue}]*|\d[\w.]*|./guy;
  const tokens: Token[] = [];
  let line = 1;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    let text = match[0];
    const startLine = line;
    let kind: Token['kind'];
    // A comment can end in a quote, but is never a string opener.
    if (/^\s|^#/.test(text)) {
      line += (text.match(/\n/g) ?? []).length;
      continue;
    } else if (/['"]$/.test(text)) {
      pattern.lastIndex = stringEnd(source, match.index, text);
      text = source.slice(match.index, pattern.lastIndex);
      kind = /^[rRuU]?(['"])(?!\1\1)[^\\\r\n]*\1$/.test(text) ? 'string' : 'opaque';
    } else if (/^[_\p{ID_Start}]/u.test(text)) kind = 'word';
    else if (/^\d/.test(text)) kind = 'number';
    else kind = 'symbol';
    tokens.push({ kind, text, line: startLine });
    line += (text.match(/\n/g) ?? []).length;
  }
  return tokens;
}

function literal(token: Token | undefined): string | undefined {
  if (token?.kind === 'string') return token.text.replace(/^[rRuU]?['"]|['"]$/g, '');
  if (token?.kind === 'number' && /^(?:0+|[1-9]\d*)$/.test(token.text)) return token.text;
  return undefined;
}

const FIELDS = [
  ['minute', 0, 59],
  ['hour', 0, 23],
  ['day_of_month', 1, 31],
  ['month_of_year', 1, 12],
  ['day_of_week', 0, 6],
] as const;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Normalize only the common Celery/POSIX subset. Named days/months become
 * numbers, avoiding parser differences and Cronvet's additional Sunday=7 notation.
 * Celery supports wrapping ranges; preserve their exact value set. */
function normalizeField(value: string, field: typeof FIELDS[number]): string | undefined {
  const [name, min, max] = field;
  const names = name === 'day_of_week' ? WEEKDAYS : name === 'month_of_year' ? MONTHS : [];
  const atom = (raw: string): number | undefined => {
    const lower = raw.toLowerCase();
    const number = /^\d+$/.test(raw)
      ? Number(raw)
      : names.findIndex((item) => item && (item === lower || item.slice(0, 3) === lower));
    return Number.isSafeInteger(number) && number >= min && number <= max ? number : undefined;
  };
  const parts: string[] = [];
  for (const part of value.split(',')) {
    const match = /^(\*|[a-z\d]+(?:-[a-z\d]+)?)(?:\/(\d+))?$/i.exec(part);
    if (!match) return undefined;
    const base = match[1]!;
    const step = match[2] === undefined ? 1 : Number(match[2]);
    if (!Number.isSafeInteger(step) || step < 1) return undefined;
    if (base === '*') {
      parts.push(match[2] === undefined ? '*' : `*/${step}`);
      continue;
    }
    const [a, b] = base.split('-');
    const first = atom(a!);
    if (first === undefined) return undefined;
    if (b === undefined) {
      if (match[2] !== undefined) return undefined;
      parts.push(String(first));
      continue;
    }
    const last = atom(b);
    if (last === undefined) return undefined;
    if (first <= last) {
      parts.push(`${first}-${last}${match[2] === undefined ? '' : `/${step}`}`);
    } else {
      const length = max - first + 1 + last - min + 1;
      for (let offset = 0; offset < length; offset += step) {
        parts.push(String(min + (first - min + offset) % (max - min + 1)));
      }
    }
  }
  return parts.join(',');
}

function symbol(token: Token | undefined, text: string): boolean {
  return token?.kind === 'symbol' && token.text === text;
}

function closingParen(tokens: Token[], start: number): number {
  const stack = ['('];
  for (let i = start + 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind !== 'symbol') continue;
    if ('([{'.includes(token.text)) stack.push(token.text);
    if (')]}'.includes(token.text)) {
      if (stack.pop() !== '([{'[')]}'.indexOf(token.text)]) return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
}

function readSchedule(tokens: Token[], start: number, end: number): string | undefined {
  const values = new Map<string, string>();
  for (let i = start; i < end;) {
    const key = tokens[i++];
    const field = FIELDS.find(([name]) => name === key?.text);
    if (key?.kind !== 'word' || !field || values.has(key.text) || !symbol(tokens[i++], '=')) return undefined;
    const value = literal(tokens[i++]);
    if (value === undefined) return undefined;
    const normalized = normalizeField(value, field);
    if (normalized === undefined) return undefined;
    values.set(key.text, normalized);
    if (i < end && !symbol(tokens[i++], ',')) return undefined;
  }
  const fields = FIELDS.map(([name]) => values.get(name) ?? '*');
  const parsed = parseCron(fields.join(' '));
  if (!parsed.ok) return undefined;
  const maxDays = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (!parsed.cron.month.values.some((month) =>
    parsed.cron.dayOfMonth.values.some((day) => day <= maxDays[month]!))) return undefined;
  // Celery intersects the day-of-month and day-of-week sets. POSIX cron
  // unions them when both are restricted. Collapse complete sets to '*'
  // and skip schedules which the current simulator cannot represent.
  if (parsed.cron.dayOfMonth.values.length === 31) fields[2] = '*';
  if (parsed.cron.dayOfWeek.values.length === 7) fields[4] = '*';
  if (fields[2] !== '*' && fields[4] !== '*') return undefined;
  return fields.join(' ');
}

/** Resolve only an unambiguous literal app.conf.timezone assignment in the
 * same file. Do not guess at computed or conflicting settings. */
function readTimezone(tokens: Token[]): { timeZone: string; timeZoneSource: CronJobEntry['timeZoneSource'] } | undefined {
  let zone: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]?.text !== 'app' || symbol(tokens[i - 1], '.') ||
        !symbol(tokens[i + 1], '.') || tokens[i + 2]?.text !== 'conf' ||
        !symbol(tokens[i + 3], '.') || tokens[i + 4]?.text !== 'timezone' ||
        !symbol(tokens[i + 5], '=') || symbol(tokens[i + 6], '=')) continue;
    const value = tokens[i + 6];
    const next = tokens[i + 7];
    const candidate = value?.kind === 'string' ? literal(value) : undefined;
    if (!candidate || !isValidTimeZone(candidate) ||
        (next && next.line === value!.line && !symbol(next, ';')) ||
        (zone !== undefined && zone !== candidate)) return undefined;
    zone = candidate;
  }
  return zone === undefined
    ? { timeZone: 'UTC', timeZoneSource: 'platform-default' }
    : { timeZone: zone, timeZoneSource: 'explicit' };
}

export const celeryBeatExtractor: Extractor = {
  id: 'celery-beat',
  name: 'Celery Beat',
  matches(relativePath: string): boolean {
    return /\.py$/i.test(relativePath);
  },
  extract(content: string, file: string): CronJobEntry[] {
    const tokens = tokenize(content);
    const timezone = readTimezone(tokens);
    if (!timezone) return [];
    const jobs: CronJobEntry[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.kind !== 'word' || token.text !== 'crontab' || !symbol(tokens[i + 1], '(') ||
          ['def', 'class'].includes(tokens[i - 1]?.text ?? '')) continue;
      // Recognize the conventional bare import and fully qualified Celery call.
      if (symbol(tokens[i - 1], '.') && !(tokens[i - 2]?.text === 'schedules' &&
          symbol(tokens[i - 3], '.') && tokens[i - 4]?.text === 'celery' && !symbol(tokens[i - 5], '.'))) continue;
      const end = closingParen(tokens, i + 1);
      if (end < 0) break;
      const expression = readSchedule(tokens, i + 2, end);
      if (expression !== undefined) jobs.push({
        expression, file, line: token.line, platform: 'celery-beat', ...timezone,
      });
      i = end;
    }
    return jobs;
  },
};
