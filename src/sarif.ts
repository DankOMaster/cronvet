import { BUILTIN_RULES } from './rules/index.js';
import type { CheckResult, LintRule, Severity } from './types.js';

export interface FormatSarifOptions {
  version?: string;
  rules?: readonly LintRule[];
}

function toSarifLevel(severity: Severity): 'error' | 'warning' | 'note' {
  if (severity === 'error') return 'error';
  if (severity === 'warning') return 'warning';
  return 'note';
}

/**
 * Format a `CheckResult` as SARIF 2.1.0 JSON for GitHub Code Scanning,
 * GitLab SAST, and IDE SARIF viewers.
 */
export function formatSarif(
  result: CheckResult,
  options: FormatSarifOptions = {},
): string {
  const version = options.version ?? '0.4.0';
  const rules = options.rules ?? BUILTIN_RULES;

  const ruleDescriptors = rules.map((rule) => ({
    id: rule.id,
    name: rule.name,
    shortDescription: { text: rule.description },
    defaultConfiguration: {
      level: toSarifLevel(rule.defaultSeverity),
    },
    helpUri: `https://github.com/DankOMaster/cronvet#built-in-lint-rules`,
  }));

  const sarifResults = result.diagnostics.map((d) => ({
    ruleId: d.ruleId,
    level: toSarifLevel(d.severity),
    message: {
      text: d.hint ? `${d.message} Hint: ${d.hint}` : d.message,
    },
    locations: [
      {
        physicalLocation: {
          artifactLocation: {
            uri: d.file.replace(/\\/g, '/'),
          },
          region: {
            startLine: Math.max(1, d.line),
          },
        },
      },
    ],
    properties: {
      platform: d.platform,
      expression: d.expression,
      ...(d.jobName ? { jobName: d.jobName } : {}),
    },
  }));

  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'cronvet',
            version,
            informationUri: 'https://github.com/DankOMaster/cronvet',
            rules: ruleDescriptors,
          },
        },
        results: sarifResults,
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}
