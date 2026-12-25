import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { extractFromContent, scanDirectory, terraformExtractor } from '../src/extractors/index.js';
import { buildReportData, lintJobs } from '../src/index.js';

describe('terraformExtractor', () => {
  it('extracts Google Cloud Scheduler and CloudWatch jobs with exact source locations', () => {
    const hcl = [
      'resource "google_cloud_scheduler_job" "morning" {',
      '  time_zone = "Europe/Berlin"',
      '  name = "configured-cloud-name"',
      '  schedule = "0 7 * * 1-5"',
      '}',
      'resource "aws_cloudwatch_event_rule" "nightly" {',
      '  schedule_expression = "cron(30 2 ? * 2-6 *)"',
      '}',
      'resource "google_cloud_scheduler_job" "hourly" { schedule = "0 * * * *" }',
    ].join('\r\n');
    expect(terraformExtractor.matches('infra/scheduler.tf')).toBe(true);
    expect(terraformExtractor.matches('infra/scheduler.tf.json')).toBe(false);
    expect(terraformExtractor.matches('infra/scheduler.tfvars')).toBe(false);
    expect(extractFromContent(hcl, 'infra/jobs.tf')).toEqual([
      { platform: 'terraform', file: 'infra/jobs.tf', jobName: 'morning', expression: '0 7 * * 1-5', line: 4, timeZone: 'Europe/Berlin', timeZoneSource: 'explicit' },
      { platform: 'terraform', file: 'infra/jobs.tf', jobName: 'nightly', expression: '30 2 * * 1-5', line: 7, timeZone: 'UTC', timeZoneSource: 'platform-default' },
      { platform: 'terraform', file: 'infra/jobs.tf', jobName: 'hourly', expression: '0 * * * *', line: 9, timeZone: 'UTC', timeZoneSource: 'platform-default' },
    ]);
    expect(extractFromContent(hcl, 'other.txt')).toEqual([]);
  });

  it('ignores commented resources, unrelated resource types, nested attributes, and heredoc text', () => {
    const hcl = [
      '# resource "google_cloud_scheduler_job" "commented" { schedule = "0 0 * * *" }',
      '/*',
      'resource "aws_cloudwatch_event_rule" "ignored" { schedule_expression = "cron(0 0 * * ? *)" }',
      '*/',
      'resource "other" "irrelevant" { schedule = "0 0 * * *" }',
      'locals {',
      '  shell = <<-EOT',
      '    } resource "google_cloud_scheduler_job" "heredoc" {',
      '    schedule = "0 0 * * *"',
      '    }',
      '  EOT',
      '}',
      'resource "google_cloud_scheduler_job" "actual" {',
      '  http_target {',
      '    headers = {',
      '      schedule = "0 0 * * *"',
      '      time_zone = "America/New_York"',
      '    }',
      '    uri = "https://example.com/path/{literal}#fragment"',
      '  }',
      '  // time_zone = "Europe/Berlin"',
      '  schedule = /* inline */ "15 10 * * *" # intended',
      '  time_zone = "Asia/Karachi"',
      '}',
    ].join('\n');
    expect(extractFromContent(hcl, 'jobs.tf')).toMatchObject([
      { jobName: 'actual', line: 22, expression: '15 10 * * *', timeZone: 'Asia/Karachi' },
    ]);
  });

  it('skips dynamic values, templates, rate schedules and year-limited AWS cron expressions', () => {
    const hcl = [
      'resource "google_cloud_scheduler_job" "var" { schedule = var.cron }',
      'resource "google_cloud_scheduler_job" "interpolation" { schedule = "${var.cron}" }',
      'resource "google_cloud_scheduler_job" "nested_quotes" { schedule = "${format("%s", var.cron)}" }',
      'resource "google_cloud_scheduler_job" "computed" { schedule = format("%s", var.cron) }',
      'resource "google_cloud_scheduler_job" "conditional" { schedule = "0 2 * * *" == var.cron ? "0 2 * * *" : "0 3 * * *" }',
      'resource "google_cloud_scheduler_job" "template_directive" { schedule = "%{ if var.enabled }0 2 * * *%{ endif }" }',
      'resource "google_cloud_scheduler_job" "unknown_zone" {',
      '  schedule = "0 2 * * *"',
      '  time_zone = var.zone',
      '}',
      'resource "aws_cloudwatch_event_rule" "interval" { schedule_expression = "rate(5 minutes)" }',
      'resource "aws_cloudwatch_event_rule" "one_year" { schedule_expression = "cron(0 8 * * ? 2027)" }',
      'resource "aws_cloudwatch_event_rule" "remaining" { schedule_expression = "cron(0 8 * * ? *)" }',
    ].join('\n');
    expect(extractFromContent(hcl, 'jobs.tf')).toMatchObject([
      { jobName: 'remaining', expression: '0 8 * * *', line: 13, timeZone: 'UTC' },
    ]);
  });

  it('does not assume UTC for a time zone that cannot be resolved', () => {
    const hcl = [
      'resource "google_cloud_scheduler_job" "invalid_zone" {',
      '  schedule = "30 2 * * *"',
      '  time_zone = "Mars/Olympus"',
      '}',
      'resource "google_cloud_scheduler_job" "valid" { schedule = "30 2 * * *" }',
    ].join('\n');
    const jobs = extractFromContent(hcl, 'jobs.tf');
    expect(jobs).toMatchObject([{ jobName: 'valid', line: 5, timeZone: 'UTC' }]);
    expect(() => lintJobs(jobs, { year: 2026 })).not.toThrow();
  });

  it('uses the EventBridge weekday and restricted-year normalization without changing named weekdays', () => {
    const hcl = [
      'resource "aws_cloudwatch_event_rule" "numbered" { schedule_expression = "cron(0 9 ? * 1,3-7/2 *)" }',
      'resource "aws_cloudwatch_event_rule" "named" { schedule_expression = "cron(0 9 ? * MON-FRI *)" }',
      'resource "aws_cloudwatch_event_rule" "one_year" { schedule_expression = "cron(0 9 ? * MON-FRI 2027)" }',
    ].join('\n');
    expect(extractFromContent(hcl, 'jobs.tf').map((job) => job.expression)).toEqual([
      '0 9 * * 0,2-6/2',
      '0 9 * * MON-FRI',
    ]);
  });

  it('does not extract incomplete resources and preserves inline suppression line numbers', () => {
    const hcl = [
      'resource "google_cloud_scheduler_job" "ok" {',
      '  // cronvet-ignore CV004',
      '  schedule = "0 2 * * *"',
      '}',
      'resource "google_cloud_scheduler_job" "incomplete" {',
      '  schedule = "0 3 * * *"',
    ].join('\n');
    expect(extractFromContent(hcl, 'jobs.tf')).toMatchObject([
      { jobName: 'ok', line: 3, ignoredRules: ['CV004'] },
    ]);
  });

  it('flags Google Cloud Scheduler seconds and shorthand aliases while accepting 5-field cron', () => {
    const hcl = [
      'resource "google_cloud_scheduler_job" "six_fields" { schedule = "0 30 2 * * *" }',
      'resource "google_cloud_scheduler_job" "alias" { schedule = "@daily" }',
      'resource "google_cloud_scheduler_job" "five_fields" { schedule = "30 2 * * *" }',
      'resource "aws_cloudwatch_event_rule" "aws" { schedule_expression = "cron(30 2 * * ? *)" }',
    ].join('\n');
    const jobs = extractFromContent(hcl, 'jobs.tf');
    const limits = lintJobs(jobs, { year: 2026 }).diagnostics.filter((d) => d.ruleId === 'CV005');
    expect(limits).toMatchObject([
      { jobName: 'six_fields', line: 1, severity: 'error', message: expect.stringContaining('5-field POSIX cron') },
      { jobName: 'alias', line: 2, severity: 'error', message: expect.stringContaining('does not support cron alias') },
    ]);
  });

  it('ignores cached Terraform module copies but scans project-owned modules', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-tf-cache-'));
    try {
      mkdirSync(join(dir, 'modules', 'app'), { recursive: true });
      mkdirSync(join(dir, '.terraform', 'modules', 'app'), { recursive: true });
      writeFileSync(join(dir, 'main.tf'), 'resource "google_cloud_scheduler_job" "root" { schedule = "0 2 * * *" }');
      const module = 'resource "google_cloud_scheduler_job" "child" { schedule = "0 3 * * *" }';
      writeFileSync(join(dir, 'modules', 'app', 'jobs.tf'), module);
      writeFileSync(join(dir, '.terraform', 'modules', 'app', 'jobs.tf'), module);
      const scan = scanDirectory(dir);
      expect(scan.filesScanned).toBe(2);
      expect(scan.jobs.map((j) => j.file).sort()).toEqual(['main.tf', 'modules/app/jobs.tf']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps fixed UTC schedules and explicit Google time zones in CLI and DST analysis', () => {
    const hcl = [
      'resource "aws_cloudwatch_event_rule" "utc" { schedule_expression = "cron(30 2 * * ? *)" }',
      'resource "google_cloud_scheduler_job" "gcp_local" {',
      '  schedule = "30 2 * * *"',
      '  time_zone = "America/New_York"',
      '}',
      'resource "google_cloud_scheduler_job" "gcp_utc" { schedule = "30 2 * * *" }',
    ].join('\n');
    const opts = { year: 2026, timeZone: 'America/New_York' };
    const jobs = extractFromContent(hcl, 'jobs.tf');
    const result = lintJobs(jobs, opts);
    const dst = result.diagnostics.filter((d) => d.ruleId === 'CV004');
    for (const name of ['utc', 'gcp_utc']) {
      expect(dst.find((d) => d.jobName === name)).toMatchObject({ severity: 'info', message: expect.stringContaining('strictly in UTC') });
    }
    expect(dst.find((d) => d.jobName === 'gcp_local')).toMatchObject({ severity: 'warning', message: expect.stringContaining('spring-forward skip') });
    expect(buildReportData(result, opts).jobs.map((job) => ({ timeZone: job.timeZone, hazards: job.dstIssues.length }))).toEqual([
      { timeZone: 'UTC', hazards: 0 },
      { timeZone: 'America/New_York', hazards: 1 },
      { timeZone: 'UTC', hazards: 0 },
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-tf-test-'));
    try {
      writeFileSync(join(dir, 'jobs.tf'), hcl);
      const out: string[] = [];
      const err: string[] = [];
      expect(runCli(['list', dir, '--platform', 'terraform', '--format', 'json', '--tz', opts.timeZone], {
        stdout: (line) => out.push(line), stderr: (line) => err.push(line), isTty: false,
      })).toBe(0);
      expect(err).toEqual([]);
      expect(JSON.parse(out.join('\n')).schedules).toMatchObject([
        { jobName: 'utc', timeZone: 'UTC' },
        { jobName: 'gcp_local', timeZone: 'America/New_York' },
        { jobName: 'gcp_utc', timeZone: 'UTC' },
      ]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
