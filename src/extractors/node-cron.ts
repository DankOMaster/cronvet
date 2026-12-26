import { parseCron } from '../parser.js';
import { isValidTimeZone } from '../simulator.js';
import type { CronJobEntry, Extractor } from '../types.js';

interface Token {
  kind: 'word' | 'symbol' | 'string' | 'opaque';
  value: string;
  line: number;
}

const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const REGEX_PREFIX = new Set(['=', '(', '[', '{', ',', ':', ';', '!', '?', '&', '|', '+', '-', '*', '/', '%', '~', '^', '<', '>', 'return', 'throw', 'case', 'yield', 'await', 'void', 'typeof', 'delete', 'in', 'of', 'else', 'do', '}']);
const CONTROL_PARENS = new Set(['if', 'while', 'for', 'switch', 'catch', 'with']);

/** Skip comments and opaque JS literals before recognizing call syntax. This is intentionally
 * a lexical scanner, not an evaluator or general JS/TS parser. */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let regexAllowed = true;
  const parens: boolean[] = [];

  const move = (end: number) => {
    if (end === i + 1) { if (source[i] === '\n') line++; }
    else line += (source.slice(i, end).match(/\n/g) ?? []).length;
    i = end;
  };
  function quoted(quote: string): string | undefined {
    const start = ++i;
    let plain = true;
    while (i < source.length) {
      const ch = source[i]!;
      if (ch === quote) {
        const value = plain ? source.slice(start, i) : undefined;
        i++;
        return value;
      }
      if (ch === '\\') { plain = false; move(Math.min(source.length, i + 2)); }
      else move(i + 1);
    }
    return undefined;
  }
  function comment(): boolean {
    if (source.startsWith('//', i) || (i === 0 && source.startsWith('#!', i))) {
      const end = source.indexOf('\n', i);
      move(end === -1 ? source.length : end);
      return true;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      move(end === -1 ? source.length : end + 2);
      return true;
    }
    return false;
  }
  function regex(): boolean {
    let inClass = false;
    for (let end = i + 1; end < source.length; end++) {
      const ch = source[end]!;
      if (ch === '\n' || ch === '\r') return false;
      if (ch === '\\') { end++; continue; }
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) {
        end++;
        while (/[A-Za-z]/.test(source[end] ?? '') && end < source.length) end++;
        move(end);
        return true;
      }
    }
    return false;
  }
  // Templates are intentionally not extracted, even inside ${...}. Consume nested
  // templates and quoted interpolation expressions so their decoys cannot leak out.
  function template(depth: number): void {
    if (depth > 128) { move(source.length); return; }
    i++;
    while (i < source.length) {
      const ch = source[i]!;
      if (ch === '`') { i++; return; }
      if (ch === '\\') { move(Math.min(source.length, i + 2)); continue; }
      if (source.startsWith('${', i)) {
        i += 2;
        let braces = 1;
        let canRegex = true;
        while (i < source.length && braces) {
          if (comment()) continue;
          const inner = source[i]!;
          if (inner === '"' || inner === "'") { quoted(inner); canRegex = false; continue; }
          if (inner === '`') { template(depth + 1); canRegex = false; continue; }
          if (inner === '/' && canRegex && regex()) { canRegex = false; continue; }
          if (inner === '{') braces++;
          else if (inner === '}') braces--;
          if (!/\s/.test(inner)) canRegex = REGEX_PREFIX.has(inner);
          move(i + 1);
        }
      } else move(i + 1);
    }
  }

  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) { move(i + 1); continue; }
    if (comment()) continue;
    const startLine = line;
    let token: Token;
    if (ch === '"' || ch === "'") {
      const value = quoted(ch);
      token = value === undefined ? { kind: 'opaque', value: '', line: startLine } : { kind: 'string', value, line: startLine };
    } else if (ch === '`') {
      template(0);
      token = { kind: 'opaque', value: '', line: startLine };
    } else if (ch === '/' && regexAllowed && regex()) {
      token = { kind: 'opaque', value: '', line: startLine };
    } else if (/[\p{ID_Start}$_]/u.test(ch)) {
      const start = i++;
      while (i < source.length && /[\p{ID_Continue}$\u200c\u200d]/u.test(source[i]!)) i++;
      token = { kind: 'word', value: source.slice(start, i), line: startLine };
    } else {
      i++;
      token = { kind: 'symbol', value: ch, line: startLine };
    }
    if (token.kind === 'symbol' && token.value === '(') {
      parens.push(CONTROL_PARENS.has(tokens.at(-1)?.value ?? ''));
    }
    regexAllowed = token.kind === 'symbol' && token.value === ')'
      ? parens.pop() === true
      : (token.kind === 'word' || token.kind === 'symbol') && REGEX_PREFIX.has(token.value);
    tokens.push(token);
  }
  return tokens;
}

function isSymbol(token: Token | undefined, value: string): boolean {
  return token?.kind === 'symbol' && token.value === value;
}

/** Split comma-separated elements at the immediate depth of an opening delimiter. */
function elements(tokens: Token[], open: number): { end: number; parts: Token[][] } | undefined {
  const first = tokens[open];
  if (first?.kind !== 'symbol' || !OPEN[first.value]) return;
  const expected = [OPEN[first.value]!];
  const parts: Token[][] = [];
  let start = open + 1;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind !== 'symbol') continue;
    if (token.value === ',' && expected.length === 1) {
      parts.push(tokens.slice(start, i));
      start = i + 1;
    } else if (OPEN[token.value]) {
      expected.push(OPEN[token.value]!);
    } else if ([')', ']', '}'].includes(token.value)) {
      if (expected.pop() !== token.value) return;
      if (!expected.length) {
        if (start < i) parts.push(tokens.slice(start, i));
        return { end: i, parts };
      }
    }
  }
  return;
}

const CRONER_DIALECT_OPTIONS = new Set([
  'domAndDow', 'legacyMode', 'alternativeWeekdays', 'utcOffset', 'dayOffset', 'mode', 'fixedTimeRule',
]);

/** A literal object is required where options are provided; reject spreads/computed
 * property names and dialect modifiers rather than silently guessing effective values. */
function readOptions(tokens: Token[] | undefined, croner: boolean): { timeZone?: string } | undefined {
  if (!tokens) return {};
  const object = elements(tokens, 0);
  if (!isSymbol(tokens[0], '{') || !object || object.end !== tokens.length - 1) return;
  let timeZone: string | undefined;
  for (const property of object.parts) {
    const key = property[0];
    if (!key || (key.kind !== 'word' && key.kind !== 'string')) return;
    // Accessors, shorthand, spreads, methods, and computed keys may hide an effective timezone.
    if (!isSymbol(property[1], ':') || key.value === '__proto__') return;
    if (croner && CRONER_DIALECT_OPTIONS.has(key.value)) return;
    if (key.value !== 'timezone') continue;
    if (property.length !== 3 || property[2]?.kind !== 'string' || !isValidTimeZone(property[2].value)) return;
    timeZone = property[2].value;
  }
  return { timeZone };
}

/** The shared simulator only understands minute-resolution POSIX expressions.
 * Retain malformed ordinary patterns for CV001, but skip known incompatible dialect constructs. */
function compatibleExpression(expression: string, croner: boolean): boolean {
  const fields = expression.trim().split(/\s+/);
  if (croner && (/^\d{4}-\d\d-\d\d/.test(expression) || fields.length === 7)) return false;
  if (fields.length === 6 && fields[0] !== '0') return false;
  const five = fields.slice(fields.length === 6 ? 1 : 0);
  // Do not simulate Quartz extensions, wraparound ranges, or AND selectors as POSIX.
  if (/[?#+]/.test(expression) || /(?:^|[,\d])(?:LW|L|W)(?:$|[,\d-])/i.test(five[2] ?? '') || /(?:\d|[A-Za-z]{3})L(?:$|,)/i.test(five[4] ?? '')) return false;
  const parsed = parseCron(expression);
  if (!croner && (five.length === 5 && five[2] !== '*' && five[4] !== '*')) return false;
  // A parser rejection for a potentially legal named range or wrapped interval is not a valid POSIX diagnostic.
  if (!parsed.ok && (/Range start .* greater than end/.test(parsed.error) ||
      /(?:JANUARY|FEBRUARY|MARCH|APRIL|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER)/i.test(five[3] ?? '') ||
      /(?:SUNDAY|MONDAY|TUESDAY|WED(?:NESDAY)?|THURSDAY|FRIDAY|SATURDAY)/i.test(five[4] ?? ''))) return false;
  return true;
}

function isCallback(tokens: Token[]): boolean {
  const start = tokens[0]?.kind === 'word' && tokens[0].value === 'async' ? 1 : 0;
  if (tokens[start]?.kind === 'word' && tokens[start].value === 'function') return true;
  const params = elements(tokens, start);
  const arrow = isSymbol(tokens[start], '(') && params ? params.end + 1 : start + 1;
  return (isSymbol(tokens[start], '(') || tokens[start]?.kind === 'word') &&
    isSymbol(tokens[arrow], '=') && isSymbol(tokens[arrow + 1], '>');
}

export const nodeCronExtractor: Extractor = {
  id: 'node-cron',
  name: 'Node.js cron',

  matches(relativePath) {
    const path = relativePath.replace(/\\/g, '/');
    return /\.(?:js|ts|mjs|mts)$/i.test(path) && !/\.d\.(?:ts|mts)$/i.test(path) &&
      !/(?:^|\/)(?:__tests__|tests?|__mocks__|__fixtures__)(?:\/|$)/i.test(path) &&
      !/(?:^|\/)(?:test|spec)(?:[.-][^/]+)?\.(?:js|ts|mjs|mts)$|[._-](?:test|spec)\.(?:js|ts|mjs|mts)$/i.test(path);
  },

  extract(content, file) {
    const jobs: CronJobEntry[] = [];
    const tokens = tokenize(content);
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.kind !== 'word' || isSymbol(tokens[i - 1], '.')) continue;
      const node = token.value === 'cron' && isSymbol(tokens[i + 1], '.') && tokens[i + 2]?.kind === 'word' &&
        tokens[i + 2]?.value === 'schedule' && isSymbol(tokens[i + 3], '(');
      const croner = token.value === 'new' && tokens[i + 1]?.kind === 'word' && tokens[i + 1]?.value === 'Cron' && isSymbol(tokens[i + 2], '(');
      if (!node && !croner) continue;
      const args = elements(tokens, i + (node ? 3 : 2));
      if (!args || args.parts.length > 3 || (node && args.parts.length < 2)) continue;
      const pattern = args.parts[0];
      if (pattern?.length !== 1 || pattern[0]?.kind !== 'string' || !compatibleExpression(pattern[0].value, croner)) continue;
      let option = args.parts[node ? 2 : 1];
      if (croner && option && !isSymbol(option[0], '{')) {
        // A callback-only overload is supported when the expression is visibly a function.
        if (args.parts.length !== 2 || !isCallback(option)) continue;
        option = undefined;
      }
      const options = readOptions(option, croner);
      if (!options) continue;
      jobs.push({
        expression: pattern[0].value, platform: 'node-cron', file, line: token.line,
        timeZone: options.timeZone, timeZoneSource: options.timeZone ? 'explicit' : 'inferred',
      });
    }
    return jobs;
  },
};
