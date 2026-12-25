import { describe, expect, it } from 'vitest';
import { buildReportData, lintJobs, runRules } from '../src/index.js';
import {
  extractFromContent,
  cloudflareExtractor,
  githubActionsExtractor,
  gitlabCiExtractor,
  kubernetesExtractor,
  renderExtractor,
  vercelExtractor,
} from '../src/extractors/index.js';

describe('githubActionsExtractor', () => {
  it('extracts quoted, unquoted, and commented schedules with exact line numbers', () => {
    const yaml = [
      'name: Nightly Sync',
      'on:',
      '  schedule:',
      "    - cron: '0 2 * * *'",
      '    # - cron: "0 3 * * *"',
      '    - cron: "*/15 * * * *" # every 15 mins',
      '  workflow_dispatch:',
      'jobs:',
      '  run:',
      '    runs-on: ubuntu-latest',
    ].join('\n');

    expect(githubActionsExtractor.matches('.github/workflows/nightly.yml')).toBe(true);
    expect(githubActionsExtractor.matches('src/workflows/nightly.yml')).toBe(false);

    const jobs = githubActionsExtractor.extract(yaml, '.github/workflows/nightly.yml');
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      expression: '0 2 * * *',
      line: 4,
      jobName: 'Nightly Sync',
      platform: 'github-actions',
      timeZone: 'UTC',
    });
    expect(jobs[1]).toMatchObject({
      expression: '*/15 * * * *',
      line: 6,
      platform: 'github-actions',
    });
  });
});

describe('vercelExtractor', () => {
  it('extracts vercel.json cron routes with line numbers', () => {
    const json = [
      '{',
      '  "crons": [',
      '    {',
      '      "path": "/api/cleanup",',
      '      "schedule": "0 0 * * *"',
      '    },',
      '    {',
      '      "path": "/api/digest",',
      '      "schedule": "30 8 * * 1-5"',
      '    }',
      '  ]',
      '}',
    ].join('\n');

    expect(vercelExtractor.matches('vercel.json')).toBe(true);
    expect(vercelExtractor.matches('apps/web/vercel.json')).toBe(true);

    const jobs = vercelExtractor.extract(json, 'vercel.json');
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      expression: '0 0 * * *',
      line: 5,
      jobName: '/api/cleanup',
      platform: 'vercel',
    });
    expect(jobs[1]).toMatchObject({
      expression: '30 8 * * 1-5',
      line: 9,
      jobName: '/api/digest',
    });
  });
});

describe('cloudflareExtractor', () => {
  it('extracts single-line and multi-line crons from wrangler.toml', () => {
    const toml = [
      'name = "my-worker"',
      '[triggers]',
      'crons = [',
      '  "*/5 * * * *", # heartbeat',
      "  '0 4 * * *'",
      ']',
      '',
      '[env.staging.triggers]',
      'crons = ["0 12 * * 1"]',
    ].join('\n');

    expect(cloudflareExtractor.matches('wrangler.toml')).toBe(true);

    const jobs = cloudflareExtractor.extract(toml, 'wrangler.toml');
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      expression: '*/5 * * * *',
      line: 4,
      jobName: 'default',
    });
    expect(jobs[1]).toMatchObject({
      expression: '0 4 * * *',
      line: 5,
      jobName: 'default',
    });
    expect(jobs[2]).toMatchObject({
      expression: '0 12 * * 1',
      line: 9,
      jobName: 'env.staging',
    });
  });

  it('extracts crons from wrangler.jsonc without breaking */5 inside strings', () => {
    const jsonc = [
      '{',
      '  // Worker configuration',
      '  "name": "worker-jsonc",',
      '  "triggers": {',
      '    /* Cron triggers */',
      '    "crons": ["*/5 * * * *", "0 0 * * *",],',
      '  },',
      '}',
    ].join('\n');

    expect(cloudflareExtractor.matches('wrangler.jsonc')).toBe(true);

    const jobs = cloudflareExtractor.extract(jsonc, 'wrangler.jsonc');
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ expression: '*/5 * * * *', line: 6 });
    expect(jobs[1]).toMatchObject({ expression: '0 0 * * *', line: 6 });
  });
});

describe('kubernetesExtractor', () => {
  it('extracts multi-document CronJobs with spec.timeZone and ignores non-CronJob kinds', () => {
    const yaml = [
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata:',
      '  name: web-app',
      'spec:',
      '  replicas: 2',
      '---',
      'apiVersion: batch/v1',
      'kind: CronJob',
      'metadata:',
      '  name: billing-nightly',
      'spec:',
      '  schedule: "30 2 * * *"',
      '  timeZone: "America/New_York"',
      '  jobTemplate:',
      '    spec: {}',
      '---',
      'apiVersion: batch/v1',
      'kind: CronJob',
      'metadata:',
      '  name: cleanup-utc',
      'spec:',
      "  schedule: '0 4 * * *'",
    ].join('\n');

    expect(kubernetesExtractor.matches('k8s/cronjobs.yaml')).toBe(true);
    expect(kubernetesExtractor.matches('.github/workflows/ci.yml')).toBe(false);

    const jobs = kubernetesExtractor.extract(yaml, 'k8s/cronjobs.yaml');
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      expression: '30 2 * * *',
      line: 13,
      jobName: 'billing-nightly',
      platform: 'kubernetes',
      timeZone: 'America/New_York',
      timeZoneSource: 'explicit',
    });
    expect(jobs[1]).toMatchObject({
      expression: '0 4 * * *',
      line: 23,
      jobName: 'cleanup-utc',
      platform: 'kubernetes',
      timeZone: undefined,
      timeZoneSource: 'inferred',
    });
  });
});

describe('gitlabCiExtractor', () => {
  it('extracts cron and cron_timezone from .gitlab/schedules.yml', () => {
    const yaml = [
      'schedules:',
      '  - description: Nightly DB Vacuum',
      '    cron: "30 1 * * *"',
      '    cron_timezone: "America/New_York"',
      '  - description: Hourly Sync',
      "    cron: '0 * * * *'",
    ].join('\n');

    expect(gitlabCiExtractor.matches('.gitlab/schedules.yml')).toBe(true);
    const jobs = gitlabCiExtractor.extract(yaml, '.gitlab/schedules.yml');
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      expression: '30 1 * * *',
      line: 3,
      jobName: 'Nightly DB Vacuum',
      timeZone: 'America/New_York',
      timeZoneSource: 'explicit',
    });
    expect(jobs[1]).toMatchObject({
      expression: '0 * * * *',
      line: 6,
      jobName: 'Hourly Sync',
      timeZone: 'UTC',
    });
  });
});

describe('renderExtractor', () => {
  it('extracts only type: cron services from render.yaml', () => {
    const yaml = [
      'services:',
      '  - type: web',
      '    name: api-server',
      '  - type: cron',
      '    name: digest-mailer',
      '    schedule: "15 8 * * 1-5"',
    ].join('\n');

    expect(renderExtractor.matches('render.yaml')).toBe(true);
    const jobs = renderExtractor.extract(yaml, 'render.yaml');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      expression: '15 8 * * 1-5',
      line: 6,
      jobName: 'digest-mailer',
      platform: 'render',
      timeZone: 'UTC',
    });
  });
});

describe('AWS EventBridge', () => {
  it('keeps SAM event settings separate and audits local spring-forward skips', () => {
    const yaml = [
      'Resources:',
      '  Sync:',
      '    Type: AWS::Serverless::Function',
      '    Properties:',
      '      Events:',
      '        Nightly:',
      '          Type: ScheduleV2',
      '          Properties:',
      '            # ScheduleExpression: cron(0 0 * * ? *)',
      '            ScheduleExpression: "cron(30 2 * * ? *)" # local',
      '            ScheduleExpressionTimezone: America/New_York',
      '        Weekly:',
      '          Type: Schedule',
      '          Properties:',
      "            Schedule: 'cron(0 9 ? * 2-6 *)'",
    ].join('\r\n');

    const jobs = extractFromContent(yaml, 'infra/template.yaml');
    expect(jobs).toMatchObject([
      {
        platform: 'aws-eventbridge', file: 'infra/template.yaml', line: 10,
        jobName: 'Nightly', expression: '30 2 * * *',
        timeZone: 'America/New_York', timeZoneSource: 'explicit',
      },
      {
        jobName: 'Weekly', line: 15, expression: '0 9 * * 1-5',
        timeZone: 'UTC', timeZoneSource: 'platform-default',
      },
    ]);
    expect(runRules(jobs, { year: 2026 })).toContainEqual(
      expect.objectContaining({ ruleId: 'CV004', line: 10, message: expect.stringContaining('skip') }),
    );
  });

  it('handles CloudFormation resources in either key order and avoids false double runs', () => {
    const yaml = [
      'Resources:',
      '  Local:',
      '    Properties:',
      '      ScheduleExpressionTimezone: "America/New_York"',
      '      ScheduleExpression: cron(30 1 * * ? *)',
      '    Type: AWS::Scheduler::Schedule',
      '  Classic:',
      '    Type: AWS::Events::Rule',
      '    Properties:',
      '      ScheduleExpression: cron(15 6 ? * MON-FRI *)',
    ].join('\n');
    const jobs = extractFromContent(yaml, 'template.yml');
    expect(jobs).toMatchObject([
      { jobName: 'Local', timeZone: 'America/New_York', expression: '30 1 * * *' },
      { jobName: 'Classic', timeZone: 'UTC', expression: '15 6 * * MON-FRI' },
    ]);
    expect(runRules(jobs, { year: 2026 })).toEqual([]);
    const options = { year: 2026, timeZone: 'America/New_York' };
    const report = buildReportData(lintJobs(jobs, options), options);
    expect(report.dstHazardCount).toBe(0);
    expect(extractFromContent(yaml, 'other.yaml')).toEqual([]);
  });

  it('ignores unrelated properties, non-cron schedules and year restrictions', () => {
    const yaml = [
      'Resources:',
      '  Other:',
      '    Type: Custom::Example',
      '    Properties:',
      '      ScheduleExpression: cron(0 9 * * ? *)',
      '  Timer:',
      '    Type: AWS::Scheduler::Schedule',
      '    Properties:',
      '      ScheduleExpression: rate(10 minutes)',
      '      Target:',
      '        ScheduleExpression: cron(0 9 * * ? *)',
      '  Dynamic:',
      '    Type: AWS::Scheduler::Schedule',
      '    Properties:',
      '      ScheduleExpression: cron(0 9 * * ? *)',
      '      ScheduleExpressionTimezone:',
      '        Ref: Zone',
      '  Annual:',
      '    Type: AWS::Events::Rule',
      '    Properties:',
      '      ScheduleExpression: cron(0 9 1 JAN ? 2027)',
    ].join('\n');
    expect(extractFromContent(yaml, 'template.yaml')).toEqual([]);
  });
});

describe('crontab extraction', () => {
  it('tracks timezone changes, line numbers and DST risk without exposing commands', () => {
    const source = [
      '# backups',
      'SHELL=/bin/sh',
      'PATH=/bin:/usr/bin',
      'MAILTO="local user with a long display name"',
      '',
      '  CRON_TZ = "America/New_York"',
      '30  2\t* * * /bin/backup --quiet',
      "TZ='UTC'",
      '@daily /bin/cleanup',
      'TZ=',
      '*/10 * * * MON-FRI /bin/check',
    ].join('\r\n');
    const jobs = extractFromContent(source, 'ops/crontab');
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      expression: '30 2 * * *', file: 'ops/crontab', platform: 'crontab', line: 7,
      timeZone: 'America/New_York', timeZoneSource: 'explicit',
    });
    expect(jobs[1]).toMatchObject({
      expression: '@daily', line: 9, timeZone: 'UTC', timeZoneSource: 'explicit',
    });
    expect(jobs[2]).toMatchObject({
      expression: '*/10 * * * MON-FRI', line: 11, timeZoneSource: 'inferred',
    });
    expect(jobs[2].timeZone).toBeUndefined();
    expect(JSON.stringify(jobs)).not.toContain('/bin/');
    expect(runRules(jobs, { year: 2026 })).toContainEqual(
      expect.objectContaining({ ruleId: 'CV004', line: 7, message: expect.stringContaining('skip') }),
    );
  });

  it.each(['crontab', 'backup.cron', 'cron.d/backup', 'etc\\cron.d\\backup'])(
    'reads aliases in %s and skips incomplete lines and @reboot',
    (file) => {
      const aliases = ['@hourly', '@daily', '@weekly', '@monthly', '@yearly'];
      const source = [
        ...aliases.map(alias => alias + ' root /bin/task'),
        '0 1 * * * root /bin/run',
        '@reboot /bin/start',
        '# @hourly root /bin/task',
        '@daily',
        '0 0 * * *',
      ].join('\n');
      expect(extractFromContent(source, file).map(job => job.expression))
        .toEqual([...aliases, '0 1 * * *']);
    },
  );

  it('falls back to the inferred zone when TZ is unsupported', () => {
    const jobs = extractFromContent('TZ=UTC\nTZ=invalid\n30 2 * * * /example', 'crontab');
    expect(() => runRules(jobs, { year: 2026 })).not.toThrow();
    expect(jobs[0]).toMatchObject({ timeZoneSource: 'inferred', line: 3 });
    expect(jobs[0].timeZone).toBeUndefined();
  });

  it('does not scan neighboring files as crontabs', () => {
    for (const file of ['crontab.bak', 'notcron.d/task', 'cron.d/sub/task', 'other.txt']) {
      expect(extractFromContent('30 2 * * * backup', file)).toEqual([]);
    }
  });
});
