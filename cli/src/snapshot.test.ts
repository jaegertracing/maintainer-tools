import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  DEFAULT_POLICY_AGES,
  type GraphqlClient,
  type PullRequest,
  reconcile,
  reconcileBeforeWrite,
  type RepositoryPermission,
} from '@jaegertracing/maintainer-tools-checks';
import { openCache } from '@jaegertracing/maintainer-tools-checks/cache';

import {
  carryingFor,
  daysAgo,
  NOW,
  pullRequest as lifecyclePullRequest,
  quietFor,
} from '../../packages/checks/src/reconciler/pull-request-fixture.js';
import {
  fetchPullRequestAndPermissionsAgain,
  type GatherOptions,
  gatherSnapshot,
  readSnapshot,
  type TriageSnapshot,
  writeSnapshot,
} from './snapshot.js';

function pullRequest(number: number, login: string, body: string): PullRequest {
  return {
    repo: { owner: 'example', name: 'repo' },
    number,
    author: { login, typename: 'User' },
    body,
    comments: [],
    reviews: [],
  } as unknown as PullRequest;
}

const pullRequests = [
  pullRequest(1, 'alice', 'Closes #10'),
  pullRequest(2, 'alice', 'Closes #11'),
  pullRequest(3, 'bob', ''),
  pullRequest(4, 'maintainer-b', ''),
  pullRequest(5, 'maintainer-b', ''),
];

const github: GraphqlClient = {
  usage: () => ({ requests: 0, pointsSpent: 0 }),
  fetchViewerLogin: async () => 'maintainer-a',
  listOpenPRs: async () =>
    pullRequests.map((pr) => ({
      number: pr.number,
      updatedAt: '2026-05-01T00:00:00Z',
      mergeable: 'MERGEABLE' as const,
      headSha: 'abc',
      headRollup: 'SUCCESS',
      linkedIssues: [],
    })),
  listOpenPRsByLabel: async () => [],
  fetchPullRequest: async (_owner, _repo, number) =>
    structuredClone(pullRequests.find((pr) => pr.number === number)!),
  countMergedPRs: async (_owner, _repo, author) => (author === 'alice' ? 2 : 99),
  fetchRepositoryPermission: async (_owner, _repo, login) =>
    login === 'maintainer-b' ? 'WRITE' : 'READ',
};

const options: GatherOptions = {
  repos: ['example/repo'],
  quotaExemptLogins: new Set(['maintainer-b']),
  skipQuota: false,
  needsCurrentChecks: false,
};

test('the snapshot holds everything that the run takes from GitHub', async () => {
  const startMs = Date.now();
  const snapshot = await gatherSnapshot(github, null, options);

  assert.equal(snapshot.viewer, 'maintainer-a');
  assert.deepEqual(snapshot.pullRequests, pullRequests);
  // Only alice can exceed a quota: bob has one open pull request, and
  // maintainer-b is exempt.
  assert.deepEqual(snapshot.mergedCounts, { 'example/repo|alice': 2 });
  assert.deepEqual(snapshot.collaborators, {
    'example/repo': { alice: 'READ', bob: 'READ', 'maintainer-b': 'WRITE' },
  });
  assert.ok(Date.parse(snapshot.now) >= startMs && Date.parse(snapshot.now) <= Date.now());
});

test('the snapshot has no collaborators of a repository when a permission lookup fails', async () => {
  const snapshot = await gatherSnapshot(
    {
      ...github,
      fetchPullRequest: async (owner, repo, number) => ({
        ...pullRequests.find((pr) => pr.number === number)!,
        repo: { owner, name: repo },
      }),
      fetchRepositoryPermission: async (_owner, repo, login) => {
        if (repo === 'refused' && login === 'bob') throw new Error('the rate limit is exceeded');
        return 'READ';
      },
    },
    null,
    { ...options, repos: ['example/first', 'example/refused', 'example/last'] },
  );

  const permissions = { alice: 'READ', bob: 'READ', 'maintainer-b': 'READ' };
  assert.deepEqual(snapshot.collaborators, {
    'example/first': permissions,
    'example/last': permissions,
  });
  assert.equal(snapshot.pullRequests.length, 3 * pullRequests.length);
});

const completePullRequest = (
  JSON.parse(
    readFileSync(new URL('../testdata/triage/snapshot.json', import.meta.url), 'utf8'),
  ) as TriageSnapshot
).pullRequests.find(({ comments, reviews }) => comments.length === 0 && reviews.length === 0)!;
const AFTER_LAST_COMMIT = '2026-06-01T10:00:00Z';
assert.ok(completePullRequest.commits.every((commit) => commit.committedDate < AFTER_LAST_COMMIT));

const pullRequestOfMaintainer: PullRequest = {
  ...completePullRequest,
  number: 21,
  author: { login: 'maintainer-a', typename: 'User' },
};
const pullRequestWithCommentOfMaintainer: PullRequest = {
  ...completePullRequest,
  number: 22,
  author: { login: 'contributor-b', typename: 'User' },
  comments: [
    {
      author: 'maintainer-c',
      createdAt: AFTER_LAST_COMMIT,
      id: 'IC_1',
      isMinimized: false,
      authorIsBot: false,
    },
  ],
};
const pullRequestWithReviewOfMaintainer: PullRequest = {
  ...completePullRequest,
  number: 23,
  author: { login: 'contributor-b', typename: 'User' },
  linkedIssues: [],
  reviews: [
    {
      author: 'maintainer-d',
      state: 'CHANGES_REQUESTED',
      submittedAt: AFTER_LAST_COMMIT,
      authorIsBot: false,
      url: 'https://github.com/example/repo/pull/23#pullrequestreview-1',
      body: '',
    },
  ],
  // No predicate asks who may write among the accounts of a review thread.
  reviewThreads: [
    {
      isResolved: true,
      resolvedBy: 'resolver-e',
      comments: [{ author: 'commenter-f', createdAt: AFTER_LAST_COMMIT }],
    },
  ],
};
const pullRequestsWithMaintainers = [
  pullRequestOfMaintainer,
  pullRequestWithCommentOfMaintainer,
  pullRequestWithReviewOfMaintainer,
];
const permissionsOfAccounts: Record<string, RepositoryPermission> = {
  'maintainer-a': 'ADMIN',
  'contributor-b': 'READ',
  'maintainer-c': 'MAINTAIN',
  'maintainer-d': 'WRITE',
};

function githubWithMaintainers(
  permissions: Record<string, RepositoryPermission> = permissionsOfAccounts,
): { github: GraphqlClient; lookedUpLogins: string[] } {
  const lookedUpLogins: string[] = [];
  return {
    lookedUpLogins,
    github: {
      ...github,
      listOpenPRs: async () =>
        pullRequestsWithMaintainers.map((pr) => ({
          number: pr.number,
          updatedAt: pr.updatedAt,
          mergeable: pr.mergeable,
          headSha: pr.commits.at(-1)!.sha,
          headRollup: pr.statusCheckRollup,
          linkedIssues: pr.linkedIssues ?? [],
        })),
      fetchPullRequest: async (_owner, _repo, number) =>
        structuredClone(pullRequestsWithMaintainers.find((pr) => pr.number === number)!),
      fetchRepositoryPermission: async (_owner, _repo, login) => {
        lookedUpLogins.push(login);
        return permissions[login]!;
      },
    },
  };
}

function reconciliationsOf(snapshot: TriageSnapshot): ReturnType<typeof reconcile> {
  return reconcile(
    {
      pullRequests: snapshot.pullRequests,
      mergedCounts: snapshot.mergedCounts,
      quotaExemptLogins: new Set(),
      collaborators: snapshot.collaborators,
    },
    new Date('2026-06-02T12:00:00Z'),
    DEFAULT_POLICY_AGES,
  );
}

test('the permission is looked up of every account that a predicate asks about: the author of a pull request, of a comment and of a review', async () => {
  const { github, lookedUpLogins } = githubWithMaintainers();

  const snapshot = await gatherSnapshot(github, null, options);

  assert.deepEqual(lookedUpLogins.sort(), [
    'contributor-b',
    'maintainer-a',
    'maintainer-c',
    'maintainer-d',
  ]);
  assert.deepEqual(snapshot.collaborators, { 'example/repo': permissionsOfAccounts });
  assert.deepEqual(
    reconciliationsOf(snapshot).map(({ pr, baseFacts }) => ({
      number: pr.number,
      author_can_write: baseFacts.author_can_write,
      maintainer_spoke_last: baseFacts.maintainer_spoke_last,
      collaborators_not_gathered: baseFacts.collaborators_not_gathered,
    })),
    [
      {
        number: 21,
        author_can_write: true,
        maintainer_spoke_last: false,
        collaborators_not_gathered: false,
      },
      {
        number: 22,
        author_can_write: false,
        maintainer_spoke_last: true,
        collaborators_not_gathered: false,
      },
      {
        number: 23,
        author_can_write: false,
        maintainer_spoke_last: true,
        collaborators_not_gathered: false,
      },
    ],
  );
});

function plansOf(snapshot: TriageSnapshot): { number: number; plan: object }[] {
  return reconciliationsOf(snapshot).map(({ pr, plan }) => ({ number: pr.number, plan }));
}

test('a cached permission decides the plans for 24 hours after a grant of write, and is then looked up again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-01T12:00:00Z') });
  const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;
  const permissions = { ...permissionsOfAccounts };
  const { github, lookedUpLogins } = githubWithMaintainers(permissions);
  const cache = openCache(':memory:');

  const plansBeforeGrant = plansOf(await gatherSnapshot(github, cache, options));
  assert.equal(lookedUpLogins.length, 4);

  permissions['contributor-b'] = 'WRITE';
  const plansWithoutCache = plansOf(await gatherSnapshot(github, null, options));
  lookedUpLogins.length = 0;

  t.mock.timers.tick(23 * MILLISECONDS_PER_HOUR);
  const plansFromCache = plansOf(await gatherSnapshot(github, cache, options));
  assert.equal(lookedUpLogins.length, 0);
  assert.deepEqual(plansFromCache, plansBeforeGrant);
  assert.notDeepEqual(plansFromCache, plansWithoutCache);

  t.mock.timers.tick(2 * MILLISECONDS_PER_HOUR);
  const plansAfterTimeToLive = plansOf(await gatherSnapshot(github, cache, options));
  assert.equal(lookedUpLogins.length, 4);
  assert.deepEqual(plansAfterTimeToLive, plansWithoutCache);
});

test('while no permission changes, a run from an empty cache, a run from a cache with every permission and a run without a cache derive the same plans', async () => {
  const { github, lookedUpLogins } = githubWithMaintainers();
  const cache = openCache(':memory:');

  const fromEmptyCache = await gatherSnapshot(github, cache, options);
  const lookupsFromEmptyCache = lookedUpLogins.length;
  const fromFullCache = await gatherSnapshot(github, cache, options);
  const lookupsFromFullCache = lookedUpLogins.length - lookupsFromEmptyCache;
  const withoutCache = await gatherSnapshot(github, null, options);

  assert.equal(lookupsFromEmptyCache, 4);
  assert.equal(lookupsFromFullCache, 0);
  assert.deepEqual(plansOf(fromFullCache), plansOf(fromEmptyCache));
  assert.deepEqual(plansOf(withoutCache), plansOf(fromEmptyCache));
  assert.notDeepEqual(plansOf(fromEmptyCache)[0]!.plan, plansOf(fromEmptyCache)[1]!.plan);
});

const expiredPullRequest = lifecyclePullRequest({
  linkedIssues: [],
  ...quietFor(30),
  ...carryingFor({ 'missing-issue': 22, stale: 8, 'waiting-for-author': 22 }),
});

function githubWithExpiredPullRequest(onGitHub: {
  pullRequest: PullRequest;
  permissions: Record<string, RepositoryPermission>;
}): { github: GraphqlClient; lookedUpLogins: string[] } {
  const lookedUpLogins: string[] = [];
  return {
    lookedUpLogins,
    github: {
      ...github,
      listOpenPRs: async () => [
        {
          number: expiredPullRequest.number,
          updatedAt: expiredPullRequest.updatedAt,
          mergeable: expiredPullRequest.mergeable,
          headSha: expiredPullRequest.commits.at(-1)!.sha,
          headRollup: expiredPullRequest.statusCheckRollup,
          linkedIssues: [],
        },
      ],
      fetchPullRequest: async () => structuredClone(onGitHub.pullRequest),
      fetchRepositoryPermission: async (_owner, _repo, login) => {
        lookedUpLogins.push(login);
        return onGitHub.permissions[login]!;
      },
    },
  };
}

function openPullRequestsOf(snapshot: TriageSnapshot): Parameters<typeof reconcile>[0] {
  return {
    pullRequests: snapshot.pullRequests,
    mergedCounts: snapshot.mergedCounts,
    quotaExemptLogins: new Set<string>(),
    collaborators: snapshot.collaborators,
  };
}

test('the plan of a pull request that is fetched again before its closing counts a maintainer whom no pull request named during the gathering', async () => {
  const expiredPullRequestWithComment: PullRequest = {
    ...expiredPullRequest,
    comments: [
      {
        author: 'maintainer-g',
        createdAt: daysAgo(0),
        id: 'IC_2',
        isMinimized: false,
        authorIsBot: false,
      },
    ],
  };
  const onGitHub = {
    pullRequest: expiredPullRequest,
    permissions: { contributor: 'READ', 'maintainer-g': 'WRITE' } as const,
  };
  const { github, lookedUpLogins } = githubWithExpiredPullRequest(onGitHub);
  const snapshot = await gatherSnapshot(github, null, options);
  const openPullRequests = openPullRequestsOf(snapshot);
  assert.equal(reconcile(openPullRequests, NOW, DEFAULT_POLICY_AGES)[0]!.plan.shouldClose, true);
  lookedUpLogins.length = 0;

  onGitHub.pullRequest = expiredPullRequestWithComment;
  const [reconciliation] = await reconcileBeforeWrite(
    openPullRequests,
    NOW,
    DEFAULT_POLICY_AGES,
    (pr) => fetchPullRequestAndPermissionsAgain(pr, snapshot.collaborators, github, null),
  );

  assert.deepEqual(lookedUpLogins, ['contributor', 'maintainer-g']);
  assert.equal(reconciliation!.baseFacts.maintainer_spoke_last, true);
});

test('a pull request is not closed for a cached permission of its author that GitHub has changed since', async (t) => {
  const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;
  t.mock.timers.enable({ apis: ['Date'], now: NOW.getTime() - 23 * MILLISECONDS_PER_HOUR });
  const cache = openCache(':memory:');
  cache.putPermission('example', 'repo', 'contributor', 'READ');
  t.mock.timers.tick(23 * MILLISECONDS_PER_HOUR);
  const { github, lookedUpLogins } = githubWithExpiredPullRequest({
    pullRequest: expiredPullRequest,
    permissions: { contributor: 'WRITE' },
  });

  const snapshot = await gatherSnapshot(github, cache, options);
  const openPullRequests = openPullRequestsOf(snapshot);
  assert.deepEqual(lookedUpLogins, []);
  assert.equal(reconcile(openPullRequests, NOW, DEFAULT_POLICY_AGES)[0]!.plan.shouldClose, true);

  const [reconciliation] = await reconcileBeforeWrite(
    openPullRequests,
    NOW,
    DEFAULT_POLICY_AGES,
    (pr) => fetchPullRequestAndPermissionsAgain(pr, snapshot.collaborators, github, cache),
  );

  assert.deepEqual(lookedUpLogins, ['contributor']);
  assert.equal(reconciliation!.plan.shouldClose, false);
  assert.equal(
    cache.getPermission('example', 'repo', 'contributor', MILLISECONDS_PER_HOUR),
    'WRITE',
  );
});

test('a permission that is fetched again replaces the permission that the run holds for the same login in another letter case', async () => {
  const { github, lookedUpLogins } = githubWithExpiredPullRequest({
    pullRequest: { ...expiredPullRequest, author: { login: 'Contributor', typename: 'User' } },
    permissions: { contributor: 'READ' },
  });
  const collaborators: NonNullable<TriageSnapshot['collaborators']> = {
    'example/repo': { contributor: 'WRITE' },
  };

  await fetchPullRequestAndPermissionsAgain(expiredPullRequest, collaborators, github, null);

  assert.deepEqual(lookedUpLogins, ['contributor']);
  assert.deepEqual(collaborators, { 'example/repo': { contributor: 'READ' } });
});

function pullRequestWithAuthorInTwoLetterCases(
  loginOfPullRequest: string,
  loginOfComment: string,
): PullRequest {
  return {
    ...expiredPullRequest,
    author: { login: loginOfPullRequest, typename: 'User' },
    comments: [
      {
        author: loginOfComment,
        createdAt: daysAgo(30),
        id: 'IC_3',
        isMinimized: false,
        authorIsBot: false,
      },
    ],
  };
}

test('the gathering looks up once the permission of an account that the pull requests name in two letter cases', async () => {
  const { github, lookedUpLogins } = githubWithExpiredPullRequest({
    pullRequest: pullRequestWithAuthorInTwoLetterCases('Contributor', 'contributor'),
    permissions: { contributor: 'WRITE' },
  });

  const snapshot = await gatherSnapshot(github, null, options);

  assert.deepEqual(lookedUpLogins, ['contributor']);
  assert.deepEqual(snapshot.collaborators, { 'example/repo': { contributor: 'WRITE' } });
});

const casesOfCachedPermission: {
  name: string;
  loginOfPullRequest: string;
  loginOfComment: string;
  cachedLogin: string;
  cachedPermission: RepositoryPermission;
  permissionOnGitHub: RepositoryPermission;
}[] = [
  {
    name: 'the pull request names the cached letter case first, and the cache holds less than GitHub',
    loginOfPullRequest: 'contributor',
    loginOfComment: 'Contributor',
    cachedLogin: 'contributor',
    cachedPermission: 'READ',
    permissionOnGitHub: 'WRITE',
  },
  {
    name: 'the pull request names the cached letter case second, and the cache holds less than GitHub',
    loginOfPullRequest: 'Contributor',
    loginOfComment: 'contributor',
    cachedLogin: 'contributor',
    cachedPermission: 'READ',
    permissionOnGitHub: 'WRITE',
  },
  {
    name: 'the pull request names the cached letter case first, and the cache holds more than GitHub',
    loginOfPullRequest: 'Contributor',
    loginOfComment: 'contributor',
    cachedLogin: 'Contributor',
    cachedPermission: 'WRITE',
    permissionOnGitHub: 'READ',
  },
  {
    name: 'the pull request names the cached letter case second, and the cache holds more than GitHub',
    loginOfPullRequest: 'contributor',
    loginOfComment: 'Contributor',
    cachedLogin: 'Contributor',
    cachedPermission: 'WRITE',
    permissionOnGitHub: 'READ',
  },
];

for (const testCase of casesOfCachedPermission) {
  test(`the cached permission of an account decides for both letter cases of its login: ${testCase.name}`, async () => {
    const cache = openCache(':memory:');
    cache.putPermission('example', 'repo', testCase.cachedLogin, testCase.cachedPermission);
    const { github, lookedUpLogins } = githubWithExpiredPullRequest({
      pullRequest: pullRequestWithAuthorInTwoLetterCases(
        testCase.loginOfPullRequest,
        testCase.loginOfComment,
      ),
      permissions: { contributor: testCase.permissionOnGitHub },
    });

    const snapshot = await gatherSnapshot(github, cache, options);

    assert.deepEqual(lookedUpLogins, []);
    assert.deepEqual(snapshot.collaborators, {
      'example/repo': { contributor: testCase.cachedPermission },
    });
  });
}

test('the fetch of a single pull request returns and caches it as GitHub answers', async () => {
  const cache = openCache(':memory:');
  const cachedPr = {
    ...pullRequest(1, 'alice', ''),
    updatedAt: '2026-05-01T00:00:00Z',
    mergeable: 'CONFLICTING',
    statusCheckRollup: 'FAILURE',
  } as PullRequest;
  cache.put(cachedPr);
  const fetchedPr: PullRequest = {
    ...cachedPr,
    mergeable: 'UNKNOWN',
    statusCheckRollup: 'PENDING',
  };

  const snapshot = await gatherSnapshot(
    { ...github, fetchPullRequest: async () => fetchedPr },
    cache,
    {
      ...options,
      skipQuota: true,
      singlePr: { owner: 'example', repo: 'repo', number: 1 },
    },
  );

  assert.deepEqual(snapshot.pullRequests, [fetchedPr]);
  assert.deepEqual(cache.get('example', 'repo', 1)!.pr, fetchedPr);
});

test('the snapshot has no merged counts when the run skips the quota', async () => {
  const snapshot = await gatherSnapshot(
    { ...github, countMergedPRs: async () => assert.fail('the merged counts are skipped') },
    null,
    { ...options, skipQuota: true },
  );

  assert.equal(snapshot.mergedCounts, undefined);
});

test('readSnapshot returns the pull requests in the order of the config repositories', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'snapshot-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'snapshot.json');
  const pullRequestInRepo = (name: string, number: number) => ({
    ...pullRequest(number, 'alice', ''),
    repo: { owner: 'example', name },
  });
  writeSnapshot(path, {
    now: '2026-06-01T12:00:00.000Z',
    viewer: 'maintainer-a',
    pullRequests: [pullRequestInRepo('b', 2), pullRequestInRepo('a', 3), pullRequestInRepo('b', 1)],
  });

  const snapshot = readSnapshot(path, ['example/a', 'example/b']);

  assert.deepEqual(
    snapshot.pullRequests.map((pr) => `${pr.repo.name}#${pr.number}`),
    ['a#3', 'b#2', 'b#1'],
  );
});

test('a viewer from the command line or the config is not asked from GitHub', async () => {
  const snapshot = await gatherSnapshot(
    { ...github, fetchViewerLogin: async () => assert.fail('the viewer is configured') },
    null,
    { ...options, viewer: 'maintainer-c' },
  );

  assert.equal(snapshot.viewer, 'maintainer-c');
});
