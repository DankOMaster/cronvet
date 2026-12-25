import { describe, expect, it } from 'vitest';
import { formatSarif, lintJobs } from '../src/index.js';

describe('SARIF 2.1.0 formatter', () => {
  it('emits valid SARIF 2.1.0 with rules catalog, locations, and mapped levels', () => {
    const result = lintJobs(
      [
        {
          expression: '0 0 30 2 *',
          platform: 'github-actions',
          file: '.github/workflows/bad.yml',
          line: 4,
          jobName: 'Bad',
          timeZone: 'UTC',
          timeZoneSource: 'platform-default',
        },
        {
          expression: '0 9 13 * 5',
          platform: 'vercel',
          file: 'vercel.json',
          line: 6,
          jobName: '/api/or-trap',
          timeZone: 'UTC',
          timeZoneSource: 'platform-default',
        },
      ],
      { year: 2026 },
    );

    const sarif = JSON.parse(formatSarif(result, { version: '0.3.0' })) as {
      $schema: string;
      version: string;
      runs: Array<{
        tool: { driver: { name: string; version: string; rules: Array<{ id: string }> } };
        results: Array<{
          ruleId: string;
          level: string;
          message: { text: string };
          locations: Array<{
            physicalLocation: {
              artifactLocation: { uri: string };
              region: { startLine: number };
            };
          }>;
        }>;
      }>;
    };

    expect(sarif.version).toBe('2.1.0');
    expect(sarif.$schema).toContain('sarif-2.1.0');
    expect(sarif.runs).toHaveLength(1);
    expect(sarif.runs[0]!.tool.driver.name).toBe('cronvet');
    expect(sarif.runs[0]!.tool.driver.version).toBe('0.3.0');
    expect(sarif.runs[0]!.tool.driver.rules.some((r) => r.id === 'CV002')).toBe(true);

    const errResult = sarif.runs[0]!.results.find((r) => r.ruleId === 'CV002');
    expect(errResult).toBeDefined();
    expect(errResult!.level).toBe('error');
    expect(errResult!.locations[0]!.physicalLocation.artifactLocation.uri).toBe(
      '.github/workflows/bad.yml',
    );
    expect(errResult!.locations[0]!.physicalLocation.region.startLine).toBe(4);

    const warnResult = sarif.runs[0]!.results.find((r) => r.ruleId === 'CV003');
    expect(warnResult).toBeDefined();
    expect(warnResult!.level).toBe('warning');
  });
});
