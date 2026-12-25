import { isValidTimeZone } from '../simulator.js';
import type { CronJobEntry, Extractor } from '../types.js';
import { normalizeAwsCron } from './aws-eventbridge.js';

interface Token {
  kind: 'word' | 'string' | 'symbol' | 'other';
  value?: string;
  line: number;
  endLine: number;
}

function commentEnd(text: string, start: number): number | undefined {
  if (text[start] === '#' || text.startsWith('//', start)) {
    const end = text.indexOf('\n', start);
    return end === -1 ? text.length : end;
  }
  if (text.startsWith('/*', start)) {
    const end = text.indexOf('*/', start + 2);
    return end === -1 ? text.length : end + 2;
  }
  return;
}

/** Skip a heredoc, including any resource-like text and braces in its body. */
function heredocEnd(text: string, start: number): number | undefined {
  if (!text.startsWith('<<', start)) return;
  const newline = text.indexOf('\n', start);
  if (newline === -1) return;
  const opener = /^<<(-?)([\w-]+)[ \t\r]*$/.exec(text.slice(start, newline));
  if (!opener) return;
  let offset = newline + 1;
  while (offset < text.length) {
    const next = text.indexOf('\n', offset);
    const end = next === -1 ? text.length : next;
    const line = text.slice(offset, end).replace(/\r$/, '');
    if ((opener[1] ? line.trim() : line) === opener[2]) return end;
    offset = end + 1;
  }
  return text.length;
}

/** Consume quoted templates as one token; nested interpolation quotes/braces are opaque. */
function quotedToken(text: string, start: number): { end: number; value?: string } {
  const stack = [0]; // 0 = quoted string; positive values count interpolation braces.
  let literal = true;
  let i = start + 1;
  while (i < text.length && stack.length) {
    const depth = stack.at(-1)!;
    const ch = text[i]!;
    if (depth === 0) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"') { stack.pop(); i++; continue; }
      if (text.startsWith('$${', i) || text.startsWith('%%{', i)) {
        literal = false; i += 3; continue;
      }
      if (text.startsWith('${', i) || text.startsWith('%{', i)) {
        literal = false; stack.push(1); i += 2; continue;
      }
    } else {
      const end = commentEnd(text, i) ?? heredocEnd(text, i);
      if (end !== undefined) { i = end; continue; }
      if (ch === '"') stack.push(0);
      else if (ch === '{') stack[stack.length - 1] = depth + 1;
      else if (ch === '}') {
        if (depth === 1) stack.pop();
        else stack[stack.length - 1] = depth - 1;
      }
    }
    i++;
  }
  if (literal && !stack.length) {
    // Ordinary HCL quoted strings share the JSON escape notation used by cron/zone literals.
    try { return { end: i, value: JSON.parse(text.slice(start, i)) as string }; }
    catch { /* Malformed or unsupported escape; don't guess the value. */ }
  }
  return { end: Math.min(i, text.length) };
}

/** Lightweight HCL lexer, limited to the syntax needed to locate literal attributes. */
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) { if (ch === '\n') line++; i++; continue; }
    const startLine = line;
    const start = i;
    const comment = commentEnd(text, i);
    const heredoc = comment === undefined ? heredocEnd(text, i) : undefined;
    let kind: Token['kind'] = 'other';
    let value: string | undefined;
    if (comment !== undefined || heredoc !== undefined) {
      i = comment ?? heredoc!;
    } else if (ch === '"') {
      ({ end: i, value } = quotedToken(text, start));
      kind = 'string';
    } else if (/[A-Za-z_]/.test(ch)) {
      i++;
      while (i < text.length && /[\w-]/.test(text[i]!)) i++;
      kind = 'word'; value = text.slice(start, i);
    } else {
      i++; kind = 'symbol'; value = ch;
    }
    line += (text.slice(start, i).match(/\n/g) ?? []).length;
    if (comment === undefined) tokens.push({ kind, value, line: startLine, endLine: line });
  }
  return tokens;
}

function symbol(token: Token | undefined, value: string): boolean {
  return token?.kind === 'symbol' && token.value === value;
}

function label(token: Token | undefined): string | undefined {
  return token?.kind === 'string' || token?.kind === 'word' ? token.value : undefined;
}

interface Attribute {
  value?: string;
  line: number;
}

/** Read literal direct attributes, ignoring nested blocks, object and list expressions. */
function readResource(tokens: Token[], open: number): {
  end: number;
  attributes: Map<string, Attribute>;
} | undefined {
  const attributes = new Map<string, Attribute>();
  const nesting = ['}'];
  for (let i = open + 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (nesting.length === 1 && token.kind === 'word' &&
        (token.value === 'schedule' || token.value === 'time_zone' || token.value === 'schedule_expression') &&
        (i === open + 1 || token.line > tokens[i - 1]!.endLine) && symbol(tokens[i + 1], '=')) {
      const raw = tokens[i + 2];
      const next = tokens[i + 3];
      const wholeLiteral = raw?.kind === 'string' &&
        (symbol(next, '}') || !next || next.line > raw.endLine);
      // A present-but-computed timezone may not safely be interpreted as UTC.
      attributes.set(token.value, { value: wholeLiteral ? raw.value : undefined, line: token.line });
    }
    if (token.kind !== 'symbol') continue;
    if (token.value === '{') nesting.push('}');
    else if (token.value === '[') nesting.push(']');
    else if (token.value === '(') nesting.push(')');
    else if (token.value === nesting.at(-1)) {
      nesting.pop();
      if (!nesting.length) return { end: i, attributes };
    }
  }
  return; // Incomplete resource: don't extract a partial block.
}

export const terraformExtractor: Extractor = {
  id: 'terraform',
  name: 'Terraform',

  matches(relativePath) { return /\.tf$/i.test(relativePath); },

  extract(content, file) {
    const entries: CronJobEntry[] = [];
    const tokens = tokenize(content);
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (!depth && token.kind === 'word' && token.value === 'resource' && symbol(tokens[i + 3], '{')) {
        const type = label(tokens[i + 1]);
        const jobName = label(tokens[i + 2]);
        if (type && jobName && (type === 'google_cloud_scheduler_job' || type === 'aws_cloudwatch_event_rule')) {
          const resource = readResource(tokens, i + 3);
          if (!resource) break;
          i = resource.end;
          const google = type === 'google_cloud_scheduler_job';
          const schedule = resource.attributes.get(google ? 'schedule' : 'schedule_expression');
          if (!schedule?.value) continue;
          const expression = google ? schedule.value : normalizeAwsCron(schedule.value);
          if (!expression || /^(?:rate|at)\(/.test(expression)) continue;
          const zone = google ? resource.attributes.get('time_zone') : undefined;
          if (zone && (!zone.value || !isValidTimeZone(zone.value))) continue;
          entries.push({
            platform: 'terraform', file, expression, line: schedule.line, jobName,
            timeZone: zone?.value ?? 'UTC',
            timeZoneSource: zone ? 'explicit' : 'platform-default',
          });
          continue;
        }
      }
      if (symbol(token, '{')) depth++;
      else if (symbol(token, '}')) depth = Math.max(0, depth - 1);
    }
    return entries;
  },
};
