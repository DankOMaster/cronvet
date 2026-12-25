import { describe, expect, it } from 'vitest';
import { extractFromContent, pgCronExtractor } from '../src/extractors/index.js';
import { lintJobs } from '../src/index.js';

describe('pgCronExtractor', () => {
  it('matches SQL files only', () => {
    expect(pgCronExtractor.matches('supabase/migrations/20260101_cron.sql')).toBe(true);
    expect(pgCronExtractor.matches('db/jobs.SQL')).toBe(true);
    expect(pgCronExtractor.matches('src/cron.ts')).toBe(false);
  });

  it('extracts 2-arg, 3-arg, and schedule_in_database calls with exact line numbers', () => {
    const sql = [
      '-- Enable pg_cron schedules',
      "-- SELECT cron.schedule('commented-out', '0 1 * * *', $$SELECT 1$$);",
      "/* SELECT cron.schedule('block-commented', '0 2 * * *', $$SELECT 1$$); */",
      "SELECT cron.schedule('nightly-vacuum', '30 2 * * *', $$VACUUM ANALYZE$$);",
      "SELECT cron.schedule('*/15 * * * *', 'DELETE FROM sessions WHERE expires_at < now()');",
      'SELECT cron.schedule_in_database(',
      "  'analytics-rollup',",
      "  '0 4 * * 1-5',",
      "  $$REFRESH MATERIALIZED VIEW daily_stats$$,",
      "  'analytics'",
      ');',
      "SELECT cron.schedule('fast-heartbeat', '30 seconds', $$SELECT ping()$$);",
    ].join('\n');

    const jobs = extractFromContent(sql, 'supabase/migrations/001_schedules.sql');
    expect(jobs).toHaveLength(3);

    expect(jobs[0]).toMatchObject({
      expression: '30 2 * * *',
      line: 4,
      jobName: 'nightly-vacuum',
      platform: 'pg-cron',
      timeZone: 'UTC',
    });
    expect(jobs[1]).toMatchObject({
      expression: '*/15 * * * *',
      line: 5,
      jobName: undefined,
      platform: 'pg-cron',
    });
    expect(jobs[2]).toMatchObject({
      expression: '0 4 * * 1-5',
      line: 8,
      jobName: 'analytics-rollup',
      platform: 'pg-cron',
    });
  });

  it('flags 6-field expressions and @aliases as CV005 errors on pg-cron', () => {
    const sql = [
      "SELECT cron.schedule('bad-alias', '@daily', $$SELECT 1$$);",
      "SELECT cron.schedule('bad-6-field', '0 0 2 * * *', $$SELECT 1$$);",
    ].join('\n');

    const jobs = extractFromContent(sql, 'db/schedules.sql');
    const result = lintJobs(jobs);
    expect(result.errorCount).toBe(2);
    expect(result.diagnostics.every((d) => d.ruleId === 'CV005')).toBe(true);
  });
});
