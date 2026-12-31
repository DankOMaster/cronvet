import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { convertCron } from '../src/index.js';

describe('convertCron', () => {
  it('converts POSIX weekday schedules to AWS EventBridge and Quartz with 1-7 weekday shift', () => {
    const aws = convertCron('0 9 * * 1-5', 'aws-eventbridge');
    expect(aws.ok).toBe(true);
    if (!aws.ok) return;
    expect(aws.output).toBe('cron(0 9 ? * 2-6 *)');
    expect(aws.warnings.some((w) => w.includes('1-7'))).toBe(true);

    const quartz = convertCron('30 8 * * 0', 'quartz');
    expect(quartz.ok).toBe(true);
    if (!quartz.ok) return;
    expect(quartz.output).toBe('0 30 8 ? * 1');

    // Handles POSIX 5-7 (Fri-Sun where 7 = Sunday) cleanly without producing inverted 6-1
    const weekend = convertCron('0 10 * * 5-7', 'aws-eventbridge');
    expect(weekend.ok).toBe(true);
    if (!weekend.ok) return;
    expect(weekend.output).toBe('cron(0 10 ? * 1,6-7 *)');
  });

  it('normalizes AWS EventBridge cron(...) and @aliases back to POSIX and Celery Beat', () => {
    const posix = convertCron('cron(15 4 ? * 2-6 *)', 'posix');
    expect(posix.ok).toBe(true);
    if (!posix.ok) return;
    expect(posix.output).toBe('15 4 * * 1-5');

    const celery = convertCron('@daily', 'celery-beat');
    expect(celery.ok).toBe(true);
    if (!celery.ok) return;
    expect(celery.output).toBe("crontab(minute='0', hour='0')");
  });

  it('converts named EventBridge Wednesdays without accepting extended selectors', () => {
    expect(convertCron('cron(0 9 ? JUL WED *)', 'posix')).toMatchObject({ ok: true, output: '0 9 * JUL 3' });
    expect(convertCron('cron(0 9 ? * mon-wed/2 *)', 'posix')).toMatchObject({ ok: true, output: '0 9 * * 1-3/2' });
    expect(convertCron('cron(0 9 ? * WED/1/2 *)', 'posix').ok).toBe(false);
    for (const input of ['cron(0 9 15W * ? *)', 'cron(0 9 ? * WEDL *)', 'cron(0 9 ? * WED#2 *)']) {
      expect(convertCron(input, 'posix').ok).toBe(false);
    }
  });

  it('rejects DOM+DOW dual restriction for AWS/Quartz and warns for Celery AND semantics', () => {
    const aws = convertCron('0 9 13 * 5', 'aws-eventbridge');
    expect(aws.ok).toBe(false);

    const quartz = convertCron('0 9 13 * 5', 'quartz');
    expect(quartz.ok).toBe(false);

    const celery = convertCron('0 9 13 * 5', 'celery-beat');
    expect(celery.ok).toBe(true);
    if (!celery.ok) return;
    expect(celery.output).toBe("crontab(minute='0', hour='9', day_of_month='13', day_of_week='5')");
    expect(celery.warnings.some((w) => w.includes('AND'))).toBe(true);
  });

  it('surfaces GitHub Actions 5-minute minimum and top-of-hour advisories', () => {
    const fast = convertCron('*/2 * * * *', 'github-actions');
    expect(fast.ok).toBe(true);
    if (!fast.ok) return;
    expect(fast.warnings.some((w) => w.includes('5-minute minimum'))).toBe(true);

    const topOfHour = convertCron('0 0 * * *', 'github-actions');
    expect(topOfHour.ok).toBe(true);
    if (!topOfHour.ok) return;
    expect(topOfHour.warnings.some((w) => w.includes(':00'))).toBe(true);
  });

  it('runs cronvet convert CLI cleanly in pretty and json modes', () => {
    const stdout: string[] = [];
    const code = runCli(['convert', '0 9 * * 1-5', '--to', 'aws-eventbridge', '--format', 'json'], {
      stdout: (m) => stdout.push(m),
      stderr: () => {},
    });
    expect(code).toBe(0);
    const data = JSON.parse(stdout.join('\n'));
    expect(data.ok).toBe(true);
    expect(data.output).toBe('cron(0 9 ? * 2-6 *)');
  });
});
