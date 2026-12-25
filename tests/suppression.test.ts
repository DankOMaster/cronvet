import { describe, expect, it } from 'vitest';
import { extractFromContent } from '../src/extractors/index.js';
import { lintJobs, parseIgnoreComment } from '../src/index.js';

describe('inline cronvet-ignore suppressions', () => {
  it('parses rule IDs, rule names, wildcards, and trailing reasons', () => {
    expect(parseIgnoreComment('# cronvet-ignore')).toEqual(['*']);
    expect(parseIgnoreComment('# cronvet-ignore -- intentional')).toEqual(['*']);
    expect(parseIgnoreComment('# cronvet-ignore CV005, CV006 -- peak hour ok')).toEqual([
      'CV005',
      'CV006',
    ]);
    expect(parseIgnoreComment('// cronvet-ignore-next-line platform-limits')).toEqual([
      'PLATFORM-LIMITS',
    ]);
    expect(parseIgnoreComment('-- cronvet-ignore CV004')).toEqual(['CV004']);
    expect(parseIgnoreComment('/* cronvet-ignore all */')).toEqual(['*']);
    expect(parseIgnoreComment('# just a regular comment')).toBeNull();
  });

  it('suppresses specified rules on the same line or preceding comment line', () => {
    const yaml = [
      'name: Nightly',
      'on:',
      '  schedule:',
      '    # cronvet-ignore CV005 -- intentional midnight run',
      "    - cron: '0 0 * * *'",
      "    - cron: '0 0 30 2 *' # cronvet-ignore impossible-date",
      "    - cron: '0 9 13 * 5'",
    ].join('\n');

    const jobs = extractFromContent(yaml, '.github/workflows/nightly.yml');
    const result = lintJobs(jobs);

    // Line 5 CV005 (top-of-hour) suppressed; line 6 CV002 suppressed; line 7 CV003 remains
    expect(result.diagnostics.some((d) => d.line === 5 && d.ruleId === 'CV005')).toBe(false);
    expect(result.diagnostics.some((d) => d.line === 6 && d.ruleId === 'CV002')).toBe(false);
    expect(result.diagnostics.some((d) => d.line === 7 && d.ruleId === 'CV003')).toBe(true);
  });

  it('suppresses all rules when no specific rule ID is listed', () => {
    const sql = [
      '-- cronvet-ignore',
      "SELECT cron.schedule('legacy-job', '0 9 13 * 5', $$SELECT 1$$);",
    ].join('\n');

    const jobs = extractFromContent(sql, 'migrations/legacy.sql');
    const result = lintJobs(jobs);
    expect(result.diagnostics).toHaveLength(0);
  });
});
