import type { CronJobEntry, Extractor } from '../types.js';

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end !== -1 ? trimmed.slice(1, end).trim() : trimmed.slice(1).trim();
  }
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end !== -1 ? trimmed.slice(1, end).trim() : trimmed.slice(1).trim();
  }
  const hashIdx = trimmed.indexOf('#');
  return (hashIdx !== -1 ? trimmed.slice(0, hashIdx) : trimmed).trim();
}

interface DocBuffer {
  startLine: number; // 1-indexed
  lines: string[];
}

function splitYamlDocuments(content: string): DocBuffer[] {
  const allLines = content.split(/\r?\n/);
  const docs: DocBuffer[] = [];
  let current: DocBuffer = { startLine: 1, lines: [] };

  for (let i = 0; i < allLines.length; i++) {
    const line = allLines[i]!;
    if (/^---\s*(#.*)?$/.test(line.trim())) {
      if (current.lines.length > 0) {
        docs.push(current);
      }
      current = { startLine: i + 2, lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  if (current.lines.length > 0) {
    docs.push(current);
  }
  return docs;
}

/**
 * Extracts schedules and optional `spec.timeZone` from Kubernetes `kind: CronJob` YAML manifests.
 * Supports multi-document (`---`) YAML files cleanly with zero external dependencies.
 */
export const kubernetesExtractor: Extractor = {
  id: 'kubernetes',
  name: 'Kubernetes CronJob',

  matches(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!/\.ya?ml$/i.test(normalized)) return false;
    // Let dedicated extractors handle GitHub Actions, GitLab CI, and Render manifests.
    if (/^\.github\/workflows\//i.test(normalized)) return false;
    if (/(^|\/)\.gitlab-ci\.ya?ml$/i.test(normalized)) return false;
    if (/(^|\/)render\.ya?ml$/i.test(normalized)) return false;
    return true;
  },

  extract(content: string, relativePath: string): CronJobEntry[] {
    // Fast pre-check so non-CronJob YAML files return immediately
    if (!/\bkind\s*:\s*["']?CronJob["']?/i.test(content)) {
      return [];
    }

    const docs = splitYamlDocuments(content);
    const entries: CronJobEntry[] = [];

    for (const doc of docs) {
      let isCronJob = false;
      let inMetadata = false;
      let metadataIndent = -1;
      let inSpec = false;
      let specIndent = -1;

      let jobName: string | undefined;
      let scheduleExpr: string | undefined;
      let scheduleLine = doc.startLine;
      let timeZone: string | undefined;

      for (let idx = 0; idx < doc.lines.length; idx++) {
        const line = doc.lines[idx]!;
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const indent = line.length - line.trimStart().length;

        if (indent === 0 && /^kind\s*:\s*["']?CronJob["']?(\s*#.*)?$/i.test(trimmed)) {
          isCronJob = true;
          continue;
        }

        if (indent === 0 && /^metadata\s*:\s*(#.*)?$/i.test(trimmed)) {
          inMetadata = true;
          metadataIndent = indent;
          inSpec = false;
          continue;
        }

        if (indent === 0 && /^spec\s*:\s*(#.*)?$/i.test(trimmed)) {
          inSpec = true;
          specIndent = indent;
          inMetadata = false;
          continue;
        }

        if (inMetadata && indent <= metadataIndent) {
          inMetadata = false;
        }
        if (inSpec && indent <= specIndent) {
          inSpec = false;
        }

        if (inMetadata && indent === 2) {
          const nameMatch = trimmed.match(/^name\s*:\s*(.+)$/);
          if (nameMatch && nameMatch[1]) {
            jobName = unquoteYaml(nameMatch[1]);
          }
        }

        // Top-level fields under `spec:` (typically indent 2)
        if (inSpec && indent > specIndent && indent <= specIndent + 4) {
          const schedMatch = trimmed.match(/^schedule\s*:\s*(.+)$/);
          if (schedMatch && schedMatch[1] && scheduleExpr === undefined) {
            scheduleExpr = unquoteYaml(schedMatch[1]);
            scheduleLine = doc.startLine + idx;
            continue;
          }

          const tzMatch = trimmed.match(/^timeZone\s*:\s*(.+)$/);
          if (tzMatch && tzMatch[1] && timeZone === undefined) {
            const parsedTz = unquoteYaml(tzMatch[1]);
            if (parsedTz) timeZone = parsedTz;
          }
        }
      }

      if (isCronJob && scheduleExpr !== undefined) {
        entries.push({
          expression: scheduleExpr,
          platform: 'kubernetes',
          file: relativePath,
          line: scheduleLine,
          jobName,
          timeZone,
          timeZoneSource: timeZone ? 'explicit' : 'inferred',
        });
      }
    }

    return entries;
  },
};
