import { describe, expect, it } from 'vitest';
import { buildReportData, lintJobs, runRules } from '../src/index.js';
import {
  extractFromContent,
  cloudflareExtractor,
  githubActionsExtractor,
  gitlabCiExtractor,
  kubernetesExtractor,
  nomadExtractor,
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

describe('nomadExtractor', () => {
  it('matches only Nomad jobspec filenames and extracts a literal cron with explicit timezone', () => {
    expect(nomadExtractor.matches('infra/nightly.nomad')).toBe(true);
    expect(nomadExtractor.matches('infra/nightly.nomad.hcl')).toBe(true);
    expect(nomadExtractor.matches('infra/nightly.hcl')).toBe(false);
    expect(nomadExtractor.matches('infra/nightly.nomad.bak')).toBe(false);
    const hcl = [
      'job "nightly-cleanup" {',
      '  type = "batch"',
      '  periodic {',
      '    cron = "30 2 * * *"',
      '    time_zone = "America/New_York"',
      '  }',
      '}',
    ].join('\n');
    expect(extractFromContent(hcl, 'infra/nightly.nomad')).toEqual([{
      expression: '30 2 * * *', line: 4, jobName: 'nightly-cleanup',
      platform: 'nomad', file: 'infra/nightly.nomad',
      timeZone: 'America/New_York', timeZoneSource: 'explicit',
    }]);
    const diags = runRules(extractFromContent(hcl, 'infra/nightly.nomad'), { year: 2026 });
    expect(diags).toContainEqual(expect.objectContaining({
      ruleId: 'CV004', severity: 'warning', line: 4, message: expect.stringContaining('spring-forward skip'),
    }));
  });

  it('extracts each multiline or inline crons entry with its own line and defaults to UTC', () => {
    const hcl = [
      'job "multi" {',
      '  periodic {',
      '    crons = [',
      '      "*/5 * * * *", # comment',
      '      "@daily",',
      '    ]',
      '  }',
      '}',
      'job "inline" {',
      '  periodic { crons = ["0 9 * * *", "0 17 * * *"] }',
      '}',
    ].join('\r\n');
    expect(extractFromContent(hcl, 'batch.nomad.hcl')).toEqual([
      { expression: '*/5 * * * *', line: 4, jobName: 'multi' },
      { expression: '@daily', line: 5, jobName: 'multi' },
      { expression: '0 9 * * *', line: 10, jobName: 'inline' },
      { expression: '0 17 * * *', line: 10, jobName: 'inline' },
    ].map((job) => ({
      ...job, file: 'batch.nomad.hcl', platform: 'nomad',
      timeZone: 'UTC', timeZoneSource: 'platform-default',
    })));
  });

  it('ignores comments, unrelated scopes, strings, heredocs and computed schedules', () => {
    const hcl = [
      '# job "commented" { periodic { cron = "0 * * * *" } }',
      '/* job "commented" {',
      '  periodic { cron = "0 * * * *" }',
      '} */',
      'job "actual" {',
      '  meta { cron = "0 * * * *" }',
      '  description = "periodic { cron = \\"0 * * * *\\" }"',
      '  group "nested" {',
      '    task "example" {',
      '      config { data = <<-EOF',
      'job "heredoc" { periodic { cron = "0 * * * *" } }',
      '      EOF',
      '      }',
      '    }',
      '  }',
      '  periodic {',
      '    // cron = "0 * * * *"',
      '    cron = "30 2 * * *" // inline comment',
      '  }',
      '}',
      'job "computed" {',
      '  periodic { crons = ["0 * * * *", var.cron] }',
      '}',
      'job "computed-tz" {',
      '  periodic {',
      '    cron = "30 2 * * *"',
      '    time_zone = var.tz',
      '  }',
      '}',
      'job "interpolated" {',
      '  periodic { cron = "${var.cron}" }',
      '}',
    ].join('\n');
    expect(extractFromContent(hcl, 'test.nomad')).toMatchObject([
      { jobName: 'actual', expression: '30 2 * * *', line: 18 },
    ]);
    expect(extractFromContent(hcl, 'test.hcl')).toEqual([]);
  });

  it('keeps the default UTC for report and audits local wall-clock drift rather than false DST skips', () => {
    const jobs = extractFromContent('job "billing" {\n periodic { cron = "30 2 * * *" }\n}', 'billing.nomad');
    const options = { year: 2026, timeZone: 'America/New_York' };
    const result = lintJobs(jobs, options);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      ruleId: 'CV004', severity: 'info', line: 2, message: expect.stringContaining('uses UTC'),
    }));
    expect(result.diagnostics).not.toContainEqual(expect.objectContaining({ ruleId: 'CV004', severity: 'warning' }));
    const report = buildReportData(result, options);
    expect(report.jobs).toMatchObject([{ platform: 'nomad', timeZone: 'UTC', dstIssues: [] }]);
  });
});

describe('Nomad template strings', () => {
  it('does not interpret braces or nested quotes in unrelated HCL templates as block syntax', () => {
    const hcl = [
      'job "example" {',
      '  meta { label = "${format("}", var.name)}" }',
      '  periodic { cron = "30 2 * * *" }',
      '}',
    ].join('\n');
    expect(extractFromContent(hcl, 'template.nomad')).toMatchObject([
      { jobName: 'example', expression: '30 2 * * *', line: 3 },
    ]);
  });
});

describe('Nomad invalid timezone', () => {
  it('skips an unevaluable timezone without crashing lint or report, while preserving valid jobs', () => {
    const hcl = [
      'job "broken" {',
      '  periodic {',
      '    cron = "30 2 * * *"',
      '    time_zone = "Invalid/Timezone"',
      '  }',
      '}',
      'job "valid" {',
      '  periodic { cron = "30 2 * * *" }',
      '}',
    ].join('\n');
    const jobs = extractFromContent(hcl, 'zones.nomad');
    expect(jobs).toMatchObject([{ jobName: 'valid', line: 8, timeZone: 'UTC' }]);
    const result = lintJobs(jobs, { year: 2026 });
    expect(buildReportData(result, { year: 2026 }).jobs).toHaveLength(1);
  });
});

describe('Nomad cronexpr dialect', () => {
  it('normalizes unrestricted years without interpreting a six-field cron as leading seconds', () => {
    const hcl = [
      'job "dialect" {',
      '  periodic {',
      '    crons = [',
      '      "0 9 * * * *",',
      '      "0 30 2 * * * *",',
      '      "0 9 * * * 2027",',
      '      "15 0 9 * * * *",',
      '      "*/15 0 9 * * * *",',
      '      "0 9 L * *",',
      '      "0 9 15W * *",',
      '      "0 9 * * 5#2",',
      '      "@daily",',
      '    ]',
      '  }',
      '}',
    ].join('\n');
    const jobs = extractFromContent(hcl, 'dialect.nomad');
    expect(jobs).toMatchObject([
      { expression: '0 9 * * *', line: 4 },
      { expression: '30 2 * * *', line: 5 },
      { expression: '@daily', line: 12 },
    ]);
    const report = buildReportData(lintJobs(jobs, { year: 2026 }), { year: 2026 });
    expect(report.jobs[0]).toMatchObject({ slots24h: [540], timeZone: 'UTC' });
  });
});

describe('Nomad empty timezone', () => {
  it('treats an explicit empty time_zone as the default UTC', () => {
    const hcl = [
      'job "empty-zone" {',
      '  periodic {',
      '    cron = "0 9 * * * *"',
      '    time_zone = ""',
      '  }',
      '}',
    ].join('\n');
    expect(extractFromContent(hcl, 'empty.nomad')).toMatchObject([
      { jobName: 'empty-zone', expression: '0 9 * * *', line: 3, timeZone: 'UTC', timeZoneSource: 'platform-default' },
    ]);
  });
});

describe('Celery Beat', () => {
  it('extracts literal keyword fields in POSIX order with exact CRLF lines and explicit timezone', () => {
    const py = [
      'from celery.schedules import crontab',
      'app.conf.beat_schedule = {',
      '    "nightly-invoice-sync": {',
      '        "task": "billing.tasks.sync_invoices",',
      '        "schedule": crontab(hour=2, minute=30, day_of_week="mon-fri"),',
      '    },',
      '    "monthly": {"schedule": crontab(',
      '        month_of_year="jan,jul",',
      '        day_of_month=15, # comment',
      '        hour=9,',
      '    )},',
      '}',
      'app.conf.timezone = "America/New_York"',
    ].join('\r\n');
    expect(extractFromContent(py, 'jobs.py')).toEqual([
      { expression: '30 2 * * 1-5', line: 5 },
      { expression: '* 9 15 1,7 *', line: 7 },
    ].map(job => ({ ...job, file: 'jobs.py', platform: 'celery-beat',
      timeZone: 'America/New_York', timeZoneSource: 'explicit' })));
  });

  it('defaults omitted arguments and normalizes Celery names, ranges, steps and wrapping ranges', () => {
    const py = [
      'crontab()',
      'crontab(minute="*/15", hour="0,8-17/2", day_of_week="wednesday,FRI")',
      'celery.schedules.crontab(minute="50-10/10", day_of_week="fri-mon")',
      'crontab(day_of_month=15, day_of_week="*/1")',
      'crontab(day_of_month="1-31", day_of_week="sun")',
    ].join('\n');
    expect(extractFromContent(py, 'jobs.py')).toEqual([
      '* * * * *', '*/15 0,8-17/2 * * 3,5', '50,0,10 * * * 5,6,0,1',
      '* * 15 * *', '* * * * 0',
    ].map((expression, i) => ({ expression, line: i + 1, file: 'jobs.py',
      platform: 'celery-beat', timeZone: 'UTC', timeZoneSource: 'platform-default' })));
    expect(extractFromContent(py, 'jobs.txt')).toEqual([]);
  });

  it('skips comments, strings, unrelated qualified names and nonliteral or unrepresentable calls', () => {
    const py = [
      '# crontab(minute=1)',
      'doc = """',
      'crontab(minute=2)',
      'app.conf.timezone = "Invalid/Timezone"',
      '"""',
      'message = "crontab(minute=3)"',
      'message = f"{x:#x} crontab(minute=4)"',
      'message = f"{format("crontab(minute=5)")}"',
      'def crontab(minute=6): pass',
      'other.crontab(minute=7)',
      'other.celery.schedules.crontab(minute=8)',
      'crontab(minute="*/" + step)',
      'crontab(minute=f"{step}")',
      'crontab(minute=calculate(5))',
      'crontab(minute=5, **kwargs)',
      'crontab(minute=[5, 10])',
      'crontab(5, 2)',
      'crontab(minute=5, minute=6)',
      'crontab(day_of_week=7)',
      'crontab(day_of_month=15, day_of_week=1)',
      'crontab(day_of_month=30, month_of_year=2)',
      'crontab(hour=24)',
      'crontab(minute="*/0")',
      'crontab(minute="15/2")',
      'crontab(minute=15, # valid',
      '        hour=2,)',
    ].join('\n');
    expect(extractFromContent(py, 'jobs.py')).toMatchObject([{ expression: '15 2 * * *', line: 25 }]);
  });

  it('ignores comments ending in either quote without swallowing following schedules or timezone assignments', () => {
    for (const quote of ['"', "'"]) {
      const comment = `# app.conf.timezone = ${quote}Europe/Paris${quote}`;
      expect(extractFromContent(comment + '\ncrontab(hour=2, minute=30)', 'jobs.py')).toMatchObject([
        { expression: '30 2 * * *', line: 2, timeZone: 'UTC', timeZoneSource: 'platform-default' },
      ]);
      const py = [
        comment,
        `app.conf.timezone = "America/New_York" # ignored ${quote}Europe/Paris${quote}`,
        `crontab(hour=2, # ignored ${quote}text${quote}`,
        '        minute=30)',
      ].join('\r\n');
      expect(extractFromContent(py, 'jobs.py')).toMatchObject([
        { expression: '30 2 * * *', line: 3, timeZone: 'America/New_York', timeZoneSource: 'explicit' },
      ]);
    }
  });

  it('keeps collision diagnostics without assuming anonymous Celery tasks are duplicates', () => {
    const py = [
      'app.conf.beat_schedule = {',
      '  "first": {"task": "app.first", "schedule": crontab(hour=2, minute=30)},',
      '  "second": {"task": "app.second", "schedule": crontab(hour=2, minute=30)},',
      '}',
    ].join('\n');
    const jobs = extractFromContent(py, 'jobs.py');
    expect(jobs).toHaveLength(2);
    const diagnostics = lintJobs(jobs, { year: 2026 }).diagnostics;
    expect(diagnostics).toContainEqual(expect.objectContaining({ ruleId: 'CV006', severity: 'warning' }));
    expect(diagnostics).not.toContainEqual(expect.objectContaining({ ruleId: 'CV007' }));
  });

  it('skips unknown explicit timezone assignments instead of assuming UTC', () => {
    for (const setting of [
      'app.conf.timezone = os.getenv("TZ")',
      'app.conf.timezone = "Invalid/Timezone"',
      'app.conf.timezone = "America/" + region',
      'app.conf.timezone = "UTC"\napp.conf.timezone = "Europe/London"',
      'app.conf.timezone = f"{zone}"',
    ]) {
      expect(extractFromContent(setting + '\ncrontab(hour=2)', 'jobs.py')).toEqual([]);
    }
  });

  it('uses explicit timezone for CV004 and default UTC for report and local drift audit', () => {
    const options = { year: 2026, timeZone: 'America/New_York' };
    const local = extractFromContent('app.conf.timezone = "America/New_York"\ncrontab(hour=2, minute=30)', 'local.py');
    const result = lintJobs(local, options);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      ruleId: 'CV004', severity: 'warning', line: 2, message: expect.stringContaining('spring-forward'),
    }));
    const utc = extractFromContent('crontab(hour=2, minute=30)', 'utc.py');
    const utcResult = lintJobs(utc, options);
    expect(utcResult.diagnostics).toContainEqual(expect.objectContaining({
      ruleId: 'CV004', severity: 'info', message: expect.stringContaining('defaults to UTC'),
    }));
    expect(utcResult.diagnostics).not.toContainEqual(expect.objectContaining({ ruleId: 'CV004', severity: 'warning' }));
    expect(buildReportData(utcResult, options).jobs).toMatchObject([{ timeZone: 'UTC', dstIssues: [] }]);
  });
});

describe('Serverless Framework', () => {
  it('extracts shorthand and object schedules with their function names and source lines', () => {
    const yaml = [
      'functions:',
      '  nightlyReport:',
      '    handler: handler.nightly',
      '    events:',
      '      - schedule: cron(0 2 * * ? *)',
      '      - schedule: # another trigger',
      '          enabled: true',
      '          rate: "cron(15 10 * * ? *)" # daily',
      '  send-mail:',
      '    events:',
      "    - schedule: 'cron(0 9 ? * 2-6 *)'",
    ].join('\r\n');

    const jobs = extractFromContent(yaml, 'services/serverless.yaml');
    expect(jobs).toMatchObject([
      {
        platform: 'serverless', file: 'services/serverless.yaml', line: 5,
        jobName: 'nightlyReport', expression: '0 2 * * *',
        timeZone: 'UTC', timeZoneSource: 'platform-default',
      },
      { line: 8, jobName: 'nightlyReport', expression: '15 10 * * *' },
      { line: 11, jobName: 'send-mail', expression: '0 9 * * 1-5' },
    ]);
    const options = { year: 2026, timeZone: 'America/New_York' };
    expect(runRules(jobs, options)).toContainEqual(
      expect.objectContaining({ ruleId: 'CV004', line: 5, severity: 'info' }),
    );
    const report = buildReportData(lintJobs(jobs, options), options);
    expect(report.dstHazardCount).toBe(0);
    expect(report.jobs[0]?.timeZone).toBe('UTC');
    expect(extractFromContent(yaml, 'other-serverless.yml')).toEqual([]);
  });

  it('ignores unrelated keys, comments, rate expressions, and restricted years', () => {
    const yaml = [
      'functions:',
      '  worker:',
      '    events:',
      '      # - schedule: cron(0 1 * * ? *)',
      '      - schedule: rate(1 hour)',
      '      - schedule:',
      '          input: |',
      '            rate: cron(0 1 * * ? *)',
      '      - schedule:',
      '          rate: cron(0 1 1 JAN ? 2027)',
      '          input:',
      '            rate: cron(0 1 * * ? *)',
      '      - http:',
      '          rate: cron(0 1 * * ? *)',
      '    environment:',
      '      - schedule: cron(0 1 * * ? *)',
      'custom:',
      '  worker:',
      '    events:',
      '      - schedule: cron(0 1 * * ? *)',
    ].join('\n');
    expect(extractFromContent(yaml, 'serverless.yml')).toEqual([]);
  });
});

describe('nodeCronExtractor', () => {
  it('extracts literal node-cron and Croner calls with exact call lines and scoped timezone', () => {
    const source = [
      "import cron from 'node-cron';",
      "import { Cron } from 'croner';",
      "cron.schedule('30 2 * * *', () => {",
      "  consume({ timezone: 'Asia/Karachi' });",
      "}, { timezone: 'America/New_York' });",
      "new Cron('0 30 1 * * *', {timezone: 'Europe/Berlin'}, () => {});",
      "cron.schedule(\"0 12 * * *\", callback);",
      "new Cron('@daily', () => {});",
    ].join('\r\n');
    expect(extractFromContent(source, 'src/jobs.ts')).toEqual([
      {expression: '30 2 * * *', line: 3, platform: 'node-cron', file: 'src/jobs.ts', timeZone: 'America/New_York', timeZoneSource: 'explicit'},
      {expression: '0 30 1 * * *', line: 6, platform: 'node-cron', file: 'src/jobs.ts', timeZone: 'Europe/Berlin', timeZoneSource: 'explicit'},
      {expression: '0 12 * * *', line: 7, platform: 'node-cron', file: 'src/jobs.ts', timeZone: undefined, timeZoneSource: 'inferred'},
      {expression: '@daily', line: 8, platform: 'node-cron', file: 'src/jobs.ts', timeZone: undefined, timeZoneSource: 'inferred'},
    ]);
    for (const file of ['src/jobs.js', 'src/jobs.mjs', 'src/jobs.mts']) expect(extractFromContent(source, file)).toHaveLength(4);
  });

  it('ignores tests, declarations and non-JS/TS files', () => {
    const source = `cron.schedule('0 12 * * *', task);`;
    const conventional = ['test-billing', 'billing-test', 'billing_test']
      .flatMap((name) => ['js', 'ts', 'mjs', 'mts'].map((extension) => `src/${name}.${extension}`));
    for (const file of ['src/jobs.test.ts', 'src/jobs.spec.mjs', 'tests/jobs.ts', 'src/__tests__/jobs.js', 'test.ts', 'spec.js', 'src/jobs.d.ts', 'types.d.mts', 'src/jobs.tsx', 'jobs.txt', ...conventional]) {
      expect(extractFromContent(source, file)).toEqual([]);
    }
  });

  it('ignores comments, strings, template text and regex decoys without losing later calls', () => {
    const source = [
      "// cron.schedule('0 1 * * *', task);",
      "/* new Cron('0 2 * * *'); */",
      `const str = "cron.schedule('0 3 * * *', task)";`,
      "const template = `new Cron('0 4 * * *') ${`cron.schedule('0 5 * * *', task)`}`;",
      "const re = /cron.schedule('0 6 . . .', task)/;",
      "if (ready) /new Cron('0 7 . . .')/.test(text);",
      "obj.cron.schedule('0 8 * * *', task);",
      "if (ready) {} /new Cron('0 8 . . .')/.test(text);",
      "const ratio = total / 2;",
      "cron /* context */ . schedule('0 9 * * *', task);",
    ].join('\n');
    expect(extractFromContent(source, 'jobs.js')).toMatchObject([{expression: '0 9 * * *', line: 10}]);
  });

  it('skips computed expressions, template patterns, unknown timezones and indirect options', () => {
    const source = [
      "cron.schedule(pattern, task);",
      "cron.schedule('0 1 * * *' + suffix, task);",
      "cron.schedule(`0 2 * * *`, task);",
      "cron.schedule('0 3 * * *', task, { timezone: zone });",
      "cron.schedule('0 4 * * *', task, { timezone: 'Mars/Olympus' });",
      "cron.schedule('0 5 * * *', task, { timezone: 'Asia/Karachi', ...options });",
      "cron.schedule('0 6 * * *', task, { ['timezone']: 'UTC' });",
      "cron.schedule('0 7 * * *', task, opts);",
      "new Cron('0 8 * * *', buildOptions(() => {}));",
      "new Cron('0 9 * * *', { timezone: 'UTC' }, callback);",
      "cron.schedule('0 10 * * *', () => { const nested = {timezone: 'UTC'}; });",
      "cron.schedule('0 11 * * *', task, { nested: { timezone: 'UTC' } });",
    ].join('\n');
    const jobs = extractFromContent(source, 'jobs.ts');
    expect(jobs.map((job) => [job.expression, job.timeZone, job.timeZoneSource])).toEqual([
      ['0 9 * * *', 'UTC', 'explicit'], ['0 10 * * *', undefined, 'inferred'], ['0 11 * * *', undefined, 'inferred'],
    ]);
  });

  it('avoids incompatible runtime dialects and keeps ordinary invalid cron for CV001', () => {
    const source = [
      "new Cron('2027-01-01T00:00:00');",
      "new Cron('0 0 0 1 1 * 2027');",
      "new Cron('*/30 * * * * *');",
      "new Cron('0 0 * * *', { utcOffset: 360 });",
      "new Cron('0 0 1 * 1', { domAndDow: true });",
      "cron.schedule('0 0 1 * 1', task);",
      "cron.schedule('0 0 L * *', task);",
      "cron.schedule('0 22-2 * * *', task);",
      "new Cron('0 0 1 * 1');",
      "cron.schedule('99 2 * * *', task);",
      "cron.schedule('0 0 LW * *', task);",
      "new Cron('0 0 LW * *');",
      "new Cron('0 0 0 LW,15 * *');",
    ].join('\n');
    const jobs = extractFromContent(source, 'jobs.ts');
    expect(jobs.map((job) => job.expression)).toEqual(['0 0 1 * 1', '99 2 * * *']);
    expect(lintJobs(jobs, {year: 2026}).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ruleId: 'CV003', line: 9}), expect.objectContaining({ruleId: 'CV001', line: 10}),
    ]));
  });

  it('groups inferred Node schedules in the audit timezone, not UTC', () => {
    const source = [
      "cron.schedule('0 2 * * *', task);",
      "new Cron('0 2 * * *', {timezone: 'UTC'});",
      "new Cron('0 2 * * *', {timezone: 'Europe/Berlin'});",
    ].join('\n');
    const jobs = extractFromContent(source, 'src/jobs.ts');
    const audit = {year: 2026, timeZone: 'Europe/Berlin'};
    expect(lintJobs(jobs.slice(0, 2), audit).diagnostics.filter((d) => d.ruleId === 'CV006')).toEqual([]);
    expect(lintJobs([jobs[0]!, jobs[2]!], audit).diagnostics.filter((d) => d.ruleId === 'CV006')).toEqual([
      expect.objectContaining({message: expect.stringContaining('02:00 Europe/Berlin')}),
    ]);
    expect(lintJobs(jobs.slice(0, 2), {year: 2026}).diagnostics.filter((d) => d.ruleId === 'CV006')).toEqual([
      expect.objectContaining({message: expect.stringContaining('02:00 UTC')}),
    ]);
  });

  it('does not flag equal schedules for unknown Node callback targets as duplicates', () => {
    const source = [
      "cron.schedule('0 2 * * *', chargeAccounts);",
      "new Cron('0 2 * * *', () => sendReminders());",
    ].join('\n');
    const jobs = extractFromContent(source, 'src/jobs.ts');
    expect(jobs).toHaveLength(2);
    const diagnostics = lintJobs(jobs).diagnostics;
    expect(diagnostics.filter((d) => d.ruleId === 'CV007')).toEqual([]);
    expect(diagnostics.filter((d) => d.ruleId === 'CV006')).toHaveLength(1);
  });

  it('uses explicit and audit timezones for wall-clock hazards without promising runtime behavior', () => {
    const source = [
      "cron.schedule('30 2 * * *', task, { timezone: 'America/New_York' });",
      "new Cron('30 1 * * *', { timezone: 'America/New_York' });",
      "cron.schedule('30 2 * * *', task);",
    ].join('\n');
    const jobs = extractFromContent(source, 'jobs.ts');
    const options = {year: 2026, timeZone: 'Europe/Berlin'};
    const result = lintJobs(jobs, options);
    expect(result.diagnostics.filter((d) => d.ruleId === 'CV004')).toEqual(expect.arrayContaining([
      expect.objectContaining({line: 1, message: expect.stringContaining('spring-forward gap in America/New_York')}),
      expect.objectContaining({line: 2, message: expect.stringContaining('fall-back overlap in America/New_York')}),
      expect.objectContaining({line: 3, message: expect.stringContaining('spring-forward gap in Europe/Berlin')}),
    ]));
    expect(buildReportData(result, options).jobs.map((job) => job.timeZone)).toEqual(['America/New_York', 'America/New_York', 'Europe/Berlin']);
  });
});

describe('Spring @Scheduled extraction', () => {
  it('reads Java and Kotlin annotations with exact annotation lines and explicit zones', () => {
    const java = [
      'class Jobs {',
      '  @Scheduled(cron = "0 30 2 * * *")',
      '  void run() {}',
      '  @org.springframework.scheduling.annotation.Scheduled(',
      '      zone = "Europe/Berlin",',
      '      cron = "@daily"',
      '  ) void other() {}',
      '}',
    ].join('\n');
    const kotlin = [
      '@Scheduled(cron = "0 0 9 * * MON-FRI", zone = "UTC",)',
      'fun run() {}',
      '@Scheduled(cron = """@hourly""")',
      'fun other() {}',
    ].join('\n');
    expect(extractFromContent(java, 'src/main/java/Jobs.java')).toEqual([
      {expression: '30 2 * * *', platform: 'spring-scheduled', file: 'src/main/java/Jobs.java', line: 2, timeZoneSource: 'inferred'},
      {expression: '@daily', platform: 'spring-scheduled', file: 'src/main/java/Jobs.java', line: 4, timeZone: 'Europe/Berlin', timeZoneSource: 'explicit'},
    ]);
    expect(extractFromContent(kotlin, 'src/main/kotlin/Jobs.kt').map(j => [j.line, j.expression, j.timeZone])).toEqual([
      [1, '0 9 * * 1,2,3,4,5', 'UTC'], [3, '@hourly', undefined],
    ]);
  });

  it('skips comments, literals, placeholders, unsupported seconds/day selectors and computed zones', () => {
    const source = [
      '// @Scheduled(cron = "@daily")',
      '/* @Scheduled(cron = "@daily") */',
      'val text = """@Scheduled(cron = "@daily")"""',
      '/* outer /* nested */ @Scheduled(cron = "@daily") */',
      '@Scheduled(cron = "${job.cron}")',
      '@Scheduled(cron = "@daily", zone = zoneName)',
      '@Scheduled(cron = "@daily", zone = "${job.zone}")',
      '@Scheduled(cron = "@hourly", zone = "Not/AZone")',
      '@Scheduled(cron = "0 2 1 * * ?")',
      '@Scheduled(cron = "0 2 1 L * *")',
      '@Scheduled(cron = "0 2 1 10W * *")',
      '@Scheduled(cron = "0 2 1 * * MON#2")',
      '@Scheduled(cron = "* 2 1 * * *")',
      '@Scheduled(cron = "30 2 1 * * *")',
      '@Scheduled(cron = "2 1 * * *")',
      '@Scheduled(cron = "0 2 1 13 * MON")',
      '@Scheduled(cron = "-")',
      '@Scheduled(cron = "@daily" + suffix)',
      '@Scheduled(fixedRate = 5000)',
      '@other.Scheduled(cron = "@daily")',
      '@Scheduled(cron = "0 2 1 * * *", zone = "")',
    ].join('\n');
    expect(extractFromContent(source, 'Jobs.kt').map(j => [j.line, j.expression])).toEqual([[21, '2 1 * * *']]);
    for (const file of ['src/test/java/Jobs.java', 'tests/Jobs.kt', 'src/integrationTest/kotlin/Jobs.kt', 'src/androidTest/Jobs.kt', 'Jobs.js']) {
      expect(extractFromContent('@Scheduled(cron = "@daily")', file)).toEqual([]);
    }
  });

  it('normalizes Spring weekday steps, Sunday 0/7, names and full-span day fields', () => {
    const source = [
      '@Scheduled(cron = "0 0 9 * JUL */2")',
      '@Scheduled(cron = "0 0 9 * * SUN-WED")',
      '@Scheduled(cron = "0 0 9 * * 0,7")',
      '@Scheduled(cron = "0 0 9 1-31 * WED")',
      '@Scheduled(cron = "0 0 9 13 * 0-7")',
    ].join('\n');
    expect(extractFromContent(source, 'Jobs.java').map(j => j.expression)).toEqual([
      '0 9 * 7 0,1,3,5', '0 9 * * 0,1,2,3', '0 9 * * 0', '0 9 * * 3', '0 9 13 * *',
    ]);
  });
});

describe('Go robfig/cron extraction', () => {
  it('extracts double-quoted and raw literals, with exact call lines and prefixes', () => {
    const go = [
      'package main',
      'func install() {',
      '  c.AddFunc("0 9 * * 1-5", run)',
      '  c.AddJob(',
      '    `CRON_TZ=Europe/Berlin @daily`, job,',
      '  )',
      '  scheduler.AddFunc("TZ=UTC @hourly", func() {})',
      '  c.AddFunc("0 9 * JAN MON-FRI", run)',
      '  c.AddFunc("0 9 * * *", run)',
      '}',
    ].join('\n');
    expect(extractFromContent(go, 'jobs.go')).toEqual([
      { expression: '0 9 * * 1-5', platform: 'go-cron', file: 'jobs.go', line: 3, timeZoneSource: 'inferred' },
      { expression: '@daily', platform: 'go-cron', file: 'jobs.go', line: 4, timeZone: 'Europe/Berlin', timeZoneSource: 'explicit' },
      { expression: '@hourly', platform: 'go-cron', file: 'jobs.go', line: 7, timeZone: 'UTC', timeZoneSource: 'explicit' },
      { expression: '0 9 * 1 1-5', platform: 'go-cron', file: 'jobs.go', line: 8, timeZoneSource: 'inferred' },
      { expression: '0 9 * * *', platform: 'go-cron', file: 'jobs.go', line: 9, timeZoneSource: 'inferred' },
    ]);
    expect(extractFromContent(go, 'jobs_test.go')).toEqual([]);
    expect(extractFromContent(go, 'jobs.txt')).toEqual([]);
  });

  it('ignores comments, decoy strings and computed/unsupported schedules', () => {
    const go = [
      '// c.AddFunc("@daily", run)',
      '/* c.AddJob("@daily", job) */',
      'const decoy = `c.AddFunc("@daily", run)`',
      'const quoted = "c.AddFunc(\\"@daily\\", run)"',
      'c.AddFunc("@every 10m", run)',
      'c.AddFunc("@daily" + suffix, run)',
      'c.AddFunc(spec, run)',
      'c.AddFunc(strings.TrimSpace("@daily"), run)',
      'c.AddFunc("0 0 9 * * *", run)',
      'c.AddFunc("0 9 * * 7", run)',
      'c.AddFunc("TZ=Not/AZone @daily", run)',
      'c.AddFunc("0 9 L * 1", run)',
      'c.AddFunc("0 9 * * *", run)',
    ].join('\n');
    expect(extractFromContent(go, 'jobs.go').map(j => [j.line, j.expression])).toEqual([[13, '0 9 * * *']]);
  });

  it('handles raw multiline literals, escaped whitespace and comments before the first argument', () => {
    const go = [
      'c.AddFunc(/* schedule */',
      '  `0 9',
      '    * * 1-5`, run)',
      'c.AddJob("0\\t9 * * 1-5", job)',
      'c.AddFunc("0 9 ? * MON", run)',
    ].join('\n');
    expect(extractFromContent(go, 'jobs.go').map(j => [j.line, j.expression])).toEqual([
      [1, '0 9 * * 1-5'], [4, '0 9 * * 1-5'], [5, '0 9 * * 1'],
    ]);
  });
});

describe('Spring scheduling integration', () => {
  it('does not interpret annotations inside templates or Java text blocks', () => {
    const kotlin = 'val decoy = "${"""@Scheduled(cron = "@daily")"""}"\n@Scheduled(cron = "@DAILY")';
    const java = 'String text = """\n@Scheduled(cron = "@daily")\n""";\n@Scheduled(cron = "@daily")';
    expect(extractFromContent(kotlin, 'Jobs.kt').map(j => [j.line, j.expression])).toEqual([[2, '@daily']]);
    expect(extractFromContent(java, 'Jobs.java').map(j => [j.line, j.expression])).toEqual([[4, '@daily']]);
  });

  it('respects explicit and audit timezone for report, DST and collisions without guessing method identity', () => {
    const source = [
      '@Scheduled(cron = "0 30 2 * * *")',
      '@Scheduled(cron = "0 30 2 * * *", zone = "UTC")',
      '@Scheduled(cron = "0 30 2 * * *", zone = "Europe/Berlin")',
      '@Scheduled(cron = "0 30 2 * * *", zone = "Europe/Berlin")',
    ].join('\n');
    const jobs = extractFromContent(source, 'Jobs.java');
    const options = {year: 2026, timeZone: 'Europe/Berlin'};
    const result = lintJobs(jobs, options);
    expect(result.diagnostics.filter(d => d.ruleId === 'CV006')).toEqual([
      expect.objectContaining({message: expect.stringContaining('3 scheduled jobs collide at 02:30 Europe/Berlin')}),
    ]);
    expect(result.diagnostics.filter(d => d.ruleId === 'CV007')).toEqual([]);
    expect(result.diagnostics.filter(d => d.ruleId === 'CV004').map(d => d.line)).toEqual([1, 1, 3, 3, 4, 4]);
    expect(result.diagnostics.filter(d => d.ruleId === 'CV004').map(d => d.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('spring-forward gap in Europe/Berlin'),
      expect.stringContaining('fall-back overlap in Europe/Berlin'),
      expect.stringContaining('library/version determines'),
    ]));
    expect(buildReportData(result, options).jobs.map(j => j.timeZone)).toEqual(['Europe/Berlin', 'UTC', 'Europe/Berlin', 'Europe/Berlin']);
  });
});

describe('Spring Sunday range version compatibility', () => {
  it('skips equal Sunday endpoints that changed semantics between Spring versions', () => {
    const ambiguous = ['SUN-SUN', '7-7', 'SUN-7', '7-SUN', 'SUN-SUN/2', '7-7/2', 'SUN-7/3', '7-SUN/3'];
    const valid = ['SUN-WED', '7-3/2', 'SUN-WED/2', 'FRI-SUN', '5-7/2', 'SUN/2', '7'];
    const source = [...ambiguous, ...valid].map(field => '@Scheduled(cron = "0 0 9 * * ' + field + '")').join('\n');
    expect(extractFromContent(source, 'Jobs.java').map(j => [j.line, j.expression])).toEqual([
      [9, '0 9 * * 0,1,2,3'], [10, '0 9 * * 0,2'], [11, '0 9 * * 0,2'],
      [12, '0 9 * * 0,5,6'], [13, '0 9 * * 0,5'], [14, '0 9 * * 0'], [15, '0 9 * * 0'],
    ]);
  });
});

describe('Spring literal space fields and exact-case timezones', () => {
  it('skips raw non-space field separators, offsets and incorrectly cased zone identifiers', () => {
    const source = [
      '@Scheduled(cron = """0\t0\t9\t*\t*\t*""")',
      '@Scheduled(cron = """0 0\n9 * * *""")',
      '@Scheduled(cron = "0 0 9 * * *", zone = "+05:30")',
      '@Scheduled(cron = "0 0 9 * * *", zone = "-03")',
      '@Scheduled(cron = "0 0 9 * * *", zone = "america/new_york")',
      '@Scheduled(cron = "0 0 9 * * *", zone = "America/new_York")',
      '@Scheduled(cron = "0  0  9  *  *  *", zone = "America/New_York")',
      '@Scheduled(cron = "@daily", zone = "UTC")',
      '@Scheduled(cron = "@daily", zone = "Asia/Kolkata")',
      '@Scheduled(cron = "@daily", zone = "Etc/GMT+5")',
      '@Scheduled(cron = "@daily", zone = "US/Eastern")',
      '@Scheduled(cron = "@daily", zone = "Etc/UTC")',
    ].join('\n');
    expect(extractFromContent(source, 'Jobs.kt').map(j => [j.line, j.expression, j.timeZone])).toEqual([
      [8, '0 9 * * *', 'America/New_York'], [9, '@daily', 'UTC'],
      [10, '@daily', 'Asia/Kolkata'], [11, '@daily', 'Etc/GMT+5'],
      [12, '@daily', 'US/Eastern'], [13, '@daily', 'Etc/UTC'],
    ]);
  });
});

describe('Spring Java Unicode preprocessing', () => {
  it('skips Java files with raw Unicode escapes instead of guessing lexical comment boundaries', () => {
    const source = String.raw`\u002f\u002f @Scheduled(cron = "@daily")
@Scheduled(cron = "@hourly")`;
    expect(extractFromContent(source, 'Jobs.java')).toEqual([]);
    // No Java preprocessing applies to Kotlin source.
    expect(extractFromContent('@Scheduled(cron = "@hourly")', 'Jobs.kt')).toHaveLength(1);
  });
});

describe('Go cron integration', () => {
  it('preserves day-field semantics, names, and aliases for default robfig/cron v3', () => {
    const go = [
      'c.AddFunc("0 9 */2 * MON", run)',
      'c.AddFunc("0 9 */1 JUL WED", run)',
      'c.AddFunc("0 9 1,* * FRI", run)',
      'c.AddFunc("0 9 * * ?/2", run)',
      'c.AddFunc("TZ=Local @monthly", run)',
      'c.AddFunc("TZ=UTC", run)',
      'c.AddFunc("0 9 * * 1-7", run)',
      'c.AddFunc("0 9 * * 1/2", run)',
    ].join('\n');
    expect(extractFromContent(go, 'jobs.go').map(j => [j.expression, j.timeZoneSource])).toEqual([
      ['0 9 */2 * 1', 'inferred'], ['0 9 * 7 3', 'inferred'],
      ['0 9 * * 5', 'inferred'], ['0 9 * * */2', 'inferred'],
      ['@monthly', 'inferred'], ['0 9 * * 1/2', 'inferred'],
    ]);
  });

  it('uses audit and explicit timezones for collisions and reports without assuming task identities', () => {
    const go = [
      'c.AddFunc("30 2 * * *", task1)',
      'c.AddJob("TZ=UTC 30 2 * * *", task2)',
      'c.AddFunc("CRON_TZ=Europe/Berlin 30 2 * * *", task3)',
    ].join('\n');
    const jobs = extractFromContent(go, 'jobs.go');
    const options = {year: 2026, timeZone: 'Europe/Berlin'};
    const result = lintJobs(jobs, options);
    expect(result.diagnostics.filter(d => d.ruleId === 'CV006')).toEqual([
      expect.objectContaining({message: expect.stringContaining('2 scheduled jobs collide at 02:30 Europe/Berlin')}),
    ]);
    expect(result.diagnostics.filter(d => d.ruleId === 'CV007')).toEqual([]);
    expect(result.diagnostics.filter(d => d.ruleId === 'CV004').map(d => d.line)).toEqual([1, 1, 3, 3]);
    expect(buildReportData(result, options).jobs.map(j => j.timeZone)).toEqual(['Europe/Berlin', 'UTC', 'Europe/Berlin']);
  });
});

describe('systemdTimerExtractor', () => {
  it('extracts calendar shorthand declarations in Timer only, with exact CRLF lines and unit name', () => {
    const unit = [
      '[Unit]',
      'OnCalendar=daily',
      '[Timer]',
      '# OnCalendar=hourly',
      '; OnCalendar=monthly',
      ' OnCalendar = minutely ',
      'OnCalendar=hourly',
      'OnCalendar=daily',
      'OnCalendar=weekly',
      'OnCalendar=monthly',
      'OnCalendar=annually',
      'OnCalendar=quarterly',
      'OnCalendar=semiannually',
      'OnBootSec=5min',
      '[Install]',
      'OnCalendar=yearly',
    ].join('\r\n');
    const file = 'units/backup.timer';
    expect(extractFromContent(unit, file)).toEqual([
      '* * * * *', '0 * * * *', '0 0 * * *', '0 0 * * 1',
      '0 0 1 * *', '0 0 1 1 *', '0 0 1 1,4,7,10 *', '0 0 1 1,7 *',
    ].map((expression, i) => ({
      expression, file, line: i + 6, platform: 'systemd', jobName: 'backup.timer',
      timeZone: undefined, timeZoneSource: 'inferred',
    })));
    expect(extractFromContent(unit, 'units/backup.service')).toEqual([]);
  });

  it('normalizes representable literal time/date components, lists, ranges and repetitions', () => {
    const unit = [
      '[Timer]',
      'OnCalendar=*-*-* 02:30:00 UTC',
      'OnCalendar=Monday..Friday,Sun *-*-* 07:15 Europe/Berlin',
      'OnCalendar=*-01,07-01 9:0',
      'OnCalendar=12..14:10,20,30',
      'OnCalendar=*:2/15',
      'OnCalendar=*-1..7/3-1',
      'OnCalendar=10-15',
      'OnCalendar=Sat,Sun',
      'OnCalendar=daily UTC',
      'OnCalendar=Mon..Fri *-*-* \\',
      '# a continuation comment',
      '  08:30:00',
    ].join('\n');
    const jobs = extractFromContent(unit, 'jobs.timer');
    expect(jobs.map(({expression, line, timeZone, timeZoneSource}) => ({expression, line, timeZone, timeZoneSource}))).toEqual([
      {expression: '30 2 * * *', line: 2, timeZone: 'UTC', timeZoneSource: 'explicit'},
      {expression: '15 7 * * 0,1,2,3,4,5', line: 3, timeZone: 'Europe/Berlin', timeZoneSource: 'explicit'},
      {expression: '0 9 1 1,7 *', line: 4, timeZone: undefined, timeZoneSource: 'inferred'},
      {expression: '10,20,30 12,13,14 * * *', line: 5, timeZone: undefined, timeZoneSource: 'inferred'},
      {expression: '2,17,32,47 * * * *', line: 6, timeZone: undefined, timeZoneSource: 'inferred'},
      {expression: '0 0 1 1,4,7 *', line: 7, timeZone: undefined, timeZoneSource: 'inferred'},
      {expression: '0 0 15 10 *', line: 8, timeZone: undefined, timeZoneSource: 'inferred'},
      {expression: '0 0 * * 0,6', line: 9, timeZone: undefined, timeZoneSource: 'inferred'},
      {expression: '0 0 * * *', line: 10, timeZone: 'UTC', timeZoneSource: 'explicit'},
      {expression: '30 8 * * 1,2,3,4,5', line: 11, timeZone: undefined, timeZoneSource: 'inferred'},
    ]);
    expect(lintJobs(jobs).diagnostics.filter((d) => d.ruleId === 'CV001')).toEqual([]);
  });

  it('ignores unsupported calendar syntax and monotonic triggers without misleading cron entries', () => {
    const unit = [
      '[Timer]',
      'OnCalendar=2026-*-* 02:00',
      'OnCalendar=2026..2030-*-* 02:00',
      'OnCalendar=*-*-* 02:00:30',
      'OnCalendar=*-*-* 02:00:*',
      'OnCalendar=*-*-* 02:00:00.1',
      'OnCalendar=*-02~03 02:00',
      'OnCalendar=Mon *-*-01 02:00',
      'OnCalendar=*-13-01 02:00',
      'OnCalendar=*-*-* 24:00',
      'OnCalendar=*-*-* 02:60',
      'OnCalendar=*-*-* 5..3:00',
      'OnCalendar=*:1/0',
      'OnCalendar=Fri..Mon 05:00',
      'OnCalendar=daily Mars/Olympus',
      'OnCalendar=hourly # not a systemd unit-file comment',
      'OnBootSec=10min',
      'OnUnitActiveSec=20min',
      'OnCalendar=daily',
    ].join('\n');
    expect(extractFromContent(unit, 'jobs.timer')).toMatchObject([{expression: '0 0 * * *', line: 19}]);
  });

  it('respects assignment resets and skips a timer with a nonzero or unknown randomized offset', () => {
    const unit = [
      '[Timer]',
      'OnCalendar=daily',
      'OnCalendar=',
      'OnCalendar=weekly',
      'OnUnitActiveSec=',
      'OnCalendar=monthly',
      'RandomizedDelaySec=10min',
      'RandomizedDelaySec=0s',
      'RandomizedOffsetSec=0',
    ].join('\n');
    expect(extractFromContent(unit, 'jobs.timer')).toMatchObject([{expression: '0 0 1 * *', line: 6}]);
    for (const setting of ['RandomizedDelaySec=2s', 'RandomizedOffsetSec=3min', 'RandomizedDelaySec=%i']) {
      expect(extractFromContent(unit + '\n' + setting, 'jobs.timer')).toEqual([]);
    }
  });

  it('does not treat multiple calendar expressions of the same unit as separate colliding jobs', () => {
    const triggers = extractFromContent('[Timer]\nOnCalendar=daily\nOnCalendar=weekly', 'one.timer');
    const audit = { year: 2026, timeZone: 'UTC' };
    const same = lintJobs(triggers, audit);
    expect(same.diagnostics.some((d) => d.ruleId === 'CV006')).toBe(false);
    expect(buildReportData(same, audit).collisions).toEqual([]);
    const other = extractFromContent('[Timer]\nOnCalendar=daily', 'two.timer');
    const result = lintJobs([...triggers, ...other], audit);
    expect(result.diagnostics.filter((d) => d.ruleId === 'CV006')).toEqual([
      expect.objectContaining({message: expect.stringContaining('2 scheduled jobs collide')}),
    ]);
    expect(buildReportData(result, audit).collisions).toMatchObject([{count: 2}]);
  });

  it('uses audit TZ for inferred calendar jobs and treats explicit UTC separately', () => {
    const [local] = extractFromContent('[Timer]\nOnCalendar=02:30', 'local.timer');
    const [utc] = extractFromContent('[Timer]\nOnCalendar=02:30 UTC', 'utc.timer');
    const [berlin] = extractFromContent('[Timer]\nOnCalendar=02:30 Europe/Berlin', 'berlin.timer');
    const audit = {year: 2026, timeZone: 'Europe/Berlin'};
    const jobs = [local!, utc!, berlin!];
    const result = lintJobs(jobs, audit);
    expect(result.diagnostics.filter((d) => d.ruleId === 'CV006')).toEqual([
      expect.objectContaining({message: expect.stringContaining('02:30 Europe/Berlin')}),
    ]);
    expect(result.diagnostics.filter((d) => d.ruleId === 'CV004')).toEqual(expect.arrayContaining([
      expect.objectContaining({file: 'local.timer', message: expect.stringContaining('spring-forward gap in Europe/Berlin')}),
    ]));
    expect(buildReportData(result, audit).jobs.map((job) => job.timeZone)).toEqual(['Europe/Berlin', 'UTC', 'Europe/Berlin']);
  });
});
