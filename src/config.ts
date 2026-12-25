import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CronvetConfig {
  timeZone?: string;
  year?: number;
  strict?: boolean;
  ignoreRules?: string[];
  /** Path prefixes or simple glob patterns (e.g. "examples/**", "fixtures/") to skip when scanning. */
  exclude?: string[];
}

export const CONFIG_FILENAMES = ['.cronvetrc.json', 'cronvet.config.json'] as const;

/**
 * Load `.cronvetrc.json` or `cronvet.config.json` from `rootDir` if present.
 * Returns an empty config object when no config file exists.
 */
export function loadProjectConfig(rootDir: string): {
  config: CronvetConfig;
  configPath?: string;
} {
  for (const name of CONFIG_FILENAMES) {
    const fullPath = join(rootDir, name);
    if (!existsSync(fullPath)) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON in ${name}: ${msg}`);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Invalid ${name}: expected a top-level JSON object.`);
    }

    const obj = parsed as Record<string, unknown>;
    const config: CronvetConfig = {};

    if (typeof obj.timeZone === 'string' && obj.timeZone.trim()) {
      config.timeZone = obj.timeZone.trim();
    }
    if (typeof obj.year === 'number' && Number.isInteger(obj.year)) {
      config.year = obj.year;
    }
    if (typeof obj.strict === 'boolean') {
      config.strict = obj.strict;
    }
    if (Array.isArray(obj.ignoreRules)) {
      config.ignoreRules = obj.ignoreRules.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      );
    }
    if (Array.isArray(obj.exclude)) {
      config.exclude = obj.exclude.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      );
    }

    return { config, configPath: fullPath };
  }

  return { config: {} };
}

/**
 * Match a POSIX relative path against simple user exclude patterns (`*`, `**`, or directory prefix).
 */
export function matchesExcludePattern(relativePath: string, pattern: string): boolean {
  const normPath = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const normPattern = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normPattern) return false;

  if (normPath === normPattern || normPath.startsWith(`${normPattern}/`)) {
    return true;
  }

  const regexStr = normPattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '<<GLOBSTAR>>')
    .replace(/\*/g, '[^/]*')
    .replace(/<<GLOBSTAR>>/g, '.*');

  return new RegExp(`^${regexStr}$`).test(normPath);
}
