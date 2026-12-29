import { CRON_ALIASES, parseCron } from '../parser.js';
import { isValidTimeZone } from '../simulator.js';
import type { CronJobEntry, Extractor } from '../types.js';

interface Token {
  kind: 'word' | 'symbol' | 'string' | 'opaque';
  value: string;
  line: number;
}

const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** Lexical scan only: comments and decoy strings are not annotations. Java
 * text blocks and escaped literals are opaque; plain Kotlin raw strings work. */
function tokenize(source: string, kotlin: boolean): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  function move(end: number): void {
    line += (source.slice(i, end).match(/\n/g) ?? []).length;
    i = end;
  }

  function comment(): boolean {
    if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i);
      move(end < 0 ? source.length : end);
      return true;
    }
    if (!source.startsWith('/*', i)) return false;
    move(i + 2);
    let depth = 1;
    while (i < source.length && depth) {
      if (source.startsWith('*/', i)) { depth--; move(i + 2); }
      else if (kotlin && source.startsWith('/*', i)) { depth++; move(i + 2); }
      else move(i + 1);
    }
    return true;
  }

  // A Kotlin template may contain nested strings and comments. Consume the
  // entire interpolation so its quotes cannot expose false annotation tokens.
  function interpolation(depth: number): void {
    if (depth > 128) { move(source.length); return; }
    move(i + 2);
    let braces = 1;
    while (i < source.length && braces) {
      if (comment()) continue;
      const ch = source[i]!;
      if (ch === '"' || ch === "'") { literal(depth + 1); continue; }
      if (ch === '{') braces++;
      else if (ch === '}') braces--;
      move(i + 1);
    }
  }

  function literal(depth = 0): string | undefined {
    if (depth > 128) { move(source.length); return undefined; }
    const quote = source.startsWith('"""', i) ? '"""' : source[i]!;
    const raw = quote === '"""' && kotlin;
    const start = i + quote.length;
    move(start);
    let plain = quote !== "'" && (quote !== '"""' || kotlin);
    while (i < source.length) {
      if (source.startsWith(quote, i)) {
        const value = plain ? source.slice(start, i) : undefined;
        move(i + quote.length);
        return value;
      }
      if (!raw && source[i] === '\\') {
        plain = false;
        move(Math.min(source.length, i + 2));
      } else if (kotlin && quote !== "'" && source.startsWith('${', i)) {
        plain = false;
        interpolation(depth + 1);
      } else {
        if ((quote === '"' && /[\n\r]/.test(source[i]!)) || (kotlin && source[i] === '$')) plain = false;
        move(i + 1);
      }
    }
    return undefined;
  }

  while (i < source.length) {
    const tokenLine = line;
    const ch = source[i]!;
    if (/\s/.test(ch)) { move(i + 1); continue; }
    if (comment()) continue;
    if (ch === '"' || ch === "'") {
      const value = literal();
      tokens.push({ kind: value === undefined ? 'opaque' : 'string', value: value ?? '', line: tokenLine });
      continue;
    }
    // Kotlin quoted identifiers can contain punctuation that must stay opaque.
    if (kotlin && ch === '`') {
      const end = source.indexOf('`', i + 1);
      move(end < 0 ? source.length : end + 1);
      tokens.push({ kind: 'opaque', value: '', line: tokenLine });
      continue;
    }
    if (/[\p{L}\p{Nd}_$]/u.test(ch)) {
      let end = i + 1;
      while (end < source.length && /[\p{L}\p{Nd}_$]/u.test(source[end]!)) end++;
      tokens.push({ kind: 'word', value: source.slice(i, end), line: tokenLine });
      move(end);
      continue;
    }
    tokens.push({ kind: 'symbol', value: ch, line: tokenLine });
    move(i + 1);
  }
  return tokens;
}

function symbol(token: Token | undefined, value: string): boolean {
  return token?.kind === 'symbol' && token.value === value;
}

/** Split only top-level named annotation arguments. Nested expressions are
 * retained as opaque slices, never evaluated as scheduling literals. */
function annotationArgs(tokens: Token[], start: number): Token[][] | undefined {
  const groups: Token[][] = [];
  const stack: string[] = [];
  let groupStart = start;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind !== 'symbol') continue;
    if (Object.hasOwn(OPEN, token.value)) stack.push(OPEN[token.value]!);
    else if ([')', ']', '}'].includes(token.value)) {
      if (!stack.length) {
        if (token.value !== ')') return undefined;
        if (i > groupStart) groups.push(tokens.slice(groupStart, i));
        return groups;
      }
      if (stack.pop() !== token.value) return undefined;
    } else if (symbol(token, ',') && !stack.length) {
      groups.push(tokens.slice(groupStart, i));
      groupStart = i + 1;
    }
  }
  return undefined;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function namedNumbers(field: string, names: string[]): string {
  return field.replace(/[a-z]+/gi, (name) => {
    const value = names.indexOf(name.toLowerCase());
    return value === -1 ? name : String(value + 1);
  });
}

/** Spring uses java.time's 1–7 weekday range for wildcards and steps, with
 * numeric 0 also accepted as Sunday, and 7 interpreted as 0 at range starts.
 * Enumerate the tiny set instead of passing ambiguous ranges into POSIX. */
function springWeekdays(field: string): string | undefined {
  const values = new Set<number>();
  for (const part of namedNumbers(field, DAYS).split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) return undefined;
    const step = match[2] === undefined ? 1 : Number(match[2]);
    if (!Number.isSafeInteger(step) || step < 1 || step > 2147483647) return undefined;
    const base = match[1]!;
    let start: number;
    let end: number;
    if (base === '*') {
      start = 1;
      end = 7;
    } else {
      const [low, high] = base.split('-');
      start = Number(low);
      end = high === undefined ? (match[2] === undefined ? start : 7) : Number(high);
      if (high !== undefined && start === 7) {
        // Spring 6.2.3 and 7.0.9 remap a Sunday range start to zero
        // even for 7-7; newer upstream keeps equal Sunday endpoints.
        // Without resolving the project's Spring version, skip this
        // ambiguous range (including stepped and named spellings).
        if (end === 7) return undefined;
        start = 0;
      }
      if (start < 0 || start > 7 || end < 0 || end > 7 || start > end) return undefined;
    }
    for (let day = start; day <= end; day += step) values.add(day % 7);
  }
  if (values.size === 7) return '*';
  return [...values].sort((a, b) => a - b).join(',');
}

function normalizeSchedule(literal: string): string | undefined {
  const trimmed = literal.trim();
  // Spring tokenizes fields on a literal space; do not convert an internal
  // tab, newline, or other separator into a valid schedule.
  if (/[^ -~]/.test(trimmed)) return undefined;
  const input = trimmed.replace(/ +/g, ' ');
  if (input.startsWith('@')) {
    const alias = input.toLowerCase();
    return Object.hasOwn(CRON_ALIASES, alias) ? alias : undefined;
  }
  // Spring requires six fields. The simulator operates at minute resolution.
  const fields = input.split(' ');
  if (fields.length !== 6 || fields[0] !== '0') return undefined;
  const minute = fields[1]!;
  const hour = fields[2]!;
  let dom = fields[3]!;
  const month = namedNumbers(fields[4]!, MONTHS);
  const dow = springWeekdays(fields[5]!);
  if (dow === undefined || [minute, hour, dom, month].some(field => !/^[\d*,/\-]+$/.test(field))) return undefined;
  // Spring parses integers as signed 32-bit. Reject values outside that domain.
  if ([minute, hour, dom, month].some(field => (field.match(/\d+/g) ?? []).some(n => Number(n) > 2147483647))) return undefined;
  const parsed = parseCron([minute, hour, dom, month, dow].join(' '));
  if (!parsed.ok) return undefined;
  if (parsed.cron.dayOfMonth.values.length === 31) dom = '*';
  // Spring requires both day fields to match. POSIX uses OR if both are
  // restricted, so that case cannot be represented by one POSIX expression.
  if (dom !== '*' && dow !== '*') return undefined;
  return [minute, hour, dom, month, dow].join(' ');
}

// Intl accepts arbitrary offsets and case-insensitive zone names which
// Java's named time zone lookup does not. Keep a conservative, exact-case
// IANA subset, including familiar aliases and newer primary names that some
// ICU versions expose under their older spellings.
const NAMED_ZONES = new Set([
  ...Intl.supportedValuesOf('timeZone'),
  'UTC', 'GMT', 'Etc/UTC', 'Etc/GMT',
  'US/Eastern', 'US/Central', 'US/Mountain', 'US/Pacific',
  'Asia/Kolkata', 'Asia/Kathmandu', 'Europe/Kyiv', 'America/Nuuk',
  'America/Argentina/Buenos_Aires', 'Pacific/Kanton',
]);

function isSpringTimeZone(zone: string): boolean {
  if (!isValidTimeZone(zone)) return false;
  return NAMED_ZONES.has(zone) || /^Etc\/GMT[+-]\d{1,2}$/.test(zone);
}

const TEST_DIR = /^(?:tests?|androidTest|integrationTest|testFixtures|unitTest)$/i;

export const springScheduledExtractor: Extractor = {
  id: 'spring-scheduled',
  name: 'Spring @Scheduled',
  matches(file) {
    return /\.(?:java|kt)$/.test(file) && !file.split('/').slice(0, -1).some(part => TEST_DIR.test(part));
  },
  extract(content, file) {
    const kotlin = file.endsWith('.kt');
    // Java processes raw Unicode escapes before lexing (they can create
    // comment delimiters or line breaks). Do not scan ambiguous source.
    if (!kotlin && /\\u+[0-9a-f]{4}/i.test(content)) return [];
    const tokens = tokenize(content, kotlin);
    const jobs: CronJobEntry[] = [];
    for (let i = 0; i < tokens.length; i++) {
      if (!symbol(tokens[i], '@')) continue;
      let j = i + 1;
      if (tokens[j]?.kind !== 'word') continue;
      const parts = [tokens[j++]!.value];
      while (symbol(tokens[j], '.') && tokens[j + 1]?.kind === 'word') {
        parts.push(tokens[j + 1]!.value);
        j += 2;
      }
      const name = parts.join('.');
      if (name !== 'Scheduled' && name !== 'org.springframework.scheduling.annotation.Scheduled') continue;
      if (!symbol(tokens[j], '(')) continue;
      const args = annotationArgs(tokens, j + 1);
      if (!args) continue;
      let cron: string | undefined;
      let zone: string | undefined;
      let valid = true;
      const seen = new Set<string>();
      for (const arg of args) {
        const key = arg[0]?.kind === 'word' ? arg[0].value : '';
        if (!key || !symbol(arg[1], '=') || seen.has(key)) { valid = false; break; }
        seen.add(key);
        if (key === 'cron' || key === 'zone') {
          if (arg.length !== 3 || arg[2]?.kind !== 'string') { valid = false; break; }
          if (key === 'cron') cron = arg[2].value;
          else zone = arg[2].value;
        }
      }
      if (!valid || cron === undefined ||
          [...seen].some(key => /^(?:fixedDelay|fixedRate|initialDelay)(?:String)?$/.test(key))) continue;
      if (zone && !isSpringTimeZone(zone)) continue;
      const expression = normalizeSchedule(cron);
      if (!expression) continue;
      jobs.push({
        expression, platform: 'spring-scheduled', file, line: tokens[i]!.line,
        ...(zone ? { timeZone: zone } : {}),
        timeZoneSource: zone ? 'explicit' : 'inferred',
      });
    }
    return jobs;
  },
};
