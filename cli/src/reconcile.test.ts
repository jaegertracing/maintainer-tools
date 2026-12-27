import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_POLICY_AGES,
  planGivenLabels,
  reconcile as reconcilePullRequests,
  ruleSet,
} from '@jaegertracing/maintainer-tools-checks';
import type { PullRequest } from '@jaegertracing/maintainer-tools-checks';

import { renderReconcileHtml } from './render/reconcile-html.js';
import { renderReconcileJson, renderReconcileMarkdown } from './render/reconcile.js';
import type { ReconcileReportEntry } from './render/reconcile.js';

const TRIAGE_TESTDATA = fileURLToPath(new URL('../testdata/triage/', import.meta.url));
const SNAPSHOT = `${TRIAGE_TESTDATA}snapshot.json`;
const REPORT = fileURLToPath(new URL('../testdata/reconcile/report.json', import.meta.url));

function reconcile(...args: string[]): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(new URL('./index.ts', import.meta.url)),
      'reconcile',
      '--config',
      `${TRIAGE_TESTDATA}config.json`,
      '--snapshot',
      SNAPSHOT,
      '--output',
      '-',
      ...args,
    ],
    // A run from a snapshot must not look for a token.
    { encoding: 'utf8', env: { ...process.env, GH_TOKEN: '', GITHUB_TOKEN: '', PATH: '' } },
  );
}

// The snapshot is the one of the triage report. After an intended change of
// the rules or of the plan, regenerate the report:
//
//   pnpm exec tsx cli/src/index.ts reconcile --config cli/testdata/triage/config.json \
//     --snapshot cli/testdata/triage/snapshot.json --format json \
//     --output cli/testdata/reconcile/report.json
test('reconcile --snapshot writes the same JSON report for the same snapshot', () => {
  const run = reconcile('--format', 'json');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, readFileSync(REPORT, 'utf8'));
});

test('the HTML report links each changed pull request and shows its comment', () => {
  const run = reconcile();
  assert.equal(run.status, 0, run.stderr);
  const changed = (
    JSON.parse(readFileSync(REPORT, 'utf8')) as Array<{
      repo: string;
      number: number;
      changes: Array<{ kind: string }>;
    }>
  ).filter(({ changes }) => changes.length > 0);
  assert.ok(changed.length > 0);
  for (const { repo, number } of changed) {
    assert.ok(
      run.stdout.includes(`<a href="https://github.com/${repo}/pull/${number}">`),
      `${repo}#${number}`,
    );
  }
  assert.equal(run.stdout.split('<article').length - 1, changed.length);
  assert.ok(run.stdout.includes('Comment that would be posted, which notifies the author'));
  assert.ok(run.stdout.includes('this pull request needs attention.'));
});

test('the Markdown report lists the changes of each changed pull request', () => {
  const run = reconcile('--format', 'md');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^# Shadow run of the reconciler/);
  assert.match(run.stdout, /- Changes: add label `/);
});

test('reconcile --json-output writes the JSON report beside a report of another format', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'reconcile-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const jsonOutput = join(directory, 'kept', 'plan.json');

  const run = reconcile('--format', 'md', '--json-output', jsonOutput);

  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^# Shadow run of the reconciler/);
  assert.equal(readFileSync(jsonOutput, 'utf8'), readFileSync(REPORT, 'utf8'));
});

test('the JSON report says when a pull request was observed and with which ages', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'reconcile-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const config = JSON.parse(readFileSync(`${TRIAGE_TESTDATA}config.json`, 'utf8')) as object;
  const path = join(directory, 'config.json');
  writeFileSync(path, JSON.stringify({ ...config, ages: { idleCloseDays: 5 } }));

  const run = reconcile('--config', path, '--format', 'json');

  assert.equal(run.status, 0, run.stderr);
  const entries = JSON.parse(run.stdout) as ReconcileReportEntry[];
  const {
    baseFacts: _baseFacts,
    plan: _plan,
    changes: _changes,
    ...entry
  } = entries.find(({ number }) => number === 11)!;
  assert.deepEqual(entry, {
    repo: 'example/repo',
    number: 11,
    observedAt: '2026-06-01T12:00:00.000Z',
    updatedAt: '2026-05-22T10:00:00Z',
    headSha: 'a000011',
    ages: { idleNoticeDays: 14, idleCloseDays: 5 },
    labelsNow: [],
  });
});

test('the JSON report carries the base facts from which each plan was decided', () => {
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as {
    pullRequests: PullRequest[];
    now: string;
  };
  const reconciliations = reconcilePullRequests(
    { pullRequests: snapshot.pullRequests, quotaExemptLogins: new Set() },
    new Date(snapshot.now),
    DEFAULT_POLICY_AGES,
  );

  const entries = JSON.parse(
    renderReconcileJson(reconciliations, snapshot.now, DEFAULT_POLICY_AGES),
  ) as ReconcileReportEntry[];

  assert.deepEqual(
    entries.map(({ baseFacts }) => baseFacts),
    reconciliations.map(({ baseFacts }) => baseFacts),
  );
  // The plan of a report can be derived again from its base facts alone.
  for (const { number, labelsNow, baseFacts, plan } of entries) {
    assert.deepEqual(
      planGivenLabels(ruleSet, baseFacts, labelsNow, ({ name }) => baseFacts[name]!),
      { labels: plan.labels, hasComment: plan.comment !== null, shouldClose: plan.shouldClose },
      `#${number}`,
    );
  }
});

const OBSERVED_AT = '2026-06-30T12:00:00Z';
const reportsOfWriteRun: Array<[string, string]> = [
  ['Markdown', renderReconcileMarkdown([], OBSERVED_AT, true)],
  ['HTML', renderReconcileHtml([], OBSERVED_AT, true)],
];

for (const [format, report] of reportsOfWriteRun) {
  test(`the ${format} report of a write run does not say that nothing was changed`, () => {
    assert.ok(report.includes('Write run of the reconciler'));
    assert.ok(report.includes('The run makes these changes after it writes this report,'));
    assert.ok(!report.includes('Nothing was changed on GitHub'));
  });
}

test('the Markdown report shows the comment that a change posts', () => {
  const run = reconcile('--format', 'md');
  assert.match(run.stdout, /Comment that would be posted:\n\n> <!-- jaeger-pr-lifecycle -->/);
});

const reportPathsThatAreRefused: [name: string, args: string[], error: RegExp][] = [
  [
    'the report over the snapshot',
    ['--output', SNAPSHOT],
    /The snapshot and the report cannot be the same file/,
  ],
  [
    'the second JSON report over the snapshot',
    ['--json-output', SNAPSHOT],
    /The snapshot and the report cannot be the same file/,
  ],
  [
    'both reports to one file',
    ['--output', 'reconcile.md', '--json-output', './reconcile.md'],
    /--output and --json-output cannot be the same file/,
  ],
  [
    'the second JSON report to stdout',
    ['--json-output', '-'],
    /--json-output takes the path of a file/,
  ],
];

for (const [name, args, error] of reportPathsThatAreRefused) {
  test(`reconcile refuses to write ${name}`, () => {
    const snapshotBefore = readFileSync(SNAPSHOT, 'utf8');
    const run = reconcile(...args);
    assert.equal(run.status, 1);
    assert.match(run.stderr, error);
    assert.equal(readFileSync(SNAPSHOT, 'utf8'), snapshotBefore);
  });
}

test('reconcile refuses a snapshot that was gathered without the quota', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'reconcile-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as {
    mergedCounts?: unknown;
  };
  delete snapshot.mergedCounts;
  const path = join(directory, 'snapshot.json');
  writeFileSync(path, JSON.stringify(snapshot));

  const run = reconcile('--snapshot', path);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /was gathered with --no-quota/);
});

test('reconcile accepts a snapshot with no merged count for ysh-bot', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'reconcile-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as {
    pullRequests: { number: number; author: { login: string } }[];
  };
  const first = snapshot.pullRequests[0]!;
  snapshot.pullRequests.push(
    { ...first, number: 990001, author: { ...first.author, login: 'ysh-bot' } },
    { ...first, number: 990002, author: { ...first.author, login: 'ysh-bot' } },
  );
  const path = join(directory, 'snapshot.json');
  writeFileSync(path, JSON.stringify(snapshot));

  const run = reconcile('--snapshot', path);
  assert.equal(run.status, 0, run.stderr);
});

test('reconcile refuses a snapshot that does not hold every open pull request', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'reconcile-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as object;
  const path = join(directory, 'snapshot.json');
  writeFileSync(path, JSON.stringify({ ...snapshot, isPartial: true }));

  const run = reconcile('--snapshot', path);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /was gathered with --pr or --limit/);
});

test('reconcile --repo reports one repository of a snapshot of several', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'reconcile-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const config = JSON.parse(readFileSync(`${TRIAGE_TESTDATA}config.json`, 'utf8')) as {
    repos: string[];
  };
  const path = join(directory, 'config.json');
  writeFileSync(path, JSON.stringify({ ...config, repos: [...config.repos, 'example/other'] }));

  const run = reconcile('--config', path, '--repo', 'example/other', '--format', 'json');
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), []);
});

test('reconcile refuses to write the changes of a saved snapshot', () => {
  const run = reconcile('--write');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--snapshot excludes --write/);
});

function reconcileInWriteModeAs(viewerLogin: string): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      fileURLToPath(new URL('../testdata/reconcile/github-as-viewer.mjs', import.meta.url)),
      fileURLToPath(new URL('./index.ts', import.meta.url)),
      'reconcile',
      '--config',
      `${TRIAGE_TESTDATA}config.json`,
      '--no-cache',
      '--output',
      '-',
      '--write',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, GH_TOKEN: 'token-of-the-test', VIEWER_LOGIN: viewerLogin },
    },
  );
}

test('reconcile --write refuses a token that is not of a workflow', () => {
  const run = reconcileInWriteModeAs('some-maintainer');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--write needs the token of a GitHub Actions workflow/);
  assert.doesNotMatch(run.stderr, /scanning/);
});

test('reconcile --write gathers with the token of a workflow', () => {
  const run = reconcileInWriteModeAs('github-actions[bot]');
  assert.match(run.stderr, /scanning/);
  assert.doesNotMatch(run.stderr, /--write needs the token/);
});

function reconcileWithPermissionLookupStatus(status: number): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      fileURLToPath(
        new URL('../testdata/scan/github-with-one-open-pull-request.mjs', import.meta.url),
      ),
      fileURLToPath(new URL('./index.ts', import.meta.url)),
      'reconcile',
      '--config',
      `${TRIAGE_TESTDATA}config.json`,
      '--no-cache',
      '--format',
      'json',
      '--output',
      '-',
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        GH_TOKEN: 'token-of-the-test',
        PERMISSION_LOOKUP_STATUS: String(status),
        LISTED_PULL_REQUEST: JSON.stringify({
          number: 1,
          updatedAt: '2026-05-31T10:00:00Z',
          headSha: 'a000001',
          headRollup: 'SUCCESS',
        }),
      },
    },
  );
}

test('reconcile derives a plan when GitHub answers the permission lookups', () => {
  const run = reconcileWithPermissionLookupStatus(200);

  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stderr,
    /collaborators: 1 login\(s\) in example\/repo, 1 looked up, 0 from the cache/,
  );
  assert.equal((JSON.parse(run.stdout) as object[]).length, 1);
});

test('reconcile ends the run when a permission lookup fails, and the log names the login', () => {
  const run = reconcileWithPermissionLookupStatus(403);

  assert.equal(run.status, 1);
  assert.match(run.stderr, /permission of leo in example\/repo/);
  assert.match(run.stderr, /The collaborators of example\/repo were not gathered/);
  assert.equal(run.stdout, '');
});

test('reconcile refuses a format that it does not write', () => {
  const run = reconcile('--format', 'xlsx');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--format must be/);
});
