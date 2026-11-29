import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import type {
  GraphqlClient,
  LinkedIssue,
  PullRequest,
} from '@jaegertracing/maintainer-tools-checks';
import { openCache } from '@jaegertracing/maintainer-tools-checks/cache';

import { scanRepos } from './scan.js';

test('a cached pull request is fetched again when a linked issue changes', async () => {
  let linkedIssue: LinkedIssue = {
    owner: 'example',
    repo: 'repo',
    number: 10,
    state: 'OPEN',
    labels: ['help wanted'],
  };
  // GitHub does not advance `updatedAt` of a pull request when a linked
  // issue changes, so the stub keeps every other field of the summary.
  const github = {
    listOpenPRs: async () => [
      {
        number: 1,
        updatedAt: '2026-05-01T00:00:00Z',
        headSha: 'abc',
        headRollup: 'SUCCESS',
        linkedIssues: [linkedIssue],
      },
    ],
    fetchPullRequest: async () =>
      ({
        repo: { owner: 'example', name: 'repo' },
        number: 1,
        updatedAt: '2026-05-01T00:00:00Z',
        commits: [{ sha: 'abc' }],
        statusCheckRollup: 'SUCCESS',
        linkedIssues: [linkedIssue],
      }) as PullRequest,
  } as unknown as GraphqlClient;
  const cache = openCache(':memory:');
  const scan = async () => {
    const { prs, cacheHits } = await scanRepos(['example/repo'], github, cache, {
      needsCurrentChecks: true,
    });
    return { cacheHits, linkedIssues: prs[0]!.linkedIssues };
  };

  await scan();
  assert.deepEqual(await scan(), { cacheHits: 1, linkedIssues: [linkedIssue] });

  // The second change keeps the state of the first, so that only the labels
  // differ from what the cache holds.
  const closedIssue = { ...linkedIssue, state: 'CLOSED' as const };
  for (const changedIssue of [closedIssue, { ...closedIssue, labels: [] }]) {
    linkedIssue = changedIssue;
    assert.deepEqual(await scan(), { cacheHits: 0, linkedIssues: [changedIssue] });
  }
});

const MILLISECONDS_PER_MINUTE = 60 * 1000;

// Each step is one scan over the cache that the steps before it left.
// `listedMergeable` is the mergeable state of the list query and
// `fetchedMergeable` the one of the full query. `fetchedHeadSha` is set
// when a push lands between the two queries.
const MERGEABLE_STEPS: readonly {
  name: string;
  updatedAt: string;
  headSha: string;
  fetchedHeadSha?: string;
  listedMergeable: PullRequest['mergeable'];
  fetchedMergeable: PullRequest['mergeable'];
  expected: { cacheHits: number; mergeable: PullRequest['mergeable'] };
}[] = [
  {
    name: 'the first fetch has no earlier state to keep',
    updatedAt: '2026-05-01T00:00:00Z',
    headSha: 'abc',
    listedMergeable: 'UNKNOWN',
    fetchedMergeable: 'UNKNOWN',
    expected: { cacheHits: 0, mergeable: 'UNKNOWN' },
  },
  {
    name: 'a state of the list query replaces the cached one',
    updatedAt: '2026-05-01T00:00:00Z',
    headSha: 'abc',
    listedMergeable: 'CONFLICTING',
    fetchedMergeable: 'UNKNOWN',
    expected: { cacheHits: 1, mergeable: 'CONFLICTING' },
  },
  {
    name: 'UNKNOWN in the list query keeps the state of the scan before',
    updatedAt: '2026-05-01T00:00:00Z',
    headSha: 'abc',
    listedMergeable: 'UNKNOWN',
    fetchedMergeable: 'UNKNOWN',
    expected: { cacheHits: 1, mergeable: 'CONFLICTING' },
  },
  {
    name: 'UNKNOWN in a fetch of the same head commit keeps the cached state',
    updatedAt: '2026-05-02T00:00:00Z',
    headSha: 'abc',
    listedMergeable: 'UNKNOWN',
    fetchedMergeable: 'UNKNOWN',
    expected: { cacheHits: 0, mergeable: 'CONFLICTING' },
  },
  {
    name: 'UNKNOWN in a fetch of a new head commit stays UNKNOWN',
    updatedAt: '2026-05-03T00:00:00Z',
    headSha: 'def',
    listedMergeable: 'UNKNOWN',
    fetchedMergeable: 'UNKNOWN',
    expected: { cacheHits: 0, mergeable: 'UNKNOWN' },
  },
  {
    name: 'a state of the full query replaces the cached one',
    updatedAt: '2026-05-04T00:00:00Z',
    headSha: 'def',
    listedMergeable: 'UNKNOWN',
    fetchedMergeable: 'MERGEABLE',
    expected: { cacheHits: 0, mergeable: 'MERGEABLE' },
  },
  {
    name: 'the scan takes the state of the list query before the cached one when the full query reports UNKNOWN',
    updatedAt: '2026-05-05T00:00:00Z',
    headSha: 'def',
    listedMergeable: 'CONFLICTING',
    fetchedMergeable: 'UNKNOWN',
    expected: { cacheHits: 0, mergeable: 'CONFLICTING' },
  },
  {
    name: 'the scan takes the state of the list query for a new head commit when the full query reports UNKNOWN',
    updatedAt: '2026-05-06T00:00:00Z',
    headSha: 'ghi',
    listedMergeable: 'MERGEABLE',
    fetchedMergeable: 'UNKNOWN',
    expected: { cacheHits: 0, mergeable: 'MERGEABLE' },
  },
  {
    name: 'a state of the full query replaces the one of the list query',
    updatedAt: '2026-05-07T00:00:00Z',
    headSha: 'ghi',
    listedMergeable: 'MERGEABLE',
    fetchedMergeable: 'CONFLICTING',
    expected: { cacheHits: 0, mergeable: 'CONFLICTING' },
  },
  {
    name: 'the scan takes no state of the list query for a head commit that the full query does not report',
    updatedAt: '2026-05-08T00:00:00Z',
    headSha: 'ghi',
    fetchedHeadSha: 'jkl',
    listedMergeable: 'MERGEABLE',
    fetchedMergeable: 'UNKNOWN',
    expected: { cacheHits: 0, mergeable: 'UNKNOWN' },
  },
];

test('the scan keeps the last mergeable state that GitHub reported for the head commit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const cache = openCache(':memory:');
  for (const {
    name,
    updatedAt,
    headSha,
    fetchedHeadSha = headSha,
    listedMergeable,
    fetchedMergeable,
    expected,
  } of MERGEABLE_STEPS) {
    const github = {
      listOpenPRs: async () => [
        {
          number: 1,
          updatedAt,
          mergeable: listedMergeable,
          headSha,
          headRollup: 'SUCCESS',
          linkedIssues: [],
        },
      ],
      fetchPullRequest: async () =>
        ({
          repo: { owner: 'example', name: 'repo' },
          number: 1,
          updatedAt,
          commits: [{ sha: fetchedHeadSha }],
          statusCheckRollup: 'SUCCESS',
          linkedIssues: [],
          mergeable: fetchedMergeable,
        }) as unknown as PullRequest,
    } as unknown as GraphqlClient;
    const fetchedAtBefore = cache.get('example', 'repo', 1)?.fetchedAt;
    t.mock.timers.tick(MILLISECONDS_PER_MINUTE);

    const { prs, cacheHits } = await scanRepos(['example/repo'], github, cache, {
      needsCurrentChecks: false,
    });

    assert.deepEqual({ cacheHits, mergeable: prs[0]!.mergeable }, expected, name);
    // A scan that serves the cached pull request keeps the time of its
    // fetch, whether or not it changes the mergeable state of the entry.
    if (expected.cacheHits === 1) {
      assert.deepEqual(cache.get('example', 'repo', 1)!.fetchedAt, fetchedAtBefore, name);
    }
  }
});

// Each step is one scan, and each fetches the pull request again, because
// its rollup or its head commit differs from the cached one. `rollup` is
// the rollup of the full query. `listedRollup` and `fetchedHeadSha` are set
// when checks start or a push lands between the list query and the full
// query.
const ROLLUP_STEPS: readonly {
  name: string;
  headSha: string;
  fetchedHeadSha?: string;
  listedRollup?: PullRequest['statusCheckRollup'];
  rollup: PullRequest['statusCheckRollup'];
  expectedLastSettledRollup: PullRequest['lastSettledRollup'];
}[] = [
  {
    name: 'a rollup that has finished',
    headSha: 'abc',
    rollup: 'FAILURE',
    expectedLastSettledRollup: undefined,
  },
  {
    name: 'the checks run again',
    headSha: 'abc',
    rollup: 'PENDING',
    expectedLastSettledRollup: 'FAILURE',
  },
  {
    name: 'a required check has not reported',
    headSha: 'abc',
    rollup: 'EXPECTED',
    expectedLastSettledRollup: 'FAILURE',
  },
  {
    name: 'the checks finish',
    headSha: 'abc',
    rollup: 'SUCCESS',
    expectedLastSettledRollup: undefined,
  },
  {
    name: 'the checks run again after a success',
    headSha: 'abc',
    rollup: 'PENDING',
    expectedLastSettledRollup: 'SUCCESS',
  },
  {
    name: 'the rollup of the list query is newer than the cached one',
    headSha: 'abc',
    listedRollup: 'FAILURE',
    rollup: 'PENDING',
    expectedLastSettledRollup: 'FAILURE',
  },
  {
    name: 'the rollup of the list query is of a head commit that the full query does not report',
    headSha: 'abc',
    fetchedHeadSha: 'def',
    listedRollup: 'SUCCESS',
    rollup: 'PENDING',
    expectedLastSettledRollup: undefined,
  },
];

test('the scan keeps the last rollup of the head commit while its checks have not finished', async () => {
  const cache = openCache(':memory:');
  for (const {
    name,
    headSha,
    fetchedHeadSha = headSha,
    rollup,
    listedRollup = rollup,
    expectedLastSettledRollup,
  } of ROLLUP_STEPS) {
    const github = {
      listOpenPRs: async () => [
        {
          number: 1,
          updatedAt: '2026-05-01T00:00:00Z',
          headSha,
          headRollup: listedRollup,
          linkedIssues: [],
        },
      ],
      fetchPullRequest: async () =>
        ({
          repo: { owner: 'example', name: 'repo' },
          number: 1,
          updatedAt: '2026-05-01T00:00:00Z',
          commits: [{ sha: fetchedHeadSha }],
          statusCheckRollup: rollup,
          linkedIssues: [],
          mergeable: 'MERGEABLE',
        }) as unknown as PullRequest,
    } as unknown as GraphqlClient;

    const { prs, cacheHits } = await scanRepos(['example/repo'], github, cache, {
      needsCurrentChecks: false,
    });

    assert.deepEqual(
      {
        cacheHits,
        statusCheckRollup: prs[0]!.statusCheckRollup,
        lastSettledRollup: prs[0]!.lastSettledRollup,
      },
      { cacheHits: 0, statusCheckRollup: rollup, lastSettledRollup: expectedLastSettledRollup },
      name,
    );
  }
});

// Each case caches one pull request and scans again after the given time.
// GitHub reports the same summary both times, as it does when a check
// concludes under an unchanged rollup state.
const ROLLUP_CASES: readonly {
  needsCurrentChecks: boolean;
  statusCheckRollup: PullRequest['statusCheckRollup'];
  minutesAfterFetch: number;
  expectedCacheHits: number;
}[] = [
  {
    needsCurrentChecks: true,
    statusCheckRollup: 'SUCCESS',
    minutesAfterFetch: 31,
    expectedCacheHits: 1,
  },
  {
    needsCurrentChecks: true,
    statusCheckRollup: null,
    minutesAfterFetch: 31,
    expectedCacheHits: 1,
  },
  {
    needsCurrentChecks: true,
    statusCheckRollup: 'FAILURE',
    minutesAfterFetch: 30,
    expectedCacheHits: 1,
  },
  {
    needsCurrentChecks: true,
    statusCheckRollup: 'FAILURE',
    minutesAfterFetch: 31,
    expectedCacheHits: 0,
  },
  {
    needsCurrentChecks: true,
    statusCheckRollup: 'PENDING',
    minutesAfterFetch: 30,
    expectedCacheHits: 1,
  },
  {
    needsCurrentChecks: true,
    statusCheckRollup: 'PENDING',
    minutesAfterFetch: 31,
    expectedCacheHits: 0,
  },
  {
    needsCurrentChecks: false,
    statusCheckRollup: 'FAILURE',
    minutesAfterFetch: 31,
    expectedCacheHits: 1,
  },
  {
    needsCurrentChecks: false,
    statusCheckRollup: 'PENDING',
    minutesAfterFetch: 31,
    expectedCacheHits: 1,
  },
];

for (const {
  needsCurrentChecks,
  statusCheckRollup,
  minutesAfterFetch,
  expectedCacheHits,
} of ROLLUP_CASES) {
  const pr = { statusCheckRollup };
  test(`a scan with needsCurrentChecks ${needsCurrentChecks} has ${expectedCacheHits} cache hit(s) for a pull request with the rollup ${statusCheckRollup} that was cached ${minutesAfterFetch} minutes ago`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-05-01T00:00:00Z') });
    const github = {
      listOpenPRs: async () => [
        {
          number: 1,
          updatedAt: '2026-04-30T00:00:00Z',
          headSha: 'abc',
          headRollup: pr.statusCheckRollup,
          linkedIssues: [],
        },
      ],
      fetchPullRequest: async () =>
        ({
          repo: { owner: 'example', name: 'repo' },
          number: 1,
          updatedAt: '2026-04-30T00:00:00Z',
          commits: [{ sha: 'abc' }],
          linkedIssues: [],
          ...pr,
        }) as unknown as PullRequest,
    } as unknown as GraphqlClient;
    const cache = openCache(':memory:');

    const options = { needsCurrentChecks };

    await scanRepos(['example/repo'], github, cache, options);
    t.mock.timers.tick(minutesAfterFetch * MILLISECONDS_PER_MINUTE);
    const { cacheHits } = await scanRepos(['example/repo'], github, cache, options);

    assert.equal(cacheHits, expectedCacheHits);
  });
}

const COMMAND_CASES: readonly {
  command: 'reconcile' | 'triage';
  expectedScanLog: string;
}[] = [
  { command: 'reconcile', expectedScanLog: 'example/repo: 1 cached, 0 to fetch' },
  { command: 'triage', expectedScanLog: 'example/repo: 0 cached, 1 to fetch' },
];

for (const { command, expectedScanLog } of COMMAND_CASES) {
  test(`${command} scans a pull request that was cached 31 minutes ago with the rollup FAILURE as "${expectedScanLog}"`, (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'scan-'));
    t.after(() => rmSync(directory, { recursive: true }));
    const cachePath = join(directory, 'pr-cache.sqlite');
    const configPath = join(directory, 'config.json');
    writeFileSync(configPath, JSON.stringify({ repos: ['example/repo'], cachePath }));
    const { pullRequests } = JSON.parse(
      readFileSync(new URL('../testdata/triage/snapshot.json', import.meta.url), 'utf8'),
    ) as { pullRequests: PullRequest[] };
    const pr = {
      ...pullRequests.find(({ statusCheckRollup }) => statusCheckRollup === 'FAILURE')!,
      linkedIssues: [],
    };
    t.mock.timers.enable({
      apis: ['Date'],
      now: Date.now() - 31 * MILLISECONDS_PER_MINUTE,
    });
    const cache = openCache(cachePath);
    cache.put(pr);
    cache.close();
    t.mock.timers.reset();

    const run = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--import',
        fileURLToPath(
          new URL('../testdata/scan/github-with-one-open-pull-request.mjs', import.meta.url),
        ),
        fileURLToPath(new URL('./index.ts', import.meta.url)),
        command,
        '--config',
        configPath,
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
          LISTED_PULL_REQUEST: JSON.stringify({
            number: pr.number,
            updatedAt: pr.updatedAt,
            headSha: pr.commits.at(-1)!.sha,
            headRollup: pr.statusCheckRollup,
          }),
        },
      },
    );

    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stderr.includes(expectedScanLog), run.stderr);
  });
}
