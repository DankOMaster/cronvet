import { parseCron } from '../parser.js';
import type {
  CronJobEntry,
  CronParseResult,
  LintContext,
  LintDiagnostic,
  LintRule,
} from '../types.js';
import { domDowOrTrapRule } from './dom-dow-or-trap.js';
import { dstTransitionRule } from './dst-transition.js';
import { duplicateScheduleRule } from './duplicate-schedule.js';
import { impossibleDateRule } from './impossible-date.js';
import { invalidSyntaxRule } from './invalid-syntax.js';
import { platformLimitsRule } from './platform-limits.js';
import { thunderingHerdRule } from './thundering-herd.js';
import { unevenStepRule } from './uneven-step.js';
import { wildcardMinuteTrapRule } from './wildcard-minute-trap.js';

export { domDowOrTrapRule } from './dom-dow-or-trap.js';
export { dstTransitionRule } from './dst-transition.js';
export { duplicateScheduleRule } from './duplicate-schedule.js';
export { impossibleDateRule } from './impossible-date.js';
export { invalidSyntaxRule } from './invalid-syntax.js';
export { platformLimitsRule } from './platform-limits.js';
export { thunderingHerdRule } from './thundering-herd.js';
export { unevenStepRule } from './uneven-step.js';
export { wildcardMinuteTrapRule } from './wildcard-minute-trap.js';

export const BUILTIN_RULES: readonly LintRule[] = [
  invalidSyntaxRule,
  impossibleDateRule,
  domDowOrTrapRule,
  dstTransitionRule,
  platformLimitsRule,
  thunderingHerdRule,
  duplicateScheduleRule,
  unevenStepRule,
  wildcardMinuteTrapRule,
];

export interface RunRulesOptions {
  timeZone?: string;
  year?: number;
  ignoreRules?: string[];
  extraRules?: readonly LintRule[];
}

/**
 * Run all active lint rules against a list of extracted `CronJobEntry` records.
 */
export function runRules(
  jobs: CronJobEntry[],
  options: RunRulesOptions = {},
): LintDiagnostic[] {
  const parsedByJob = new Map<CronJobEntry, CronParseResult>();
  for (const job of jobs) {
    parsedByJob.set(job, parseCron(job.expression));
  }

  const context: LintContext = {
    jobs,
    parsedByJob,
    timeZone: options.timeZone,
    year: options.year ?? new Date().getUTCFullYear(),
  };

  const allRules = [...BUILTIN_RULES, ...(options.extraRules ?? [])];
  const ruleNameById = new Map<string, string>();
  for (const rule of allRules) {
    ruleNameById.set(rule.id.toUpperCase(), rule.name.toUpperCase());
  }

  const ignored = new Set((options.ignoreRules ?? []).map((r) => r.toUpperCase()));
  const activeRules = allRules.filter(
    (rule) => !ignored.has(rule.id.toUpperCase()) && !ignored.has(rule.name.toUpperCase()),
  );

  // Index inline per-job suppressions (`# cronvet-ignore ...`) by (file, line, expression)
  const inlineIgnoreByJob = new Map<string, Set<string>>();
  for (const job of jobs) {
    if (!job.ignoredRules || job.ignoredRules.length === 0) continue;
    const key = `${job.file}\0${job.line}\0${job.expression}`;
    let set = inlineIgnoreByJob.get(key);
    if (!set) {
      set = new Set<string>();
      inlineIgnoreByJob.set(key, set);
    }
    for (const token of job.ignoredRules) {
      set.add(token.toUpperCase());
    }
  }

  const diagnostics: LintDiagnostic[] = [];
  for (const rule of activeRules) {
    for (const d of rule.check(context)) {
      const key = `${d.file}\0${d.line}\0${d.expression}`;
      const suppressed = inlineIgnoreByJob.get(key);
      if (suppressed) {
        const idUpper = d.ruleId.toUpperCase();
        const nameUpper = ruleNameById.get(idUpper);
        if (
          suppressed.has('*') ||
          suppressed.has(idUpper) ||
          (nameUpper !== undefined && suppressed.has(nameUpper))
        ) {
          continue;
        }
      }
      diagnostics.push(d);
    }
  }

  // Deterministic ordering: file -> line -> ruleId
  return diagnostics.sort((a, b) => {
    const fileCmp = a.file.localeCompare(b.file);
    if (fileCmp !== 0) return fileCmp;
    if (a.line !== b.line) return a.line - b.line;
    return a.ruleId.localeCompare(b.ruleId);
  });
}
