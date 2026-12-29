import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { applyStaggerPlan, checkProject, suggestStaggeredSchedules } from '../src/index.js';
import type { CronJobEntry } from '../src/types.js';

describe('stagger collision solver', () => {
  it('proposes non-colliding minute offsets for midnight thundering herds', () => {
    const jobs: CronJobEntry[] = [
      { expression: '0 0 * * *', platform: 'github-actions', file: '.github/workflows/a.yml', line: 4, timeZone: 'UTC', timeZoneSource: 'platform-default' },
      { expression: '0 0 * * *', platform: 'github-actions', file: '.github/workflows/b.yml', line: 4, timeZone: 'UTC', timeZoneSource: 'platform-default' },
      { expression: '0 0 * * *', platform: 'vercel', file: 'vercel.json', line: 3, timeZone: 'UTC', timeZoneSource: 'platform-default' },
    ];

    const plan = suggestStaggeredSchedules(jobs, { year: 2026 });
    expect(plan.collisionGroupCount).toBe(1);
    expect(plan.suggestions).toHaveLength(2);
    expect(plan.suggestions[0]!.suggestedExpression).toBe('7 0 * * *');
    expect(plan.suggestions[1]!.suggestedExpression).toBe('14 0 * * *');
  });

  it('keeps systemd calendar syntax out of literal cron stagger edits', () => {
    const jobs: CronJobEntry[] = [
      { expression: '0 0 * * *', platform: 'systemd', file: 'one.timer', line: 2, timeZoneSource: 'inferred' },
      { expression: '0 0 * * 1', platform: 'systemd', file: 'one.timer', line: 3, timeZoneSource: 'inferred' },
      { expression: '0 0 * * *', platform: 'systemd', file: 'two.timer', line: 2, timeZoneSource: 'inferred' },
    ];
    expect(suggestStaggeredSchedules(jobs.slice(0, 2), { timeZone: 'Europe/Berlin' }).collisionGroupCount).toBe(0);
    const plan = suggestStaggeredSchedules(jobs, { timeZone: 'Europe/Berlin' });
    expect(plan.collisionGroupCount).toBe(1);
    expect(plan.suggestions).toEqual([]);
    expect(plan.skipped).toMatchObject([{file: 'two.timer', reason: expect.stringContaining('manual minute update')}]);
  });

  it('applies stagger edits safely in-place and eliminates CV006 diagnostics', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-stagger-'));
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(dir, '.github', 'workflows', 'one.yml'),
        'name: One\non:\n  schedule:\n    - cron: "0 0 * * *"\n',
        'utf8',
      );
      writeFileSync(
        join(dir, '.github', 'workflows', 'two.yml'),
        'name: Two\non:\n  schedule:\n    - cron: "0 0 * * *"\n',
        'utf8',
      );

      // Before staggering: CV006 fires
      const before = checkProject(dir);
      expect(before.diagnostics.some((d) => d.ruleId === 'CV006')).toBe(true);

      // Run CLI stagger --apply
      const stdout: string[] = [];
      const code = runCli(['stagger', dir, '--apply'], {
        stdout: (m) => stdout.push(m),
        stderr: () => {},
      });
      expect(code).toBe(0);
      expect(stdout.join('\n')).toContain('Applied 1 edit(s)');

      // File one remains anchored; file two is staggered
      const oneContent = readFileSync(join(dir, '.github', 'workflows', 'one.yml'), 'utf8');
      const twoContent = readFileSync(join(dir, '.github', 'workflows', 'two.yml'), 'utf8');
      expect(oneContent).toContain('"0 0 * * *"');
      expect(twoContent).toContain('"7 0 * * *"');

      // After staggering: zero CV006 collisions!
      const after = checkProject(dir);
      expect(after.diagnostics.some((d) => d.ruleId === 'CV006')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to apply ambiguous multi-occurrence edits on the same line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cronvet-stagger-ambig-'));
    try {
      writeFileSync(join(dir, 'vercel.json'), '{"crons":[{"schedule":"0 0 * * *"},{"schedule":"0 0 * * *"}]}', 'utf8');
      const result = applyStaggerPlan(dir, {
        timeZone: 'UTC',
        year: 2026,
        collisionGroupCount: 1,
        suggestions: [
          {
            file: 'vercel.json',
            line: 1,
            platform: 'vercel',
            timeZone: 'UTC',
            currentExpression: '0 0 * * *',
            suggestedExpression: '7 0 * * *',
            suggestedMeaning: 'At 00:07',
            collidingSlot: '00:00 UTC',
            reason: 'test',
          },
        ],
        skipped: [],
      });
      expect(result.applied).toHaveLength(0);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0]!.reason).toContain('multiple times');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('requires manual edits for Spring cron annotations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cronvet-spring-stagger-'));
  try {
    const source = '@Scheduled(cron = "0 0 9 * * *")\n@Scheduled(cron = "0 0 9 * * *")\n';
    writeFileSync(join(dir, 'Jobs.java'), source, 'utf8');
    const before = checkProject(dir, {timeZone: 'Europe/Berlin', year: 2026});
    expect(before.diagnostics.filter(d => d.ruleId === 'CV006')).toHaveLength(1);
    const plan = suggestStaggeredSchedules(before.jobs, {timeZone: 'Europe/Berlin', year: 2026});
    expect(plan.collisionGroupCount).toBe(1);
    expect(plan.suggestions).toEqual([]);
    expect(plan.skipped).toEqual([expect.objectContaining({platform: 'spring-scheduled', reason: expect.stringContaining('manual')})]);
    expect(applyStaggerPlan(dir, plan).applied).toEqual([]);
    expect(readFileSync(join(dir, 'Jobs.java'), 'utf8')).toBe(source);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

it('does not automatically rewrite Go schedule literals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cronvet-go-stagger-'));
  try {
    const source = 'c.AddFunc("0 9 * * *", job1)\nc.AddJob("0 9 * * *", job2)\n';
    writeFileSync(join(dir, 'jobs.go'), source, 'utf8');
    const before = checkProject(dir, {timeZone: 'Europe/Berlin', year: 2026});
    expect(before.diagnostics.filter(d => d.ruleId === 'CV006')).toHaveLength(1);
    const plan = suggestStaggeredSchedules(before.jobs, {timeZone: 'Europe/Berlin', year: 2026});
    expect(plan.collisionGroupCount).toBe(1);
    expect(plan.suggestions).toEqual([]);
    expect(plan.skipped).toEqual([expect.objectContaining({platform: 'go-cron', reason: expect.stringContaining('manually')})]);
    expect(applyStaggerPlan(dir, plan).applied).toEqual([]);
    expect(readFileSync(join(dir, 'jobs.go'), 'utf8')).toBe(source);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
