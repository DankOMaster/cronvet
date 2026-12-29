/**
 * Core types shared across the cronvet parser, simulator, extractors, rules, and CLI.
 */

export type CronFieldName =
  | 'second'
  | 'minute'
  | 'hour'
  | 'dayOfMonth'
  | 'month'
  | 'dayOfWeek';

export interface ParsedCronField {
  /** Original field text (e.g. "*\/15", "1-5", "*"). */
  raw: string;
  /** Sorted, deduplicated integer values matched by this field. */
  values: number[];
  /** True when the field is an unrestricted wildcard ("*"). */
  isWildcard: boolean;
  /** True when the field uses step syntax ("/"). */
  hasStep: boolean;
}

export interface ParsedCron {
  /** Raw input expression before alias expansion. */
  raw: string;
  /** Normalized whitespace-separated expression (aliases expanded to 5-field form). */
  normalized: string;
  /** True if the original expression was a shorthand alias like "@daily". */
  isAlias: boolean;
  /** Number of fields in the normalized expression (5 for POSIX, 6 if seconds present). */
  fieldCount: 5 | 6;
  second?: ParsedCronField;
  minute: ParsedCronField;
  hour: ParsedCronField;
  dayOfMonth: ParsedCronField;
  month: ParsedCronField;
  dayOfWeek: ParsedCronField;
}

export type CronParseResult =
  | { ok: true; cron: ParsedCron }
  | { ok: false; error: string; field?: CronFieldName };

export type Platform =
  | 'github-actions'
  | 'vercel'
  | 'cloudflare-workers'
  | 'crontab'
  | 'kubernetes'
  | 'gitlab-ci'
  | 'render'
  | 'pg-cron'
  | 'netlify'
  | 'aws-eventbridge'
  | 'celery-beat'
  | 'serverless'
  | 'nomad'
  | 'terraform'
  | 'spring-scheduled'
  | 'go-cron'
  | 'node-cron'
  | 'systemd'
  | 'generic';

export interface CronJobEntry {
  /** The cron expression string as written in the config file. */
  expression: string;
  /** Platform that owns this config file. */
  platform: Platform;
  /** File path relative to the scanned root directory. */
  file: string;
  /** 1-indexed line number in the source file. */
  line: number;
  /** Optional human-friendly job/workflow/route label. */
  jobName?: string;
  /** Effective IANA timezone for this schedule, if known. */
  timeZone?: string;
  /** Where the timezone came from. */
  timeZoneSource: 'explicit' | 'platform-default' | 'inferred';
  /**
   * Optional rule IDs/names suppressed via inline comments (e.g. `# cronvet-ignore CV005`).
   * `['*']` suppresses all rules for this job entry.
   */
  ignoredRules?: string[];
}

export interface ZonedDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  dayOfWeek: number; // 0 (Sun) - 6 (Sat)
}

export interface DstTransition {
  kind: 'spring-forward' | 'fall-back';
  /** Exact UTC timestamp when the offset change takes effect. */
  utcInstant: Date;
  /** UTC offset in minutes immediately before the transition. */
  offsetBeforeMinutes: number;
  /** UTC offset in minutes immediately after the transition. */
  offsetAfterMinutes: number;
  /** Wall-clock date/time entries that are either skipped (spring) or repeated (fall). */
  affectedMinutes: ZonedDateParts[];
}

export interface DstIssue {
  kind: 'spring-forward-skip' | 'fall-back-double';
  /** YYYY-MM-DD local wall-clock date of the affected run. */
  date: string;
  /** HH:MM local wall-clock time of the affected run. */
  wallTime: string;
  timeZone: string;
  offsetBeforeMinutes: number;
  offsetAfterMinutes: number;
}

export type Severity = 'error' | 'warning' | 'info';

export interface LintDiagnostic {
  ruleId: string;
  severity: Severity;
  message: string;
  hint?: string;
  file: string;
  line: number;
  expression: string;
  platform: Platform;
  jobName?: string;
}

export interface Extractor {
  /** Unique platform identifier (e.g. "github-actions"). */
  id: Platform;
  /** Display name (e.g. "GitHub Actions"). */
  name: string;
  /** Return true if this extractor handles the given repo-relative POSIX path. */
  matches(relativePath: string): boolean;
  /** Parse the file contents and return all cron schedules with 1-indexed line numbers. */
  extract(content: string, relativePath: string): CronJobEntry[];
}

export interface LintContext {
  jobs: CronJobEntry[];
  parsedByJob: Map<CronJobEntry, CronParseResult>;
  /** Optional target IANA timezone to simulate DST transitions against. */
  timeZone?: string;
  /** Calendar year used for DST & simulation analysis. */
  year: number;
}

export interface LintRule {
  id: string;
  name: string;
  description: string;
  defaultSeverity: Severity;
  check(context: LintContext): LintDiagnostic[];
}

export interface CheckOptions {
  /** Target IANA timezone for DST analysis (e.g. "America/New_York"). */
  timeZone?: string;
  /** Calendar year for DST simulation (defaults to current UTC year). */
  year?: number;
  /** Rule IDs to disable (e.g. ["CV006"]). */
  ignoreRules?: string[];
  /** Path prefixes or glob patterns to exclude from scanning. */
  exclude?: string[];
  /** Custom extractors to append to the built-in registry. */
  extractors?: Extractor[];
  /** Custom rules to append to the built-in registry. */
  rules?: LintRule[];
}

export interface CheckResult {
  rootDir: string;
  filesScanned: number;
  jobs: CronJobEntry[];
  diagnostics: LintDiagnostic[];
  errorCount: number;
  warningCount: number;
  infoCount: number;
}
