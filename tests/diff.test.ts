import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import {
  calculateScheduleBudget,
  diffGitSchedules,
  diffSchedules,
  estimateMonthlyRuns,
  parseCron,
} from '../src/index.js';
import type { CronJobEntry } from '../src/types.js';

describe('schedule diff & execution budget', () => {
  it('computes exact monthly run counts for daily, hourly, and 15-minute schedules', () => {
    const daily = parseCron('0 0 * * *');
    const hourly = parseCron('0 * * * *');
    const quarter = parseCron('*/15 * * * *');
    expect(daily.ok && hourly.ok && quarter.ok).toBe(true);
    if (!daily.ok || !hourly.ok || !quarter.ok) return;

    // June 2026 has 30 days
    expect(estimateMonthlyRuns(daily.cron, { year: 2026, month: 6 })).toBe(30);
    expect(estimateMonthlyRuns(hourly.cron, { year: 2026, month: 6 })).toBe(720);
    expect(estimateMonthlyRuns(quarter.cron, { year: 2026, month: 6 })).toBe(2880);
  });

  it('diffs base vs head jobs, reporting added, modified, removed, run delta, and new diagnostics', () => {
    const baseJobs: CronJobEntry[] = [
      {
        expression: '0 9 * * *',
        platform: 'github-actions',
        file: '.github/workflows/daily.yml',
        line: 4,
        jobName: 'Daily',
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      },
      {
        expression: '0 0 * * 0',
        platform: 'vercel',
        file: 'vercel.json',
        line: 3,
        jobName: '/api/weekly',
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      },
    ];

    const headJobs: CronJobEntry[] = [
      {
        // Changed from daily (30/mo) to hourly (720/mo)
        expression: '0 * * * *',
        platform: 'github-actions',
        file: '.github/workflows/daily.yml',
        line: 4,
        jobName: 'Daily',
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      },
      {
        // Newly added wildcard-minute trap (CV009!)
        expression: '* 9 * * *',
        platform: 'cloudflare-workers',
        file: 'wrangler.toml',
        line: 5,
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      },
    ];

    const diff = diffSchedules(baseJobs, headJobs, { year: 2026, month: 6 });
    expect(diff.added).toHaveLength(1);
    expect(diff.removed).toHaveLength(1);
    expect(diff.modified).toHaveLength(1);
    expect(diff.modified[0]!.monthlyRunsDelta).toBe(690);
    expect(diff.newDiagnostics.some((d) => d.ruleId === 'CV009')).toBe(true);
  });

  it('diffs real git refs against working tree and runs cronvet diff & budget CLI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-git-diff-'));
    try {
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });

      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(dir, '.github', 'workflows', 'sync.yml'),
        'name: Sync\non:\n  schedule:\n    - cron: "0 0 * * *"\n',
        'utf8',
      );
      execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'initial'], { cwd: dir, stdio: 'ignore' });

      // Modify working tree to run every 15 minutes instead of daily
      writeFileSync(
        join(dir, '.github', 'workflows', 'sync.yml'),
        'name: Sync\non:\n  schedule:\n    - cron: "*/15 * * * *"\n',
        'utf8',
      );

      const diff = diffGitSchedules(dir, { baseRef: 'HEAD', year: 2026, month: 6 });
      expect(diff.modified).toHaveLength(1);
      expect(diff.monthlyRunsDelta).toBe(2850);

      const mdOut: string[] = [];
      const diffCode = runCli(['diff', 'HEAD', '--dir', dir, '--format', 'markdown'], {
        stdout: (m) => mdOut.push(m),
        stderr: () => {},
      });
      expect(diffCode).toBe(0);
      expect(mdOut.join('\n')).toContain('## cronvet Schedule Diff');
      expect(mdOut.join('\n')).toContain('MODIFIED');

      const budgetOut: string[] = [];
      const budgetCode = runCli(['budget', dir, '--format', 'json'], {
        stdout: (m) => budgetOut.push(m),
        stderr: () => {},
      });
      expect(budgetCode).toBe(0);
      const budget = JSON.parse(budgetOut.join('\n'));
      expect(budget.totalJobs).toBe(1);
      expect(budget.totalMonthlyRuns).toBe(2880);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('aggregates schedule budget across multiple platforms', () => {
    const budget = calculateScheduleBudget(
      [
        { expression: '0 0 * * *', platform: 'vercel', file: 'vercel.json', line: 2, timeZone: 'UTC', timeZoneSource: 'platform-default' },
        { expression: '0 * * * *', platform: 'vercel', file: 'vercel.json', line: 3, timeZone: 'UTC', timeZoneSource: 'platform-default' },
        { expression: '*/30 * * * *', platform: 'cloudflare-workers', file: 'wrangler.toml', line: 4, timeZone: 'UTC', timeZoneSource: 'platform-default' },
      ],
      { year: 2026, month: 6 },
    );
    expect(budget.totalJobs).toBe(3);
    expect(budget.totalMonthlyRuns).toBe(30 + 720 + 1440);
    expect(budget.byPlatform).toHaveLength(2);
    expect(budget.byPlatform[0]!.platform).toBe('cloudflare-workers');
  });
});
