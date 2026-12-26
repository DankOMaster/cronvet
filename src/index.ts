import { resolve } from 'node:path';
import { loadProjectConfig } from './config.js';
import { scanDirectory } from './extractors/index.js';
import { runRules } from './rules/index.js';
import type { CheckOptions, CheckResult, CronJobEntry } from './types.js';

export { CONFIG_FILENAMES, loadProjectConfig, matchesExcludePattern } from './config.js';
export type { CronvetConfig } from './config.js';
export { convertCron, VALID_CONVERT_TARGETS } from './convert.js';
export type { ConvertResult, ConvertTarget } from './convert.js';
export {
  calculateScheduleBudget,
  diffGitSchedules,
  diffSchedules,
  estimateMonthlyRuns,
  scanGitRef,
} from './diff.js';
export type {
  DiffAddedRemovedJob,
  DiffGitOptions,
  DiffModifiedJob,
  DiffSchedulesOptions,
  JobBudgetRow,
  MonthlyRunsOptions,
  PlatformBudgetRow,
  ScheduleBudgetResult,
  ScheduleDiffResult,
} from './diff.js';
export { exportSchedules, VALID_EXPORT_FORMATS } from './export.js';
export type { ExportFormat, ExportSchedulesOptions, ExportSchedulesResult } from './export.js';
export { BUILTIN_EXTRACTORS, extractFromContent, scanDirectory } from './extractors/index.js';
export { handleMcpRequest, MCP_PROTOCOL_VERSION, MCP_TOOLS, startMcpServer } from './mcp.js';
export type { JsonRpcRequest, JsonRpcResponse, McpToolDefinition } from './mcp.js';
export { CRON_ALIASES, explainCron, matchesDateParts, parseCron } from './parser.js';
export { buildReportData, generateHtmlReport } from './report.js';
export type { CollisionSlot, ReportData, ReportDstWindow, ReportJobRow } from './report.js';
export { BUILTIN_RULES, runRules } from './rules/index.js';
export { formatSarif } from './sarif.js';
export type { FormatSarifOptions } from './sarif.js';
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
export { applyStaggerPlan, suggestStaggeredSchedules } from './stagger.js';
export type {
  ApplyStaggerResult,
  StaggerOptions,
  StaggerPlan,
  StaggerSkipped,
  StaggerSuggestion,
} from './stagger.js';
export {
  applyInlineSuppressions,
  getInlineIgnoredRules,
  parseIgnoreComment,
} from './suppression.js';
export { CronAssertionError, expectCron } from './test-helper.js';
export type { CronExpectation } from './test-helper.js';
export {
  analyzeWindow,
  getRunsInRange,
  parseWindowTimestamp,
  resolveJobTimeZone,
} from './window.js';
export type {
  RunsInRangeOptions,
  RunsInRangeResult,
  WindowAnalysisOptions,
  WindowAnalysisResult,
  WindowFiring,
  WindowJobSummary,
} from './window.js';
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
  const { config } = loadProjectConfig(absRoot);
  const effectiveTimeZone = options.timeZone ?? config.timeZone;
  const effectiveYear = options.year ?? config.year;
  const effectiveIgnoreRules = [
    ...(config.ignoreRules ?? []),
    ...(options.ignoreRules ?? []),
  ];
  const effectiveExclude = [
    ...(config.exclude ?? []),
    ...(options.exclude ?? []),
  ];

  const { filesScanned, jobs } = scanDirectory(
    absRoot,
    options.extractors,
    effectiveExclude,
  );
  const diagnostics = runRules(jobs, {
    timeZone: effectiveTimeZone,
    year: effectiveYear,
    ignoreRules: effectiveIgnoreRules,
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
