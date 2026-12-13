import assert from 'node:assert/strict';
import test from 'node:test';

import type { HeadCheckRun, PredicateContext, PullRequest } from '../types.js';
import {
  ciFailingPredicate,
  labelOnlyFailurePredicate,
  rollupFailingPredicate,
  rollupPendingPredicate,
} from './ci_failing.js';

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
const optionalCheck = (
  name: string,
  conclusion: string | null,
  startedAt?: string,
): HeadCheckRun => ({
  name,
  conclusion,
  isRequired: false,
  ...(startedAt && { startedAt }),
});

const EARLIEST_CHECK_STARTED_AT = '2026-11-01T09:59:59Z';
const EARLIER_CHECK_STARTED_AT = '2026-11-01T10:00:00Z';
const LATER_CHECK_STARTED_AT = '2026-11-01T10:00:01Z';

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
        requiredCheck('check-label', 'success', LATER_CHECK_STARTED_AT),
        requiredCheck('check-label', 'failure', EARLIER_CHECK_STARTED_AT),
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
        requiredCheck('unit', 'success', EARLIER_CHECK_STARTED_AT),
        requiredCheck('unit', 'failure', LATER_CHECK_STARTED_AT),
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
        {
          ...requiredCheck('check-label', 'success', LATER_CHECK_STARTED_AT),
          kind: 'CheckRun',
          databaseId: 12,
        },
        {
          ...requiredCheck('check-label', 'failure', LATER_CHECK_STARTED_AT),
          kind: 'CheckRun',
          databaseId: 11,
        },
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
        {
          ...requiredCheck('unit', 'failure', LATER_CHECK_STARTED_AT),
          kind: 'CheckRun',
          databaseId: 12,
        },
        {
          ...requiredCheck('unit', 'success', LATER_CHECK_STARTED_AT),
          kind: 'CheckRun',
          databaseId: 11,
        },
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
        {
          ...requiredCheck('codecov/patch', 'failure', LATER_CHECK_STARTED_AT),
          kind: 'StatusContext',
        },
        {
          ...requiredCheck('codecov/patch', 'success', LATER_CHECK_STARTED_AT),
          kind: 'StatusContext',
        },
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
      headCheckRuns: [
        requiredCheck('unit', 'failure'),
        requiredCheck('unit', 'success', LATER_CHECK_STARTED_AT),
      ],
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
        {
          ...requiredCheck('unit', 'failure', EARLIER_CHECK_STARTED_AT),
          kind: 'CheckRun',
          databaseId: 11,
        },
        { ...requiredCheck('unit', 'success', LATER_CHECK_STARTED_AT), kind: 'StatusContext' },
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

// The label gate failed in the two runs that started before a maintainer
// added the changelog label, and it passed in the run that the label
// started. GitHub keeps the rollup of such a commit at FAILURE.
const LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES: HeadCheckRun[] = [
  requiredCheck('check-label', 'failure', EARLIEST_CHECK_STARTED_AT),
  requiredCheck('check-label', 'failure', EARLIER_CHECK_STARTED_AT),
  requiredCheck('check-label', 'success', LATER_CHECK_STARTED_AT),
];

const ROLLUP_FAILING_CASES: readonly {
  name: string;
  pr: Pick<PullRequest, 'statusCheckRollup' | 'headCheckRuns' | 'headCheckRunsTruncated'>;
  rollupFailing: boolean;
  summary: string;
}[] = [
  {
    name: 'the only failed runs of a check were followed by a passing run of it',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        ...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES,
        requiredCheck('unit', 'success'),
      ],
    },
    rollupFailing: false,
    summary: 'No CI check is failing',
  },
  {
    name: 'an optional check fails in its latest run beside a check that passed after it failed',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        ...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES,
        optionalCheck('Coverage Gate', 'success', EARLIER_CHECK_STARTED_AT),
        optionalCheck('Coverage Gate', 'failure', LATER_CHECK_STARTED_AT),
      ],
    },
    rollupFailing: true,
    summary: 'CI check(s) failing: Coverage Gate',
  },
  {
    name: 'a check passed and then failed on the same commit',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        requiredCheck('unit', 'failure', LATER_CHECK_STARTED_AT),
        requiredCheck('unit', 'success', EARLIER_CHECK_STARTED_AT),
      ],
    },
    rollupFailing: true,
    summary: 'CI check(s) failing: unit',
  },
  {
    name: 'a check run failed and a status of the same name passed later',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        {
          ...requiredCheck('unit', 'failure', EARLIER_CHECK_STARTED_AT),
          kind: 'CheckRun',
          databaseId: 11,
        },
        { ...requiredCheck('unit', 'success', LATER_CHECK_STARTED_AT), kind: 'StatusContext' },
      ],
    },
    rollupFailing: true,
    summary: 'CI check(s) failing: unit',
  },
  {
    name: 'more checks fail than a summary names',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        requiredCheck('unit', 'failure'),
        optionalCheck('lint', 'cancelled'),
        requiredCheck('e2e', 'timed_out'),
        optionalCheck('docs', 'failure'),
      ],
    },
    rollupFailing: true,
    summary: 'CI check(s) failing: unit, lint, e2e and 1 more',
  },
  {
    name: 'every check passes',
    pr: {
      statusCheckRollup: 'SUCCESS',
      headCheckRuns: [requiredCheck('unit', 'success'), optionalCheck('lint', 'success')],
    },
    rollupFailing: false,
    summary: 'No CI check is failing',
  },
  {
    name: 'the pull request carries no list of checks and the rollup is FAILURE',
    pr: { statusCheckRollup: 'FAILURE' },
    rollupFailing: true,
    summary: 'CI status rollup is FAILURE',
  },
  {
    name: 'the pull request carries no list of checks and the rollup is SUCCESS',
    pr: { statusCheckRollup: 'SUCCESS' },
    rollupFailing: false,
    summary: 'CI status rollup is SUCCESS',
  },
  {
    // The checks that the list leaves out may include one that fails.
    name: 'the list of checks is truncated and shows no failing check',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRunsTruncated: true,
      headCheckRuns: LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES,
    },
    rollupFailing: true,
    summary: 'CI status rollup is FAILURE',
  },
];

for (const { name, pr, rollupFailing, summary } of ROLLUP_FAILING_CASES) {
  test(`rollup_failing is ${rollupFailing} when ${name}`, () => {
    assert.deepEqual(rollupFailingPredicate({ repo: REPO, ...pr } as PullRequest), {
      holds: rollupFailing,
      summary,
      details: rollupFailing ? 'The checks of the latest commit failed.' : undefined,
    });
  });
}

const UNFINISHED_CHECK_RUN: HeadCheckRun = {
  kind: 'CheckRun',
  name: 'unit',
  conclusion: null,
  startedAt: LATER_CHECK_STARTED_AT,
};

const ROLLUP_PENDING_CASES: readonly {
  name: string;
  pr: Pick<PullRequest, 'statusCheckRollup' | 'headCheckRuns' | 'headCheckRunsTruncated'>;
  rollupPending: boolean;
}[] = [
  {
    name: 'the rollup is PENDING',
    pr: { statusCheckRollup: 'PENDING' },
    rollupPending: true,
  },
  {
    name: 'the rollup is EXPECTED',
    pr: { statusCheckRollup: 'EXPECTED' },
    rollupPending: false,
  },
  {
    name: 'the rollup is FAILURE and no check run is unfinished',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        ...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES,
        requiredCheck('unit', 'success'),
      ],
    },
    rollupPending: false,
  },
  {
    name: 'a check run is unfinished under a rollup that is FAILURE only for superseded runs',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES, UNFINISHED_CHECK_RUN],
    },
    rollupPending: true,
  },
  {
    // The list of checks does not tell a pending status from an expected
    // one, and neither has a time bound.
    name: 'a status has not reported under a rollup that is FAILURE only for superseded runs',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        ...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES,
        {
          kind: 'StatusContext',
          name: 'codecov/patch',
          conclusion: null,
          startedAt: LATER_CHECK_STARTED_AT,
        },
      ],
    },
    rollupPending: false,
  },
  {
    name: 'a check run is unfinished beside a check that fails in its latest run',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [optionalCheck('Coverage Gate', 'failure'), UNFINISHED_CHECK_RUN],
    },
    rollupPending: false,
  },
  {
    name: 'an unfinished check run was followed by a check run of the same name that passed',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRuns: [
        ...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES,
        { ...UNFINISHED_CHECK_RUN, startedAt: EARLIER_CHECK_STARTED_AT, databaseId: 11 },
        { ...UNFINISHED_CHECK_RUN, conclusion: 'success', databaseId: 12 },
      ],
    },
    rollupPending: false,
  },
  {
    name: 'a check run is unfinished in a truncated list of checks',
    pr: {
      statusCheckRollup: 'FAILURE',
      headCheckRunsTruncated: true,
      headCheckRuns: [...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURES, UNFINISHED_CHECK_RUN],
    },
    rollupPending: false,
  },
  {
    name: 'a check run is unfinished under a rollup that is EXPECTED',
    pr: { statusCheckRollup: 'EXPECTED', headCheckRuns: [UNFINISHED_CHECK_RUN] },
    rollupPending: false,
  },
];

for (const { name, pr, rollupPending } of ROLLUP_PENDING_CASES) {
  test(`rollup_pending is ${rollupPending} when ${name}`, () => {
    assert.equal(rollupPendingPredicate({ repo: REPO, ...pr } as PullRequest), rollupPending);
  });
}
