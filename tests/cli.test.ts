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

  it('initializes .cronvetrc.json with `cronvet init` and refuses overwrite without --force', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-init-test-'));
    try {
      writeFileSync(
        join(dir, 'netlify.toml'),
        ['[functions."digest"]', '  schedule = "0 9 * * 1-5"'].join('\n'),
      );

      const first = captureCli(['init', dir, '--tz', 'America/New_York', '--strict']);
      expect(first.code).toBe(0);
      expect(first.stdout).toContain('Created');
      expect(first.stdout).toContain('netlify');

      const configPath = join(dir, '.cronvetrc.json');
      expect(existsSync(configPath)).toBe(true);
      const written = JSON.parse(readFileSync(configPath, 'utf8')) as {
        timeZone: string;
        strict: boolean;
        ignoreRules: string[];
        exclude: string[];
      };
      expect(written).toEqual({
        timeZone: 'America/New_York',
        strict: true,
        ignoreRules: [],
        exclude: [],
      });

      // Second run without --force must exit 1 and preserve existing config
      const conflict = captureCli(['init', dir, '--tz', 'Europe/London']);
      expect(conflict.code).toBe(1);
      expect(conflict.stderr).toContain('already exists');
      expect(conflict.stderr).toContain('--force');
      const stillOriginal = JSON.parse(readFileSync(configPath, 'utf8')) as { timeZone: string };
      expect(stillOriginal.timeZone).toBe('America/New_York');

      // With --force it overwrites cleanly
      const forced = captureCli(['init', dir, '--tz', 'Europe/London', '--force']);
      expect(forced.code).toBe(0);
      const updated = JSON.parse(readFileSync(configPath, 'utf8')) as {
        timeZone: string;
        strict: boolean;
      };
      expect(updated.timeZone).toBe('Europe/London');
      expect(updated.strict).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('respects --fail-on <error|warning|info|none> thresholds cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-failon-test-'));
    try {
      // Case 1: Only an info diagnostic (GitHub Actions top-of-hour :00 advisory)
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(dir, '.github', 'workflows', 'hourly.yml'),
        ['name: Hourly', 'on:', '  schedule:', "    - cron: '0 9 * * 1-5'"].join('\n'),
      );

      expect(captureCli(['check', dir]).code).toBe(0);
      expect(captureCli(['check', dir, '--fail-on', 'error']).code).toBe(0);
      expect(captureCli(['check', dir, '--fail-on', 'warning']).code).toBe(0);
      expect(captureCli(['check', dir, '--fail-on', 'info']).code).toBe(1);
      expect(captureCli(['check', dir, '--fail-on', 'none']).code).toBe(0);

      // Case 2: Add a warning diagnostic (CV008 uneven step */45)
      writeFileSync(
        join(dir, 'netlify.toml'),
        ['[functions."uneven"]', '  schedule = "*/45 * * * *"'].join('\n'),
      );

      expect(captureCli(['check', dir, '--fail-on', 'error']).code).toBe(0);
      expect(captureCli(['check', dir, '--fail-on', 'warning']).code).toBe(1);
      expect(captureCli(['check', dir, '--fail-on', 'info']).code).toBe(1);
      expect(captureCli(['check', dir, '--fail-on', 'none']).code).toBe(0);

      // Case 3: Add an error diagnostic (CV002 impossible date) + strict config
      writeFileSync(
        join(dir, '.cronvetrc.json'),
        JSON.stringify({ strict: true }, null, 2),
      );
      writeFileSync(
        join(dir, 'vercel.json'),
        JSON.stringify({ crons: [{ path: '/api/bad', schedule: '0 0 30 2 *' }] }),
      );

      expect(captureCli(['check', dir, '--fail-on', 'error']).code).toBe(1);
      expect(captureCli(['check', dir, '--fail-on', 'warning']).code).toBe(1);
      expect(captureCli(['check', dir, '--fail-on', 'info']).code).toBe(1);
      expect(captureCli(['check', dir, '--fail-on', 'none']).code).toBe(0);

      // Invalid --fail-on value exits 2
      const invalid = captureCli(['check', dir, '--fail-on', 'bogus']);
      expect(invalid.code).toBe(2);
      expect(invalid.stderr).toContain('Unknown --fail-on');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists discovered schedules in pretty, json, and markdown formats with --platform filtering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-list-test-'));
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(dir, '.github', 'workflows', 'ci.yml'),
        ['name: Nightly', 'on:', '  schedule:', "    - cron: '15 3 * * *'"].join('\n'),
      );
      writeFileSync(
        join(dir, 'crontab'),
        ['CRON_TZ=America/New_York', '0 9 * * 1-5 /usr/local/bin/report'].join('\n'),
      );

      const pretty = captureCli(['list', dir, '--tz', 'UTC']);
      expect(pretty.code).toBe(0);
      expect(pretty.stdout).toContain('found 2 schedule(s)');
      expect(pretty.stdout).toContain('15 3 * * *');
      expect(pretty.stdout).toContain('0 9 * * 1-5');

      const filtered = captureCli(['list', dir, '--platform', 'crontab', '--format', 'json']);
      expect(filtered.code).toBe(0);
      const parsed = JSON.parse(filtered.stdout) as {
        schedules: Array<{ platform: string; expression: string; timeZone: string }>;
      };
      expect(parsed.schedules).toHaveLength(1);
      expect(parsed.schedules[0]).toMatchObject({
        platform: 'crontab',
        expression: '0 9 * * 1-5',
        timeZone: 'America/New_York',
      });

      writeFileSync(
        join(dir, 'serverless.yml'),
        'functions:\n  sync:\n    events:\n      - schedule: cron(0 2 * * ? *)\n',
      );
      const serverless = captureCli([
        'list', dir, '--platform', 'serverless', '--tz', 'America/New_York', '--format', 'json',
      ]);
      expect(JSON.parse(serverless.stdout).schedules).toMatchObject([
        { jobName: 'sync', expression: '0 2 * * *', timeZone: 'UTC' },
      ]);

      const md = captureCli(['list', dir, '--format', 'markdown']);
      expect(md.code).toBe(0);
      expect(md.stdout).toContain('## cronvet Schedule Inventory');
      expect(md.stdout).toContain('| Location | Platform | Expression | Timezone | Next Run | Meaning |');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Nomad CLI', () => {
  it('detects jobspecs through list and check, keeping the effective schedule timezone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-nomad-'));
    try {
      writeFileSync(join(dir, 'nightly.nomad.hcl'), [
        'job "utc" {',
        '  periodic { cron = "30 2 * * *" }',
        '}',
        'job "local" {',
        '  periodic {',
        '    crons = ["30 2 * * *", "0 9 * * *"]',
        '    time_zone = "America/New_York"',
        '  }',
        '}',
      ].join('\n'));
      const listed = captureCli(['list', dir, '--platform', 'nomad', '--tz', 'Europe/London', '--format', 'json']);
      expect(listed.code).toBe(0);
      expect(JSON.parse(listed.stdout)).toMatchObject({
        filesScanned: 1,
        schedules: [
          { platform: 'nomad', jobName: 'utc', expression: '30 2 * * *', line: 2, timeZone: 'UTC' },
          { platform: 'nomad', jobName: 'local', expression: '30 2 * * *', line: 6, timeZone: 'America/New_York' },
          { platform: 'nomad', jobName: 'local', expression: '0 9 * * *', line: 6, timeZone: 'America/New_York' },
        ],
      });
      const checked = captureCli(['check', dir, '--format', 'json', '--year', '2026']);
      expect(checked.code).toBe(0);
      expect(JSON.parse(checked.stdout).diagnostics).toContainEqual(expect.objectContaining({
        ruleId: 'CV004', line: 6, severity: 'warning', platform: 'nomad',
      }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
