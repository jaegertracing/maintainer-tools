import assert from 'node:assert/strict';
import test from 'node:test';

import { ruleSet } from '../policy.js';
import { planGivenLabels } from '../rules/evaluate.js';
import { labelsOfLabelAge } from '../rules/model.js';
import type { OwnedLabel } from '../rules/model.js';
import { DEFAULT_POLICY_AGES } from '../types.js';
import type { PullRequest, RepositoryPermission } from '../types.js';
import {
  approvedIssue,
  carrying,
  carryingFor,
  NOW,
  pullRequest,
  quietFor,
} from './pull-request-fixture.js';
import { reconcile, reconcileBeforeWrite } from './reconcile.js';
import type { Reconciliation } from './reconcile.js';

function reconciliationOf(pr: PullRequest): Reconciliation {
  const openPullRequests = {
    pullRequests: [pr],
    quotaExemptLogins: new Set<string>(),
    collaborators: { 'example/repo': { maintainer: 'ADMIN' as const } },
  };
  return reconcile(openPullRequests, NOW, DEFAULT_POLICY_AGES)[0]!;
}

// Each case asks `planGivenLabels()` what the rules plan for `pr` once the
// labels `carriedLabels` are on it, and the label age of each label of
// `oldLabels` holds. No pull request of the cases carries a label itself, as
// in a run in shadow mode.
const BOTH_KEPT_LABELS: OwnedLabel[] = ['stale', 'waiting-for-author'];
const casesOfPlanGivenLabels: {
  name: string;
  pr: PullRequest;
  carriedLabels: OwnedLabel[];
  oldLabels: OwnedLabel[];
  labels: OwnedLabel[];
  hasComment: boolean;
  shouldClose: boolean;
}[] = [
  {
    name: 'a pull request whose inputs GitHub has settled keeps no label that it carries',
    pr: pullRequest(quietFor(30)),
    carriedLabels: BOTH_KEPT_LABELS,
    oldLabels: BOTH_KEPT_LABELS,
    labels: [],
    hasComment: false,
    shouldClose: false,
  },
  {
    name: 'a quiet pull request gets no stale under an unknown mergeable state while it carries none',
    pr: pullRequest({ ...quietFor(30), mergeable: 'UNKNOWN' }),
    carriedLabels: [],
    oldLabels: [],
    labels: [],
    hasComment: false,
    shouldClose: false,
  },
  {
    name: 'a quiet pull request keeps stale under an unknown mergeable state once it carries it',
    pr: pullRequest({ ...quietFor(30), mergeable: 'UNKNOWN' }),
    carriedLabels: ['stale'],
    oldLabels: [],
    labels: ['stale'],
    hasComment: false,
    shouldClose: false,
  },
  {
    name: 'a stale that is only kept closes nothing and has no comment, however old it is',
    pr: pullRequest({ ...quietFor(30), mergeable: 'UNKNOWN' }),
    carriedLabels: ['stale'],
    oldLabels: BOTH_KEPT_LABELS,
    labels: ['stale'],
    hasComment: false,
    shouldClose: false,
  },
  {
    name: 'a quiet pull request keeps both labels under an unknown mergeable state',
    pr: pullRequest({ ...quietFor(30), mergeable: 'UNKNOWN' }),
    carriedLabels: BOTH_KEPT_LABELS,
    oldLabels: [],
    labels: BOTH_KEPT_LABELS,
    hasComment: false,
    shouldClose: false,
  },
  {
    name: 'a quiet pull request keeps only stale under a pending rollup',
    pr: pullRequest({ ...quietFor(30), statusCheckRollup: 'PENDING' }),
    carriedLabels: BOTH_KEPT_LABELS,
    oldLabels: [],
    labels: ['stale'],
    hasComment: false,
    shouldClose: false,
  },
  {
    name: 'a pull request on which a person acted yesterday keeps no label under a pending rollup',
    pr: pullRequest({ statusCheckRollup: 'PENDING' }),
    carriedLabels: BOTH_KEPT_LABELS,
    oldLabels: [],
    labels: [],
    hasComment: false,
    shouldClose: false,
  },
  {
    name: 'a label that the plan has for a reason of its own stays when the pull request carries none',
    pr: pullRequest({ ...quietFor(30), mergeable: 'UNKNOWN', linkedIssues: [] }),
    carriedLabels: [],
    oldLabels: [],
    labels: ['missing-issue', 'waiting-for-author'],
    hasComment: true,
    shouldClose: false,
  },
  {
    name: 'a quiet pull request whose author owes an issue gets stale once its waiting-for-author is old',
    pr: pullRequest({ ...quietFor(30), linkedIssues: [] }),
    carriedLabels: ['waiting-for-author'],
    oldLabels: ['waiting-for-author'],
    labels: ['missing-issue', 'stale', 'waiting-for-author'],
    hasComment: true,
    shouldClose: false,
  },
  {
    name: 'do-not-expire leaves only waiting-for-author to keep',
    pr: pullRequest({ ...quietFor(30), mergeable: 'UNKNOWN', labels: ['do-not-expire'] }),
    carriedLabels: BOTH_KEPT_LABELS,
    oldLabels: [],
    labels: ['waiting-for-author'],
    hasComment: false,
    shouldClose: false,
  },
  {
    name: 'an idle pull request is not closed while its stale is young',
    pr: pullRequest({ ...quietFor(30), linkedIssues: [] }),
    carriedLabels: BOTH_KEPT_LABELS,
    oldLabels: ['waiting-for-author'],
    labels: ['missing-issue', 'stale', 'waiting-for-author'],
    hasComment: true,
    shouldClose: false,
  },
  {
    name: 'an idle pull request is closed once its stale is old',
    pr: pullRequest({ ...quietFor(30), linkedIssues: [] }),
    carriedLabels: BOTH_KEPT_LABELS,
    oldLabels: BOTH_KEPT_LABELS,
    labels: ['missing-issue', 'stale', 'waiting-for-author'],
    hasComment: true,
    shouldClose: true,
  },
];

for (const { name, pr, carriedLabels, oldLabels, ...plan } of casesOfPlanGivenLabels) {
  test(name, () => {
    const { baseFacts } = reconciliationOf(pr);
    assert.deepEqual(
      planGivenLabels(ruleSet, baseFacts, carriedLabels, (labelAge) =>
        labelsOfLabelAge(labelAge).some((label) => oldLabels.includes(label)),
      ),
      plan,
    );
  });
}

test('a reconciliation holds the value of every base fact of the rule set', () => {
  const { baseFacts } = reconciliationOf(
    pullRequest({ ...quietFor(30), mergeable: 'UNKNOWN', ...carrying(3, 'stale') }),
  );
  assert.deepEqual(
    Object.keys(baseFacts),
    ruleSet.baseFacts.map(({ name }) => name),
  );
  assert.deepEqual(
    {
      mergeable_unknown: baseFacts.mergeable_unknown,
      stale_label: baseFacts.stale_label,
      stale_label_old: baseFacts.stale_label_old,
      waiting_for_author_label: baseFacts.waiting_for_author_label,
      waiting_for_author_label_old: baseFacts.waiting_for_author_label_old,
    },
    {
      mergeable_unknown: true,
      stale_label: true,
      stale_label_old: false,
      waiting_for_author_label: false,
      waiting_for_author_label_old: false,
    },
  );
});

test('the plan of a pull request is the plan given the labels and the label ages that it has', () => {
  const pr = pullRequest({ ...quietFor(30), mergeable: 'UNKNOWN', ...carrying(3, 'stale') });
  const { baseFacts, plan } = reconciliationOf(pr);
  assert.deepEqual(plan.labels, ['stale']);
  assert.deepEqual(
    planGivenLabels(ruleSet, baseFacts, ['stale'], ({ name }) => baseFacts[name]!),
    { labels: plan.labels, hasComment: plan.comment !== null, shouldClose: plan.shouldClose },
  );
});

const expiredPullRequestFields = {
  linkedIssues: [],
  ...quietFor(30),
  ...carryingFor({ 'missing-issue': 22, stale: 8, 'waiting-for-author': 22 }),
};

test('a pull request that the plan closes is decided again from fresh facts', async () => {
  // The cache holds both pull requests without an issue. The author of the
  // first one has linked an approved issue since.
  const cached = [
    pullRequest({
      number: 1,
      url: 'https://github.com/example/repo/pull/1',
      ...expiredPullRequestFields,
    }),
    pullRequest({
      number: 2,
      url: 'https://github.com/example/repo/pull/2',
      author: { login: 'another-contributor', typename: 'User' },
      ...expiredPullRequestFields,
    }),
    pullRequest({
      number: 3,
      url: 'https://github.com/example/repo/pull/3',
      author: { login: 'third-contributor', typename: 'User' },
      linkedIssues: [{ ...approvedIssue, number: 103 }],
    }),
  ];
  const fetched: number[] = [];
  const reconciliations = await reconcileBeforeWrite(
    {
      pullRequests: cached,
      quotaExemptLogins: new Set(),
      collaborators: { 'example/repo': { maintainer: 'ADMIN' } },
    },
    NOW,
    DEFAULT_POLICY_AGES,
    async (pr: PullRequest) => {
      fetched.push(pr.number);
      return pr.number === 1 ? { ...pr, linkedIssues: [{ ...approvedIssue, number: 101 }] } : pr;
    },
  );

  assert.deepEqual(fetched, [1, 2]);
  assert.deepEqual(
    reconciliations.map(({ plan }) => plan.shouldClose),
    [false, true, false],
  );
});

test('a pull request that the plan closes only after another one was fetched again is fetched again too', async () => {
  const permissions: Record<string, RepositoryPermission> = {
    maintainer: 'ADMIN',
    'another-maintainer': 'ADMIN',
  };
  const fetchedPullRequestNumbers: number[] = [];
  const reconciliations = await reconcileBeforeWrite(
    {
      pullRequests: [
        pullRequest({
          number: 1,
          url: 'https://github.com/example/repo/pull/1',
          ...expiredPullRequestFields,
        }),
        pullRequest({
          number: 2,
          url: 'https://github.com/example/repo/pull/2',
          author: { login: 'maintainer', typename: 'User' },
          ...expiredPullRequestFields,
        }),
        pullRequest({
          number: 3,
          url: 'https://github.com/example/repo/pull/3',
          author: { login: 'another-maintainer', typename: 'User' },
          ...expiredPullRequestFields,
        }),
      ],
      quotaExemptLogins: new Set(),
      collaborators: { 'example/repo': permissions },
    },
    NOW,
    DEFAULT_POLICY_AGES,
    async (pr: PullRequest) => {
      fetchedPullRequestNumbers.push(pr.number);
      // Fetching a pull request again finds that the author of the next one
      // can no longer write.
      if (pr.number === 1) permissions.maintainer = 'READ';
      if (pr.number === 2) permissions['another-maintainer'] = 'READ';
      // The author of the third pull request has pushed since the run
      // gathered it.
      return pr.number === 3 ? { ...pr, ...quietFor(0) } : pr;
    },
  );

  assert.deepEqual(fetchedPullRequestNumbers, [1, 2, 3]);
  assert.deepEqual(
    reconciliations.map(({ plan }) => plan.shouldClose),
    [true, true, false],
  );
});
