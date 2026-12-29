import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { matchesExcludePattern } from '../config.js';
import { applyInlineSuppressions } from '../suppression.js';
import type { CronJobEntry, Extractor } from '../types.js';
import { awsEventBridgeExtractor } from './aws-eventbridge.js';
import { celeryBeatExtractor } from './celery-beat.js';
import { cloudflareExtractor } from './cloudflare.js';
import { crontabExtractor } from './crontab.js';
import { goCronExtractor } from './go-cron.js';
import { githubActionsExtractor } from './github-actions.js';
import { gitlabCiExtractor } from './gitlab-ci.js';
import { kubernetesExtractor } from './kubernetes.js';
import { netlifyExtractor } from './netlify.js';
import { nodeCronExtractor } from './node-cron.js';
import { nomadExtractor } from './nomad.js';
import { pgCronExtractor } from './pg-cron.js';
import { renderExtractor } from './render.js';
import { springScheduledExtractor } from './spring-scheduled.js';
import { serverlessExtractor } from './serverless.js';
import { systemdTimerExtractor } from './systemd.js';
import { terraformExtractor } from './terraform.js';
import { vercelExtractor } from './vercel.js';

export { awsEventBridgeExtractor } from './aws-eventbridge.js';
export { celeryBeatExtractor } from './celery-beat.js';
export { cloudflareExtractor } from './cloudflare.js';
export { crontabExtractor } from './crontab.js';
export { goCronExtractor } from './go-cron.js';
export { githubActionsExtractor } from './github-actions.js';
export { gitlabCiExtractor } from './gitlab-ci.js';
export { kubernetesExtractor } from './kubernetes.js';
export { netlifyExtractor } from './netlify.js';
export { nodeCronExtractor } from './node-cron.js';
export { nomadExtractor } from './nomad.js';
export { pgCronExtractor } from './pg-cron.js';
export { renderExtractor } from './render.js';
export { springScheduledExtractor } from './spring-scheduled.js';
export { serverlessExtractor } from './serverless.js';
export { systemdTimerExtractor } from './systemd.js';
export { terraformExtractor } from './terraform.js';
export { vercelExtractor } from './vercel.js';

export const BUILTIN_EXTRACTORS: readonly Extractor[] = [
  githubActionsExtractor,
  vercelExtractor,
  cloudflareExtractor,
  crontabExtractor,
  kubernetesExtractor,
  gitlabCiExtractor,
  renderExtractor,
  pgCronExtractor,
  netlifyExtractor,
  awsEventBridgeExtractor,
  nomadExtractor,
  celeryBeatExtractor,
  serverlessExtractor,
  terraformExtractor,
  nodeCronExtractor,
  goCronExtractor,
  springScheduledExtractor,
  systemdTimerExtractor,
];

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.terraform',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.venv',
  'venv',
  '__pycache__',
  'target',
]);

export interface ScanResult {
  filesScanned: number;
  jobs: CronJobEntry[];
}

/**
 * Extract all cron entries from a single file's content using the matching extractor(s).
 */
export function extractFromContent(
  content: string,
  relativePath: string,
  extractors: readonly Extractor[] = BUILTIN_EXTRACTORS,
): CronJobEntry[] {
  const posixPath = relativePath.replace(/\\/g, '/');
  const results: CronJobEntry[] = [];
  for (const extractor of extractors) {
    if (extractor.matches(posixPath)) {
      results.push(
        ...applyInlineSuppressions(content, extractor.extract(content, posixPath)),
      );
    }
  }
  return results;
}

/**
 * Recursively scan `rootDir` and extract cron schedules from all recognized platform configs.
 */
export function scanDirectory(
  rootDir: string,
  extraExtractors: readonly Extractor[] = [],
  excludePatterns: readonly string[] = [],
): ScanResult {
  const extractors = [...BUILTIN_EXTRACTORS, ...extraExtractors];
  const jobs: CronJobEntry[] = [];
  let filesScanned = 0;

  const isExcluded = (relPath: string): boolean =>
    excludePatterns.some((pattern) => matchesExcludePattern(relPath, pattern));

  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      const relPath = relative(rootDir, fullPath).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || isExcluded(relPath)) continue;
        walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;
      if (isExcluded(relPath)) continue;

      const matching = extractors.filter((ext) => ext.matches(relPath));
      if (matching.length === 0) continue;

      filesScanned++;
      try {
        const stats = statSync(fullPath);
        // Guard against huge generated files (> 2 MB)
        if (stats.size > 2 * 1024 * 1024) continue;
        const content = readFileSync(fullPath, 'utf8');
        for (const ext of matching) {
          jobs.push(
            ...applyInlineSuppressions(content, ext.extract(content, relPath)),
          );
        }
      } catch {
        // Ignore unreadable files cleanly
      }
    }
  };

  walk(rootDir);
  return { filesScanned, jobs };
}
