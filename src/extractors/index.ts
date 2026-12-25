import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { CronJobEntry, Extractor } from '../types.js';
import { awsEventBridgeExtractor } from './aws-eventbridge.js';
import { cloudflareExtractor } from './cloudflare.js';
import { githubActionsExtractor } from './github-actions.js';
import { gitlabCiExtractor } from './gitlab-ci.js';
import { kubernetesExtractor } from './kubernetes.js';
import { renderExtractor } from './render.js';
import { vercelExtractor } from './vercel.js';

export { awsEventBridgeExtractor } from './aws-eventbridge.js';
export { cloudflareExtractor } from './cloudflare.js';
export { githubActionsExtractor } from './github-actions.js';
export { gitlabCiExtractor } from './gitlab-ci.js';
export { kubernetesExtractor } from './kubernetes.js';
export { renderExtractor } from './render.js';
export { vercelExtractor } from './vercel.js';

export const BUILTIN_EXTRACTORS: readonly Extractor[] = [
  githubActionsExtractor,
  vercelExtractor,
  cloudflareExtractor,
  kubernetesExtractor,
  gitlabCiExtractor,
  renderExtractor,
  awsEventBridgeExtractor,
];

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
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
      results.push(...extractor.extract(content, posixPath));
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
): ScanResult {
  const extractors = [...BUILTIN_EXTRACTORS, ...extraExtractors];
  const jobs: CronJobEntry[] = [];
  let filesScanned = 0;

  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = join(dir, entry.name);

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;

      const relPath = relative(rootDir, fullPath).replace(/\\/g, '/');
      const matching = extractors.filter((ext) => ext.matches(relPath));
      if (matching.length === 0) continue;

      filesScanned++;
      try {
        const stats = statSync(fullPath);
        // Guard against huge generated files (> 2 MB)
        if (stats.size > 2 * 1024 * 1024) continue;
        const content = readFileSync(fullPath, 'utf8');
        for (const ext of matching) {
          jobs.push(...ext.extract(content, relPath));
        }
      } catch {
        // Ignore unreadable files cleanly
      }
    }
  };

  walk(rootDir);
  return { filesScanned, jobs };
}
