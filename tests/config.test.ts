import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkProject, loadProjectConfig, matchesExcludePattern } from '../src/index.js';

describe('project config (.cronvetrc.json) and exclude globs', () => {
  it('matches directory prefixes and glob patterns cleanly', () => {
    expect(matchesExcludePattern('examples/demo/vercel.json', 'examples/**')).toBe(true);
    expect(matchesExcludePattern('examples/vercel.json', 'examples')).toBe(true);
    expect(matchesExcludePattern('src/vercel.json', 'examples/**')).toBe(false);
    expect(matchesExcludePattern('apps/a/wrangler.toml', 'apps/*/wrangler.toml')).toBe(true);
  });

  it('loads .cronvetrc.json and applies ignoreRules, timeZone, and exclude patterns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-cfg-'));
    try {
      mkdirSync(join(dir, 'examples'), { recursive: true });
      writeFileSync(
        join(dir, '.cronvetrc.json'),
        JSON.stringify(
          {
            timeZone: 'America/New_York',
            ignoreRules: ['CV006'],
            exclude: ['examples/**'],
          },
          null,
          2,
        ),
      );
      // Ignored file inside examples/ with an invalid expression
      writeFileSync(
        join(dir, 'examples', 'vercel.json'),
        JSON.stringify({ crons: [{ path: '/api/bad', schedule: '99 * * * *' }] }),
      );
      // Active file at root
      writeFileSync(
        join(dir, 'vercel.json'),
        JSON.stringify({
          crons: [
            { path: '/api/a', schedule: '0 9 * * 1-5' },
            { path: '/api/b', schedule: '0 9 * * 1-5' },
          ],
        }),
      );

      const loaded = loadProjectConfig(dir);
      expect(loaded.config.timeZone).toBe('America/New_York');

      const result = checkProject(dir, { year: 2026 });
      expect(result.filesScanned).toBe(1);
      expect(result.errorCount).toBe(0);
      // CV006 ignored via config
      expect(result.diagnostics.some((d) => d.ruleId === 'CV006')).toBe(false);
      // CV004 info fired because config set timeZone: America/New_York
      expect(result.diagnostics.some((d) => d.ruleId === 'CV004')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
