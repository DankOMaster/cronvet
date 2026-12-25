import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';

function captureCli(argv: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = runCli(argv, {
    stdout: (m) => stdout.push(m),
    stderr: (m) => stderr.push(m),
    isTty: false,
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

describe('cronvet CLI', () => {
  it('explains expressions and reports DST hazards', () => {
    const res = captureCli(['explain', '30 2 * * *', '--tz', 'America/New_York', '--year', '2026']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('At 02:30');
    expect(res.stdout).toContain('2026-03-08 02:30');
    expect(res.stdout).toContain('SKIPPED');
  });

  it('prints upcoming runs for `next`', () => {
    const res = captureCli(['next', '0 9 * * 1-5', '--count', '3', '--tz', 'UTC']);
    expect(res.code).toBe(0);
    expect(res.stdout.trim().split('\n')).toHaveLength(3);
  });

  it('scans a temporary repository and outputs pretty, json, and github formats', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-cli-test-'));
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(dir, '.github', 'workflows', 'sync.yml'),
        [
          'name: Sync',
          'on:',
          '  schedule:',
          "    - cron: '0 0 30 2 *'",
          "    - cron: '0 0 * * *'",
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'vercel.json'),
        JSON.stringify({ crons: [{ path: '/api/nightly', schedule: '0 0 * * *' }] }, null, 2),
      );

      const pretty = captureCli(['check', dir]);
      expect(pretty.code).toBe(1); // CV002 impossible date error
      expect(pretty.stdout).toContain('CV002');
      expect(pretty.stdout).toContain('CV006');

      const github = captureCli(['check', dir, '--format', 'github']);
      expect(github.code).toBe(1);
      expect(github.stdout).toContain('::error file=.github/workflows/sync.yml,line=4::[CV002]');

      const md = captureCli(['check', dir, '--format', 'markdown']);
      expect(md.code).toBe(1);
      expect(md.stdout).toContain('## cronvet Schedule Audit');
      expect(md.stdout).toContain('| **ERROR** | `CV002` |');

      const sarif = captureCli(['check', dir, '--format', 'sarif']);
      expect(sarif.code).toBe(1);
      const sarifParsed = JSON.parse(sarif.stdout) as {
        version: string;
        runs: Array<{ results: Array<{ ruleId: string; level: string }> }>;
      };
      expect(sarifParsed.version).toBe('2.1.0');
      expect(sarifParsed.runs[0]!.results.some((r) => r.ruleId === 'CV002' && r.level === 'error')).toBe(true);

      const json = captureCli(['check', dir, '--format', 'json']);
      expect(json.code).toBe(1);
      const parsed = JSON.parse(json.stdout) as { errorCount: number; warningCount: number };
      expect(parsed.errorCount).toBe(1);
      expect(parsed.warningCount).toBeGreaterThanOrEqual(1);

      const reportFile = join(dir, 'out', 'timeline.html');
      const reportRes = captureCli([
        'report',
        dir,
        '--out',
        reportFile,
        '--tz',
        'America/New_York',
        '--year',
        '2026',
      ]);
      expect(reportRes.code).toBe(0);
      expect(existsSync(reportFile)).toBe(true);
      const html = readFileSync(reportFile, 'utf8');
      expect(html).toContain('cronvet-data');
      expect(html).toContain('America/New_York');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
