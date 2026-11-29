import assert from 'node:assert/strict';
import test from 'node:test';

import type { HeadCheckRun, PredicateContext, PullRequest } from '../types.js';
import { ciFailingPredicate, labelOnlyFailurePredicate } from './ci_failing.js';

const requiredCheck = (
  name: string,
  conclusion: string | null,
  startedAt?: string,
): HeadCheckRun => ({
  name,
  conclusion,
  isRequired: true,
  ...(startedAt && { startedAt }),
});
const optionalCheck = (name: string, conclusion: string | null): HeadCheckRun => ({
  name,
  conclusion,
  isRequired: false,
});

const EARLIER = '2026-11-01T10:00:00Z';
const LATER = '2026-11-01T10:00:01Z';

const REPO = { owner: 'example', name: 'repo' };
const OTHER_REPO = { owner: 'example', name: 'other-repo' };

const CASES: readonly {
  name: string;
  pr: Pick<PullRequest, 'statusCheckRollup' | 'headCheckRuns' | 'headCheckRunsTruncated'>;
  // The other pull requests that the run gathered. The pull request of the
  // case is in the repository `REPO`. Without the field, the pull request is
  // evaluated alone.
  otherPullRequests?: Pick<PullRequest, 'repo' | 'headCheckRuns'>[];
  ciFailing: boolean;
  labelOnlyFailure: boolean;
  summary: string;
}[] = [
  {
    name: 'a required check fails',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [requiredCheck('unit', 'failure'), requiredCheck('lint', 'success')],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: unit',
  },
  {
    name: 'only an optional check fails while the rollup is FAILURE',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [requiredCheck('unit', 'success'), optionalCheck('Coverage Gate', 'failure')],
    },
    ciFailing: false,
    labelOnlyFailure: false,
    summary: 'No required CI check is failing',
  },
  {
    name: 'a required check is still running while an optional one fails',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [requiredCheck('unit', null), optionalCheck('Coverage Gate', 'failure')],
    },
    ciFailing: false,
    labelOnlyFailure: false,
    summary: 'No required CI check is failing',
  },
  {
    name: 'only the label gate fails among the required checks',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        requiredCheck('check-label', 'failure'),
        requiredCheck('unit', 'success'),
        optionalCheck('Coverage Gate', 'failure'),
      ],
    },
    ciFailing: true,
    labelOnlyFailure: true,
    summary: 'CI only failing on label gate check(s): check-label',
  },
  {
    name: 'the label gate and another required check fail',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [requiredCheck('check-label', 'failure'), requiredCheck('unit', 'timed_out')],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: check-label, unit',
  },
  {
    // The gathering maps the states FAILURE and ERROR of a StatusContext to
    // this conclusion.
    name: 'a required StatusContext fails',
    pr: {
      statusCheckRollup: 'ERROR',
      headCheckRuns: [requiredCheck('codecov/patch', 'failure')],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: codecov/patch',
  },
  {
    name: 'more required checks fail than a summary names',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        requiredCheck('unit', 'failure'),
        requiredCheck('lint', 'cancelled'),
        requiredCheck('e2e', 'action_required'),
        requiredCheck('build', 'startup_failure'),
        requiredCheck('docs', 'failure'),
      ],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: unit, lint, e2e and 2 more',
  },
  {
    name: 'no check is marked required and the rollup fails',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [optionalCheck('unit', 'failure')],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'CI status rollup is FAILURE',
  },
  {
    name: 'no check is marked required, and another pull request of the repository has a required check',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [optionalCheck('Coverage Gate', 'failure')],
    },
    otherPullRequests: [{ repo: REPO, headCheckRuns: [requiredCheck('unit', 'success')] }],
    ciFailing: false,
    labelOnlyFailure: false,
    summary: 'No required CI check has reported',
  },
  {
    name: 'no check is marked required, and no other pull request of the repository has a required check',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [optionalCheck('Coverage Gate', 'failure')],
    },
    otherPullRequests: [
      { repo: REPO, headCheckRuns: [optionalCheck('unit', 'success')] },
      { repo: OTHER_REPO, headCheckRuns: [requiredCheck('unit', 'success')] },
    ],
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'CI status rollup is FAILURE',
  },
  {
    name: 'the checks carry no `isRequired`, and another pull request of the repository has a required check',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [{ name: 'unit', conclusion: 'failure' }],
    },
    otherPullRequests: [{ repo: REPO, headCheckRuns: [requiredCheck('unit', 'success')] }],
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'CI status rollup is FAILURE',
  },
  {
    // The later run stands first, so that the order of the list decides
    // nothing.
    name: 'a required check failed and then passed on the same commit',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        requiredCheck('check-label', 'success', LATER),
        requiredCheck('check-label', 'failure', EARLIER),
      ],
    },
    ciFailing: false,
    labelOnlyFailure: false,
    summary: 'No required CI check is failing',
  },
  {
    name: 'a required check passed and then failed on the same commit',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        requiredCheck('unit', 'success', EARLIER),
        requiredCheck('unit', 'failure', LATER),
      ],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: unit',
  },
  {
    name: 'a required check failed and passed in runs without a start time',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [requiredCheck('unit', 'failure'), requiredCheck('unit', 'success')],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: unit',
  },
  {
    name: 'a required check failed and then passed in runs that started at the same time',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        { ...requiredCheck('check-label', 'success', LATER), kind: 'CheckRun', databaseId: 12 },
        { ...requiredCheck('check-label', 'failure', LATER), kind: 'CheckRun', databaseId: 11 },
      ],
    },
    ciFailing: false,
    labelOnlyFailure: false,
    summary: 'No required CI check is failing',
  },
  {
    name: 'a required check passed and then failed in runs that started at the same time',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        { ...requiredCheck('unit', 'failure', LATER), kind: 'CheckRun', databaseId: 12 },
        { ...requiredCheck('unit', 'success', LATER), kind: 'CheckRun', databaseId: 11 },
      ],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: unit',
  },
  {
    name: 'a required status failed and passed at the same time',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        { ...requiredCheck('codecov/patch', 'failure', LATER), kind: 'StatusContext' },
        { ...requiredCheck('codecov/patch', 'success', LATER), kind: 'StatusContext' },
      ],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: codecov/patch',
  },
  {
    name: 'a required check failed in a run without a start time and passed in a run with one',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [requiredCheck('unit', 'failure'), requiredCheck('unit', 'success', LATER)],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: unit',
  },
  {
    name: 'a required check run failed and a required status of the same name passed later',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        { ...requiredCheck('unit', 'failure', EARLIER), kind: 'CheckRun', databaseId: 11 },
        { ...requiredCheck('unit', 'success', LATER), kind: 'StatusContext' },
      ],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'Required CI check(s) failing: unit',
  },
  {
    name: 'the only required check has not started',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        { name: 'unit', conclusion: null, isRequired: true, startedAt: null },
        optionalCheck('Coverage Gate', 'failure'),
      ],
    },
    ciFailing: false,
    labelOnlyFailure: false,
    summary: 'No required CI check is failing',
  },
  {
    name: 'no check is marked required and the rollup passes',
    pr: {
      statusCheckRollup: 'SUCCESS',
      headCheckRuns: [optionalCheck('unit', 'success')],
    },
    ciFailing: false,
    labelOnlyFailure: false,
    summary: 'CI status rollup is SUCCESS',
  },
  {
    name: 'the checks carry no `isRequired` and only the label gate fails',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        { name: 'check-label', conclusion: 'failure' },
        { name: 'unit', conclusion: 'success' },
      ],
    },
    ciFailing: true,
    labelOnlyFailure: true,
    summary: 'CI only failing on label gate check(s)',
  },
  {
    name: 'the checks carry no `isRequired` and their list is truncated',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRunsTruncated: true,
      headCheckRuns: [{ name: 'check-label', conclusion: 'failure' }],
    },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'CI status rollup is FAILURE',
  },
  {
    name: 'the pull request carries no list of checks',
    pr: { statusCheckRollup: 'FAILURE' },
    ciFailing: true,
    labelOnlyFailure: false,
    summary: 'CI status rollup is FAILURE',
  },
];

for (const { name, pr, otherPullRequests, ciFailing, labelOnlyFailure, summary } of CASES) {
  test(`CI failure when ${name}`, () => {
    const pullRequest = { repo: REPO, ...pr } as PullRequest;
    const context: PredicateContext = {
      now: new Date('2026-11-01T00:00:00Z'),
      ...(otherPullRequests && {
        openPullRequests: {
          pullRequests: [pullRequest, ...(otherPullRequests as PullRequest[])],
          quotaExemptLogins: new Set<string>(),
        },
      }),
    };
    assert.deepEqual(ciFailingPredicate(pullRequest, context), { holds: ciFailing, summary });
    assert.equal(labelOnlyFailurePredicate(pullRequest, context), labelOnlyFailure);
  });
}
