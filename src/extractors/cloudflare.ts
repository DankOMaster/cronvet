import type { CronJobEntry, Extractor } from '../types.js';

/**
 * Strip `//` and `/* ... *\/` comments plus trailing commas from JSONC
 * while preserving strings untouched (so cron strings like `*\/5` are never corrupted!).
 */
export function stripJsonc(input: string): string {
  let out = '';
  let inString = false;
  let escapeNext = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') {
        i++;
      }
      continue;
    }

    // Block comment (preserve newlines so line counts stay intact if needed)
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        if (input[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  // Remove trailing commas before `]` or `}`
  return out.replace(/,\s*([}\]])/g, '$1');
}

function extractFromWranglerToml(
  content: string,
  relativePath: string,
): CronJobEntry[] {
  const lines = content.split(/\r?\n/);
  const entries: CronJobEntry[] = [];

  let currentSection = '';
  let inCronsArray = false;

  const isTriggersSection = (section: string): boolean =>
    section === 'triggers' || /^env\.[^.]+\.triggers$/i.test(section);

  const sectionLabel = (section: string): string => {
    const envMatch = section.match(/^env\.([^.]+)\.triggers$/i);
    return envMatch ? `env.${envMatch[1]}` : 'default';
  };

  const parseStringsFromLine = (segment: string, lineNumber: number): void => {
    // Strip TOML `#` comment outside quotes
    let clean = '';
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < segment.length; i++) {
      const ch = segment[i]!;
      if (quote) {
        clean += ch;
        if (ch === quote && segment[i - 1] !== '\\') quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        clean += ch;
      } else if (ch === '#') {
        break;
      } else {
        clean += ch;
      }
    }

    const regex = /"([^"]*)"|'([^']*)'/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(clean)) !== null) {
      const expr = (m[1] ?? m[2] ?? '').trim();
      entries.push({
        expression: expr,
        platform: 'cloudflare-workers',
        file: relativePath,
        line: lineNumber,
        jobName: sectionLabel(currentSection),
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // TOML section header `[triggers]` or `[env.prod.triggers]`
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]/);
    if (sectionMatch && !inCronsArray) {
      currentSection = sectionMatch[1]!.trim();
      continue;
    }

    if (!isTriggersSection(currentSection)) {
      continue;
    }

    if (!inCronsArray) {
      const cronsStart = trimmed.match(/^crons\s*=\s*\[(.*)$/);
      if (cronsStart) {
        const rest = cronsStart[1]!;
        const closeIdx = rest.indexOf(']');
        if (closeIdx !== -1) {
          parseStringsFromLine(rest.slice(0, closeIdx), i + 1);
        } else {
          parseStringsFromLine(rest, i + 1);
          inCronsArray = true;
        }
      }
    } else {
      const closeIdx = trimmed.indexOf(']');
      if (closeIdx !== -1) {
        parseStringsFromLine(trimmed.slice(0, closeIdx), i + 1);
        inCronsArray = false;
      } else {
        parseStringsFromLine(trimmed, i + 1);
      }
    }
  }

  return entries;
}

interface WranglerJson {
  triggers?: { crons?: unknown };
  env?: Record<string, { triggers?: { crons?: unknown } }>;
}

function findLineForStringLiteral(
  lines: string[],
  value: string,
  startFromLineIndex: number,
): number {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`"${escaped}"`);
  for (let i = startFromLineIndex; i < lines.length; i++) {
    if (pattern.test(lines[i]!)) {
      return i + 1;
    }
  }
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i]!)) {
      return i + 1;
    }
  }
  return 1;
}

function extractFromWranglerJson(
  content: string,
  relativePath: string,
): CronJobEntry[] {
  let parsed: WranglerJson;
  try {
    parsed = JSON.parse(stripJsonc(content)) as WranglerJson;
  } catch {
    return [];
  }

  const lines = content.split(/\r?\n/);
  const entries: CronJobEntry[] = [];
  let searchOffset = 0;

  const collect = (crons: unknown, label: string): void => {
    if (!Array.isArray(crons)) return;
    for (const item of crons) {
      if (typeof item !== 'string') continue;
      const line = findLineForStringLiteral(lines, item, searchOffset);
      searchOffset = line;
      entries.push({
        expression: item.trim(),
        platform: 'cloudflare-workers',
        file: relativePath,
        line,
        jobName: label,
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      });
    }
  };

  collect(parsed?.triggers?.crons, 'default');
  if (parsed?.env && typeof parsed.env === 'object') {
    for (const [envName, envCfg] of Object.entries(parsed.env)) {
      collect(envCfg?.triggers?.crons, `env.${envName}`);
    }
  }

  return entries;
}

/**
 * Extracts cron trigger schedules from Cloudflare Workers `wrangler.toml`,
 * `wrangler.json`, and `wrangler.jsonc`.
 */
export const cloudflareExtractor: Extractor = {
  id: 'cloudflare-workers',
  name: 'Cloudflare Workers',

  matches(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    return /(^|\/)wrangler\.(toml|jsonc?)$/i.test(normalized);
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    if (/\.toml$/i.test(relativePath)) {
      return extractFromWranglerToml(content, relativePath);
    }
    return extractFromWranglerJson(content, relativePath);
  },
};
