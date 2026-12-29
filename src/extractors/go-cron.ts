import { CRON_ALIASES, parseCron } from '../parser.js';
import { isValidTimeZone } from '../simulator.js';
import type { CronJobEntry, Extractor } from '../types.js';

interface Token {
  kind: 'word' | 'symbol' | 'string' | 'opaque';
  value: string;
  line: number;
}

// Decode Go interpreted string literals without evaluating Go source. Byte
// escapes above ASCII are left unsupported; actual Unicode code points are safe.
function decodeString(raw: string): string | undefined {
  let result = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== '\\') {
      if (ch === '\n' || ch === '\r') return undefined;
      result += ch;
      continue;
    }
    const escape = raw[++i];
    const simple: Record<string, string> = {
      a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t',
      v: '\v', '\\': '\\', '"': '"',
    };
    if (escape !== undefined && Object.hasOwn(simple, escape)) {
      result += simple[escape]!;
      continue;
    }
    const octal = /^[0-7]$/.test(escape ?? '');
    const length = octal ? 3 : escape === 'x' ? 2 : escape === 'u' ? 4 : escape === 'U' ? 8 : 0;
    if (!length) return undefined;
    const start = octal ? i : i + 1;
    const digits = raw.slice(start, start + length);
    if (digits.length !== length || !(octal ? /^[0-7]+$/ : /^[0-9a-f]+$/i).test(digits)) return undefined;
    const cp = Number.parseInt(digits, octal ? 8 : 16);
    if (((octal || escape === 'x') && cp > 127) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return undefined;
    result += String.fromCodePoint(cp);
    i = start + length - 1;
  }
  return result;
}

/** Lexically skip comments, character literals and strings rather than matching
 * calls inside them. Deliberately does not resolve Go imports or receiver types. */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  function move(end: number): void {
    line += (source.slice(i, end).match(/\n/g) ?? []).length;
    i = end;
  }

  while (i < source.length) {
    const start = i;
    const tokenLine = line;
    const ch = source[i]!;
    if (/\s/.test(ch)) { move(i + 1); continue; }
    if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i);
      move(end === -1 ? source.length : end);
      continue;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      move(end === -1 ? source.length : end + 2);
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let end = i + 1;
      while (end < source.length && source[end] !== ch) {
        if (ch !== '`' && source[end] === '\\') end += 2;
        else end++;
      }
      if (end >= source.length) { move(source.length); break; }
      const raw = source.slice(start + 1, end);
      const value = ch === '`' ? raw.replace(/\r/g, '') : ch === '"' ? decodeString(raw) : undefined;
      tokens.push({ kind: value === undefined ? 'opaque' : 'string', value: value ?? '', line: tokenLine });
      move(end + 1);
      continue;
    }
    if (/[\p{L}\p{Nd}_]/u.test(ch)) {
      let end = i + 1;
      while (end < source.length && /[\p{L}\p{Nd}_]/u.test(source[end]!)) end++;
      tokens.push({ kind: 'word', value: source.slice(i, end), line: tokenLine });
      move(end);
      continue;
    }
    tokens.push({ kind: 'symbol', value: ch, line: tokenLine });
    move(i + 1);
  }
  return tokens;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function normalizeSchedule(literal: string): { expression: string; timeZone?: string } | undefined {
  let input = literal;
  let timeZone: string | undefined;
  if (/^(?:CRON_TZ|TZ)=/.test(input)) {
    // robfig/cron separates the prefix from the expression with a literal space.
    const prefix = /^(?:CRON_TZ|TZ)=([^\s]+) +(.+)$/s.exec(input);
    if (!prefix) return undefined;
    const zone = prefix[1]!;
    if (zone !== 'Local') {
      if (!isValidTimeZone(zone)) return undefined;
      timeZone = zone;
    }
    input = prefix[2]!.trim();
  }
  const expression = input.trim().replace(/\s+/g, ' ');
  if (expression.startsWith('@')) {
    if (input !== expression || !Object.hasOwn(CRON_ALIASES, expression)) return undefined;
    return { expression, ...(timeZone ? { timeZone } : {}) };
  }

  const fields = expression.split(' ');
  if (fields.length !== 5) return undefined;

  // robfig accepts '?' as an alternate wildcard and names in the last
  // two fields. Normalize names since cronvet's extended-token check also
  // rejects some valid names (e.g., WED and JUL).
  const normalized = fields.map((field, index) => {
    const names = index === 3 ? MONTHS : index === 4 ? DAYS : [];
    return field.replace(/\?/g, '*').replace(/[a-z]+/gi, (name) => {
      const value = names.indexOf(name.toLowerCase());
      return value === -1 ? name : String(index === 3 ? value + 1 : value);
    });
  });
  // Sunday is 0 (not 7) in robfig. Do not change step lengths.
  if (normalized[4]!.split(',').some(part =>
    part.split('/')[0]!.split('-').some(atom => /^\d+$/.test(atom) && Number(atom) > 6),
  )) return undefined;

  // A full wildcard item carries robfig's star bit, even in lists or with
  // /1. Its union covers the whole field, so normalize to '*' to preserve
  // the standard DOM/DOW AND case in cronvet's parser.
  for (const index of [2, 4]) {
    if (normalized[index]!.split(',').some(part => part === '*' || /^\*\/0*1$/.test(part))) {
      // Validate the original field first, including any other list items.
      const check = parseCron(normalized.join(' '));
      if (!check.ok) return undefined;
      normalized[index] = '*';
    }
  }
  const result = normalized.join(' ');
  if (!parseCron(result).ok) return undefined;
  return { expression: result, ...(timeZone ? { timeZone } : {}) };
}

export const goCronExtractor: Extractor = {
  id: 'go-cron',
  name: 'Go robfig/cron',
  matches(file) { return file.endsWith('.go') && !file.endsWith('_test.go'); },
  extract(content, file) {
    const tokens = tokenize(content);
    const jobs: CronJobEntry[] = [];
    for (let i = 1; i + 3 < tokens.length; i++) {
      const token = tokens[i]!;
      const literal = tokens[i + 2]!;
      if (token.kind !== 'word' || !['AddFunc', 'AddJob'].includes(token.value) ||
          tokens[i - 1]?.value !== '.' || tokens[i - 1]?.kind !== 'symbol' ||
          tokens[i + 1]?.value !== '(' || tokens[i + 1]?.kind !== 'symbol' ||
          literal.kind !== 'string' || tokens[i + 3]?.value !== ',' ||
          tokens[i + 3]?.kind !== 'symbol') continue;
      const schedule = normalizeSchedule(literal.value);
      if (!schedule) continue;
      jobs.push({
        ...schedule, platform: 'go-cron', file, line: token.line,
        timeZoneSource: schedule.timeZone ? 'explicit' : 'inferred',
      });
    }
    return jobs;
  },
};
