import { resolve } from 'node:path';
import { scanDirectory } from './extractors/index.js';
import { runRules } from './rules/index.js';
import type { CheckOptions, CheckResult, CronJobEntry } from './types.js';

export { BUILTIN_EXTRACTORS, extractFromContent, scanDirectory } from './extractors/index.js';
export { CRON_ALIASES, explainCron, matchesDateParts, parseCron } from './parser.js';
export { buildReportData, generateHtmlReport } from './report.js';
export type { CollisionSlot, ReportData, ReportDstWindow, ReportJobRow } from './report.js';
export { BUILTIN_RULES, runRules } from './rules/index.js';
export {
  estimateMinIntervalMinutes,
  findDstIssues,
  findDstTransitions,
  formatZonedDate,
  getNextRuns,
  getUtcOffsetMinutes,
  getZonedParts,
  isValidTimeZone,
} from './simulator.js';
export { CronAssertionError, expectCron } from './test-helper.js';
export type { CronExpectation } from './test-helper.js';
export type * from './types.js';

/**
 * Scan a project directory for scheduled jobs across supported platforms
 * and run all active `cronvet` lint rules against them.
 */
export function checkProject(
  rootDir: string,
  options: CheckOptions = {},
): CheckResult {
  const absRoot = resolve(rootDir);
  const { filesScanned, jobs } = scanDirectory(absRoot, options.extractors);
  const diagnostics = runRules(jobs, {
    timeZone: options.timeZone,
    year: options.year,
    ignoreRules: options.ignoreRules,
    extraRules: options.rules,
  });

  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;

  for (const d of diagnostics) {
    if (d.severity === 'error') errorCount++;
    else if (d.severity === 'warning') warningCount++;
    else infoCount++;
  }

  return {
    rootDir: absRoot,
    filesScanned,
    jobs,
    diagnostics,
    errorCount,
    warningCount,
    infoCount,
  };
}

/**
 * Lint an explicit in-memory list of cron job entries without touching the filesystem.
 */
export function lintJobs(
  jobs: CronJobEntry[],
  options: Omit<CheckOptions, 'extractors'> = {},
): CheckResult {
  const diagnostics = runRules(jobs, {
    timeZone: options.timeZone,
    year: options.year,
    ignoreRules: options.ignoreRules,
    extraRules: options.rules,
  });

  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;

  for (const d of diagnostics) {
    if (d.severity === 'error') errorCount++;
    else if (d.severity === 'warning') warningCount++;
    else infoCount++;
  }

  return {
    rootDir: '<memory>',
    filesScanned: 0,
    jobs,
    diagnostics,
    errorCount,
    warningCount,
    infoCount,
  };
}
