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

describe('cronvet lint rules (CV001–CV008)', () => {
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

  it('CV008 catches uneven wildcard minute steps (*/7, */45, */70) with firing values and divisor hints', () => {
    const step45 = lintJobs([makeJob({ expression: '*/45 * * * *' })]);
    const d45 = step45.diagnostics.find((d) => d.ruleId === 'CV008');
    expect(d45).toBeDefined();
    expect(d45!.severity).toBe('warning');
    expect(d45!.message).toContain('*/45');
    expect(d45!.message).toContain('45m');
    expect(d45!.message).toContain('15m');
    expect(d45!.hint).toContain(':00, :45');
    expect(d45!.hint).toContain('*/30');

    const step7 = lintJobs([makeJob({ expression: '*/7 * * * *' })]);
    const d7 = step7.diagnostics.find((d) => d.ruleId === 'CV008');
    expect(d7).toBeDefined();
    expect(d7!.message).toContain('7m');
    expect(d7!.message).toContain('4m');
    expect(d7!.hint).toContain(':00, :07, :14, :21, :28, :35, :42, :49, :56');
    expect(d7!.hint).toContain('*/6 or */10');

    const step70 = lintJobs([makeJob({ expression: '*/70 * * * *' })]);
    const d70 = step70.diagnostics.find((d) => d.ruleId === 'CV008');
    expect(d70).toBeDefined();
    expect(d70!.message).toContain('exceeds 60');
    expect(d70!.hint).toContain(':00');
  });

  it('CV008 catches uneven wildcard hour steps (*/5, */7, */30) and ignores clean divisors or explicit ranges', () => {
    const step5 = lintJobs([makeJob({ expression: '15 */5 * * *' })]);
    const d5 = step5.diagnostics.find((d) => d.ruleId === 'CV008');
    expect(d5).toBeDefined();
    expect(d5!.severity).toBe('warning');
    expect(d5!.message).toContain('*/5');
    expect(d5!.message).toContain('5h');
    expect(d5!.message).toContain('4h');
    expect(d5!.hint).toContain('00:15, 05:15, 10:15, 15:15, 20:15');
    expect(d5!.hint).toContain('*/4 or */6');

    const step7 = lintJobs([makeJob({ expression: '0 */7 * * *' })]);
    const d7 = step7.diagnostics.find((d) => d.ruleId === 'CV008');
    expect(d7).toBeDefined();
    expect(d7!.message).toContain('7h');
    expect(d7!.message).toContain('3h');
    expect(d7!.hint).toContain('*/6 or */8');

    const step30 = lintJobs([makeJob({ expression: '0 */30 * * *' })]);
    const d30 = step30.diagnostics.find((d) => d.ruleId === 'CV008');
    expect(d30).toBeDefined();
    expect(d30!.message).toContain('exceeds 24');

    // Both minute and hour uneven -> emits two CV008 diagnostics
    const both = lintJobs([makeJob({ expression: '*/7 */5 * * *' })]);
    expect(both.diagnostics.filter((d) => d.ruleId === 'CV008')).toHaveLength(2);

    // Clean divisors and explicit ranges should NOT trigger CV008
    const clean = lintJobs([
      makeJob({ expression: '*/15 * * * *' }),
      makeJob({ expression: '*/10 * * * *' }),
      makeJob({ expression: '0 */6 * * *' }),
      makeJob({ expression: '0 */4 * * *' }),
      makeJob({ expression: '0-30/7 * * * *' }),
      makeJob({ expression: '5/15 * * * *' }),
    ]);
    expect(clean.diagnostics.some((d) => d.ruleId === 'CV008')).toBe(false);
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
