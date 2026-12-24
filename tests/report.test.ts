import { describe, expect, it } from 'vitest';
import { buildReportData, generateHtmlReport, lintJobs } from '../src/index.js';
import type { CronJobEntry } from '../src/types.js';

describe('cronvet HTML timeline report', () => {
  it('computes collision slots, DST windows, and safe self-contained HTML', () => {
    const jobs: CronJobEntry[] = [
      {
        expression: '30 2 * * *',
        platform: 'kubernetes',
        file: 'k8s/billing.yaml',
        line: 12,
        jobName: 'billing-nightly',
        timeZone: 'America/New_York',
        timeZoneSource: 'explicit',
      },
      {
        expression: '0 0 * * *',
        platform: 'github-actions',
        file: '.github/workflows/a.yml',
        line: 5,
        jobName: 'Sync A',
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      },
      {
        expression: '0 0 * * *',
        platform: 'vercel',
        file: 'vercel.json',
        line: 8,
        jobName: '/api/cleanup',
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      },
    ];

    const result = lintJobs(jobs, { year: 2026, timeZone: 'America/New_York' });
    const data = buildReportData(result, { year: 2026, timeZone: 'America/New_York' });

    expect(data.jobs).toHaveLength(3);
    expect(data.dstHazardCount).toBeGreaterThanOrEqual(1);
    expect(data.dstWindows.some((w) => w.timeZone === 'America/New_York' && w.kind === 'spring-forward')).toBe(true);
    expect(data.collisions.some((c) => c.label === '00:00' && c.count === 2)).toBe(true);

    const html = generateHtmlReport(result, { year: 2026, timeZone: 'America/New_York' });
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('oklch(');
    expect(html).toContain('24-Hour Firing');
    expect(html).toContain('billing-nightly');
  });

  it('escapes HTML and prevents </script> breakout in embedded JSON', () => {
    const malicious: CronJobEntry[] = [
      {
        expression: '0 9 * * *',
        platform: 'generic',
        file: 'evil</script><img src=x>.yml',
        line: 1,
        jobName: '<script>alert(1)</script>',
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      },
    ];

    const result = lintJobs(malicious, { year: 2026 });
    const html = generateHtmlReport(result, { year: 2026 });

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('\\u003c/script\\u003e');
  });

  it('does not plot firing ticks or collisions for unreachable dates like Feb 30', () => {
    const jobs: CronJobEntry[] = [
      {
        expression: '0 12 30 2 *',
        platform: 'kubernetes',
        file: 'k8s/leap.yaml',
        line: 5,
        jobName: 'impossible-job',
        timeZone: 'UTC',
        timeZoneSource: 'explicit',
      },
      {
        expression: '0 12 * * *',
        platform: 'vercel',
        file: 'vercel.json',
        line: 4,
        jobName: '/api/noon',
        timeZone: 'UTC',
        timeZoneSource: 'platform-default',
      },
    ];
    const result = lintJobs(jobs, { year: 2026 });
    const data = buildReportData(result, { year: 2026 });
    expect(data.jobs[0]?.slots24h).toEqual([]);
    expect(data.jobs[0]?.nextRun).toContain('Never');
    expect(data.collisions).toEqual([]);
  });
});
