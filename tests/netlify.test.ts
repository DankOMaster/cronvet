import { describe, expect, it } from 'vitest';
import { extractFromContent, netlifyExtractor } from '../src/extractors/index.js';
import { lintJobs } from '../src/index.js';

describe('netlifyExtractor', () => {
  it('matches netlify.toml at root or subdirectories and ignores other files', () => {
    expect(netlifyExtractor.matches('netlify.toml')).toBe(true);
    expect(netlifyExtractor.matches('./netlify.toml')).toBe(true);
    expect(netlifyExtractor.matches('apps/web/netlify.toml')).toBe(true);
    expect(netlifyExtractor.matches('apps\\web\\netlify.toml')).toBe(true);
    expect(netlifyExtractor.matches('netlify.json')).toBe(false);
    expect(netlifyExtractor.matches('my-netlify.toml')).toBe(false);
  });

  it('extracts quoted and unquoted [functions.<name>] schedules with exact line numbers', () => {
    const toml = [
      '[build]',
      '  command = "npm run build"',
      '  schedule = "0 0 * * *"',
      '',
      '[functions."daily-digest"]',
      '  # Commented out schedule = "0 1 * * *"',
      '  schedule = "0 9 * * 1-5" # weekday mornings',
      '',
      "[functions.'weekly-cleanup']",
      "  schedule = '@weekly'",
      '',
      '[functions.hourly_sync]',
      '  schedule = "@hourly"',
      '',
      '[[redirects]]',
      '  from = "/old"',
      '  to = "/new"',
      '  schedule = "0 0 * * *"',
    ].join('\n');

    const jobs = netlifyExtractor.extract(toml, 'netlify.toml');
    expect(jobs).toHaveLength(3);

    expect(jobs[0]).toMatchObject({
      expression: '0 9 * * 1-5',
      platform: 'netlify',
      file: 'netlify.toml',
      line: 7,
      jobName: 'daily-digest',
      timeZone: 'UTC',
      timeZoneSource: 'platform-default',
    });

    expect(jobs[1]).toMatchObject({
      expression: '@weekly',
      platform: 'netlify',
      file: 'netlify.toml',
      line: 10,
      jobName: 'weekly-cleanup',
      timeZone: 'UTC',
      timeZoneSource: 'platform-default',
    });

    expect(jobs[2]).toMatchObject({
      expression: '@hourly',
      platform: 'netlify',
      file: 'netlify.toml',
      line: 13,
      jobName: 'hourly_sync',
      timeZone: 'UTC',
      timeZoneSource: 'platform-default',
    });
  });

  it('supports dotted keys and inline tables for scheduled functions', () => {
    const toml = [
      'functions."top-level-fn".schedule = "*/15 * * * *"',
      '',
      '[functions]',
      '  node_bundler = "esbuild"',
      '  "dotted-fn".schedule = "@daily"',
      '  inline_fn = { schedule = "30 4 * * *" }',
    ].join('\n');

    const jobs = netlifyExtractor.extract(toml, 'apps/site/netlify.toml');
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      expression: '*/15 * * * *',
      line: 1,
      jobName: 'top-level-fn',
    });
    expect(jobs[1]).toMatchObject({
      expression: '@daily',
      line: 5,
      jobName: 'dotted-fn',
    });
    expect(jobs[2]).toMatchObject({
      expression: '30 4 * * *',
      line: 6,
      jobName: 'inline_fn',
    });
  });

  it('allows @aliases on Netlify but flags 6-field cron with CV005 and UTC drift with CV004', () => {
    const toml = [
      '[functions."good-alias"]',
      '  schedule = "@daily"',
      '',
      '[functions."bad-six-field"]',
      '  schedule = "0 */5 * * * *"',
      '',
      '[functions."utc-drift"]',
      '  schedule = "30 2 * * *"',
    ].join('\n');

    const jobs = extractFromContent(toml, 'netlify.toml');
    expect(jobs).toHaveLength(3);

    const result = lintJobs(jobs, { timeZone: 'America/New_York', year: 2026 });

    // @daily is supported on Netlify -> no CV005 error on line 2
    expect(result.diagnostics.some((d) => d.line === 2 && d.ruleId === 'CV005')).toBe(false);

    // 6-field cron is NOT supported on Netlify -> CV005 error on line 5
    expect(
      result.diagnostics.some(
        (d) => d.line === 5 && d.ruleId === 'CV005' && d.severity === 'error',
      ),
    ).toBe(true);

    // UTC-only platform -> CV004 emits info UTC-to-local drift (not spring-forward skip)
    expect(
      result.diagnostics.some(
        (d) =>
          d.line === 8 &&
          d.ruleId === 'CV004' &&
          d.severity === 'info' &&
          d.message.includes('shifts in America/New_York'),
      ),
    ).toBe(true);
    expect(
      result.diagnostics.some(
        (d) => d.line === 8 && d.ruleId === 'CV004' && d.severity === 'warning',
      ),
    ).toBe(false);
  });

  it('supports inline # cronvet-ignore suppressions in netlify.toml', () => {
    const toml = [
      '[functions."uneven-ok"]',
      '  # cronvet-ignore CV008 -- intentional',
      '  schedule = "*/45 * * * *"',
    ].join('\n');

    const jobs = extractFromContent(toml, 'netlify.toml');
    const result = lintJobs(jobs);
    expect(result.diagnostics.some((d) => d.ruleId === 'CV008')).toBe(false);
  });
});
