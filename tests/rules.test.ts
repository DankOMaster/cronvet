import { describe, expect, it } from 'vitest';
import { lintJobs } from '../src/index.js';
import type { CronJobEntry } from '../src/types.js';

function makeJob(overrides: Partial<CronJobEntry>): CronJobEntry {
  return {
    expression: '15 6 * * *',
    platform: 'generic',
    file: 'schedules.yml',
    line: 1,
    timeZone: 'UTC',
    timeZoneSource: 'platform-default',
    ...overrides,
  };
}

describe('cronvet lint rules (CV001–CV006)', () => {
  it('CV001 catches invalid syntax', () => {
    const res = lintJobs([makeJob({ expression: '99 * * * *' })]);
    expect(res.diagnostics.some((d) => d.ruleId === 'CV001' && d.severity === 'error')).toBe(true);
  });

  it('CV002 catches impossible dates like Feb 30 and notes Feb 29', () => {
    const impossible = lintJobs([makeJob({ expression: '0 0 30 2 *' })]);
    expect(impossible.diagnostics.some((d) => d.ruleId === 'CV002' && d.severity === 'error')).toBe(true);

    const leapDay = lintJobs([makeJob({ expression: '0 0 29 2 *' })]);
    expect(leapDay.diagnostics.some((d) => d.ruleId === 'CV002' && d.severity === 'info')).toBe(true);
  });

  it('CV003 catches the POSIX day-of-month + day-of-week OR trap', () => {
    const res = lintJobs([makeJob({ expression: '0 9 13 * 5' })]);
    expect(res.diagnostics.some((d) => d.ruleId === 'CV003' && d.severity === 'warning')).toBe(true);
  });

  it('CV004 catches DST spring-forward skips, fall-back overlaps, and UTC-to-local drift', () => {
    const skip = lintJobs(
      [
        makeJob({
          expression: '30 2 * * *',
          timeZone: 'America/New_York',
          timeZoneSource: 'explicit',
        }),
      ],
      { year: 2026 },
    );
    expect(
      skip.diagnostics.some(
        (d) => d.ruleId === 'CV004' && d.severity === 'warning' && d.message.includes('spring-forward'),
      ),
    ).toBe(true);

    const utcDrift = lintJobs(
      [
        makeJob({
          expression: '0 9 * * 1-5',
          platform: 'github-actions',
          timeZone: 'UTC',
          timeZoneSource: 'platform-default',
        }),
      ],
      { timeZone: 'America/New_York', year: 2026 },
    );
    expect(
      utcDrift.diagnostics.some(
        (d) => d.ruleId === 'CV004' && d.severity === 'info' && d.message.includes('shifts in America/New_York'),
      ),
    ).toBe(true);
  });

  it('CV005 catches 6-field cron, @aliases, and <5m intervals on GitHub Actions', () => {
    const sixField = lintJobs([
      makeJob({ expression: '0 */5 * * * *', platform: 'github-actions' }),
    ]);
    expect(sixField.diagnostics.some((d) => d.ruleId === 'CV005' && d.severity === 'error')).toBe(true);

    const alias = lintJobs([makeJob({ expression: '@daily', platform: 'vercel' })]);
    expect(alias.diagnostics.some((d) => d.ruleId === 'CV005' && d.severity === 'error')).toBe(true);

    const tooFast = lintJobs([
      makeJob({ expression: '*/2 * * * *', platform: 'github-actions' }),
    ]);
    expect(tooFast.diagnostics.some((d) => d.ruleId === 'CV005' && d.severity === 'warning')).toBe(true);
  });

  it('CV006 detects thundering-herd collisions across files', () => {
    const res = lintJobs([
      makeJob({ expression: '0 0 * * *', file: '.github/workflows/a.yml', line: 4 }),
      makeJob({ expression: '0 0 * * *', file: 'vercel.json', line: 6 }),
    ]);
    expect(res.diagnostics.some((d) => d.ruleId === 'CV006' && d.severity === 'warning')).toBe(true);
  });

  it('CV007 detects exact duplicate schedules in the same file/target', () => {
    const res = lintJobs([
      makeJob({ expression: '0 0 * * *', file: '.github/workflows/sync.yml', line: 4, jobName: 'Sync' }),
      makeJob({ expression: '@daily', file: '.github/workflows/sync.yml', line: 5, jobName: 'Sync' }),
    ]);
    expect(res.diagnostics.some((d) => d.ruleId === 'CV007' && d.severity === 'warning')).toBe(true);
  });

  it('respects ignoreRules', () => {
    const res = lintJobs(
      [
        makeJob({ expression: '0 0 * * *', file: 'a.yml', line: 1 }),
        makeJob({ expression: '0 0 * * *', file: 'b.yml', line: 1 }),
      ],
      { ignoreRules: ['CV006'] },
    );
    expect(res.diagnostics.some((d) => d.ruleId === 'CV006')).toBe(false);
  });
});
