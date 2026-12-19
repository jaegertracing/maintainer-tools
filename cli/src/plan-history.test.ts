import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_POLICY_AGES,
  OutputName,
  reconcile,
  ruleSet,
} from '@jaegertracing/maintainer-tools-checks';
import type { PolicyAges, PullRequest } from '@jaegertracing/maintainer-tools-checks';
import {
  daysAgo,
  NOW,
  pullRequest,
  quietFor,
} from '../../packages/checks/src/reconciler/pull-request-fixture.js';
import { loadRuleSet } from '../../packages/checks/src/rules/evaluate.js';
import { BaseFact } from '../../packages/checks/src/rules/model.js';
import {
  DEFAULT_FLAP_HOURS,
  type Finding,
  findingsOf,
  MILLISECONDS_PER_HOUR,
  planHistoriesOf,
  type ReplayedChange,
} from './plan-history.js';
import { renderPlanHistoryMarkdown } from './render/plan-history.js';
import { renderReconcileJson } from './render/reconcile.js';
import type { ReconcileReportEntry } from './render/reconcile.js';

const HISTORY_SNAPSHOT_PATH = fileURLToPath(
  new URL('../testdata/plan-history/history.md', import.meta.url),
);

// The time of a run, counted from the first run.
function runAt(days: number, hours = 0): string {
  return new Date(NOW.getTime() + (days * 24 + hours) * MILLISECONDS_PER_HOUR).toISOString();
}

// The entry that a shadow run at `observedAt` writes for `pr`.
function entryOf(
  observedAt: string,
  pr: PullRequest,
  { otherOpenPullRequests = [], ages = DEFAULT_POLICY_AGES }: EntryOptions = {},
): ReconcileReportEntry {
  const openPullRequests = {
    pullRequests: [pr, ...otherOpenPullRequests],
    quotaExemptLogins: new Set<string>(),
    collaborators: { 'example/repo': { maintainer: 'ADMIN' as const } },
  };
  const report = renderReconcileJson(
    reconcile(openPullRequests, new Date(observedAt), ages),
    observedAt,
    ages,
  );
  return (JSON.parse(report) as ReconcileReportEntry[])[0]!;
}

interface EntryOptions {
  otherOpenPullRequests?: PullRequest[];
  ages?: PolicyAges;
}

// No person has acted on the pull requests of the next three states for
// `idleNoticeDays` at any run of the tests. The `changelog:` label makes a
// red rollup count as a push that the author owes.
const QUIET_FIELDS: Partial<PullRequest> = { ...quietFor(30), labels: ['changelog:bug-fix'] };
const NOTHING_OWED = pullRequest(QUIET_FIELDS);
const RED_ROLLUP = pullRequest({ ...QUIET_FIELDS, statusCheckRollup: 'FAILURE' });
const PENDING_ROLLUP = pullRequest({ ...QUIET_FIELDS, statusCheckRollup: 'PENDING' });
// A maintainer spoke last on this pull request 5 days before the first run,
// so it is not quiet in a run of the first 9 days, and a red rollup changes
// only the text of its comment.
const WAITING_FOR_REPLY = pullRequest({
  ...QUIET_FIELDS,
  comments: [{ author: 'maintainer', createdAt: daysAgo(5) }],
});
// Nobody has acted on these two pull requests for 30 days at the first run.
// The conflict passes the turn to the author, and no report of a shadow run
// plans `stale` for it, because no shadow run applies `waiting-for-author`.
const QUIET_WITHOUT_CONFLICT = pullRequest(quietFor(30));
const QUIET_WITH_CONFLICT = pullRequest({ ...quietFor(30), mergeable: 'CONFLICTING' });
// An older open pull request that closes the issue of the pull request of
// the tests, which makes the latter a duplicate.
const OLDER_PULL_REQUEST_OF_ISSUE = {
  otherOpenPullRequests: [
    pullRequest({
      number: 99,
      url: 'https://github.com/example/repo/pull/99',
      author: { login: 'another-contributor', typename: 'User' },
      createdAt: daysAgo(60),
    }),
  ],
};
// The author of the pull requests of the states below pushed a day before
// the first run, so they are not quiet in a run of the first day.
const NO_CONFLICT = pullRequest();
const CONFLICT = pullRequest({ mergeable: 'CONFLICTING' });
const UNKNOWN_MERGEABLE_STATE = pullRequest({ mergeable: 'UNKNOWN' });
const MAINTAINER_SPOKE_LAST = pullRequest({
  comments: [{ author: 'maintainer', createdAt: daysAgo(0.5) }],
  updatedAt: daysAgo(0.5),
});

// `pr` with one more comment, which also moves its `updatedAt`.
function withComment(pr: PullRequest, author: string, createdAt: string): PullRequest {
  return { ...pr, comments: [...pr.comments, { author, createdAt }], updatedAt: createdAt };
}

const AUTHOR_REPLIED = withComment(MAINTAINER_SPOKE_LAST, 'contributor', runAt(0, 0.5));

// `pr` with another head commit, which nobody dated later than the old one.
function withNewHeadCommit(pr: PullRequest): PullRequest {
  return { ...pr, commits: [...pr.commits, { ...pr.commits[0]!, sha: 'def5678' }] };
}

// `pr` as it is when it really carries `stale` since `labeledAt`, as after a
// run in write mode or under the label of a replaced action.
function withStaleLabel(pr: PullRequest, labeledAt: string): PullRequest {
  return {
    ...pr,
    labels: [...pr.labels, 'stale'],
    labelEvents: [{ label: 'stale', event: 'labeled', at: labeledAt }],
  };
}

const casesOfFindings: {
  name: string;
  entries: ReconcileReportEntry[];
  flapHours?: number;
  findings: Finding[];
}[] = [
  {
    name: 'a plan that stays the same gives no finding',
    entries: [entryOf(runAt(0), RED_ROLLUP), entryOf(runAt(1), RED_ROLLUP)],
    findings: [],
  },
  {
    name: 'a plan that gains labels on an unchanged pull request is a finding, also while the rollup is pending',
    entries: [
      entryOf(runAt(0), PENDING_ROLLUP),
      entryOf(runAt(0, 1), PENDING_ROLLUP, OLDER_PULL_REQUEST_OF_ISSUE),
    ],
    findings: [{ kind: 'unexplained change', changedAt: runAt(0, 1) }],
  },
  {
    name: 'a plan that changes after a comment gives no finding',
    entries: [entryOf(runAt(0), MAINTAINER_SPOKE_LAST), entryOf(runAt(0, 1), AUTHOR_REPLIED)],
    findings: [],
  },
  {
    name: 'a plan that changes with the head commit gives no finding',
    entries: [entryOf(runAt(0), RED_ROLLUP), entryOf(runAt(0, 1), withNewHeadCommit(NOTHING_OWED))],
    findings: [],
  },
  {
    name: 'a comment whose text alone changes on an unchanged pull request is a finding',
    entries: [
      entryOf(runAt(0), WAITING_FOR_REPLY),
      entryOf(runAt(0, 1), { ...WAITING_FOR_REPLY, statusCheckRollup: 'FAILURE' }),
    ],
    findings: [{ kind: 'unexplained change', changedAt: runAt(0, 1) }],
  },
  {
    name: 'the comment of a report that closes for a label of a replaced action is not compared',
    entries: [
      entryOf(runAt(0), withStaleLabel(RED_ROLLUP, daysAgo(6.5))),
      entryOf(runAt(1), withStaleLabel(RED_ROLLUP, daysAgo(6.5))),
    ],
    findings: [],
  },
  {
    name: 'a label that a run only keeps stays in the plan of an unchanged pull request',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(0, 1), PENDING_ROLLUP),
      entryOf(runAt(0, 2), RED_ROLLUP),
    ],
    findings: [],
  },
  {
    name: 'a label that is gone after the run that kept it was dropped at the run without it',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(0, 1), PENDING_ROLLUP),
      entryOf(runAt(0, 2), NOTHING_OWED),
      entryOf(runAt(0, 3), RED_ROLLUP),
    ],
    findings: [
      { kind: 'unexplained change', changedAt: runAt(0, 2) },
      { kind: 'unexplained change', changedAt: runAt(0, 3) },
      {
        kind: 'label age restarted',
        label: 'stale',
        droppedAt: runAt(0, 2),
        plannedAgainAt: runAt(0, 3),
      },
    ],
  },
  {
    name: 'a pull request that really carries the label gives the same findings',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(0, 1), withStaleLabel(PENDING_ROLLUP, runAt(0))),
      entryOf(runAt(0, 2), withStaleLabel(NOTHING_OWED, runAt(0))),
      entryOf(runAt(0, 3), withStaleLabel(RED_ROLLUP, runAt(0))),
    ],
    findings: [
      { kind: 'unexplained change', changedAt: runAt(0, 2) },
      { kind: 'unexplained change', changedAt: runAt(0, 3) },
      {
        kind: 'label age restarted',
        label: 'stale',
        droppedAt: runAt(0, 2),
        plannedAgainAt: runAt(0, 3),
      },
    ],
  },
  {
    name: 'stale that is planned in every run for idleCloseDays closes the pull request once',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(3), RED_ROLLUP),
      entryOf(runAt(7), RED_ROLLUP),
      entryOf(runAt(8), RED_ROLLUP),
    ],
    findings: [{ kind: 'closing due', label: 'stale', plannedSince: runAt(0), dueAt: runAt(7) }],
  },
  {
    name: 'stale that a run only keeps on day 7, and that is gone an hour later, closes nothing',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(7), withStaleLabel(PENDING_ROLLUP, runAt(0))),
      entryOf(runAt(7, 1), withStaleLabel(NOTHING_OWED, runAt(0))),
    ],
    findings: [{ kind: 'unexplained change', changedAt: runAt(7, 1) }],
  },
  {
    name: 'a run that keeps stale does not restart the days, and the closing waits for the next run with a reason for stale',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(7), PENDING_ROLLUP),
      entryOf(runAt(7, 1), RED_ROLLUP),
    ],
    findings: [{ kind: 'closing due', label: 'stale', plannedSince: runAt(0), dueAt: runAt(7, 1) }],
  },
  {
    name: 'stale that the pull request carries in the first report is not planned from that run',
    entries: [
      entryOf(runAt(0), withStaleLabel(PENDING_ROLLUP, runAt(0))),
      entryOf(runAt(7), withStaleLabel(RED_ROLLUP, runAt(0))),
    ],
    findings: [{ kind: 'unexplained change', changedAt: runAt(7) }],
  },
  {
    name: 'the closing is due after the idleCloseDays of the entries',
    entries: [
      entryOf(runAt(0), RED_ROLLUP, { ages: { ...DEFAULT_POLICY_AGES, idleCloseDays: 10 } }),
      entryOf(runAt(7), RED_ROLLUP, { ages: { ...DEFAULT_POLICY_AGES, idleCloseDays: 10 } }),
    ],
    findings: [],
  },
  {
    name: 'stale that is dropped and planned again restarts the days',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(1), withNewHeadCommit(NOTHING_OWED)),
      entryOf(runAt(5), withNewHeadCommit(RED_ROLLUP)),
      entryOf(runAt(8), withNewHeadCommit(RED_ROLLUP)),
    ],
    findings: [
      { kind: 'unexplained change', changedAt: runAt(5) },
      {
        kind: 'label age restarted',
        label: 'stale',
        droppedAt: runAt(1),
        plannedAgainAt: runAt(5),
      },
    ],
  },
  {
    name: 'a closing that follows the days of waiting-for-author and of stale names stale and the run that planned it',
    entries: [
      entryOf(runAt(0), QUIET_WITH_CONFLICT),
      entryOf(runAt(14), QUIET_WITH_CONFLICT),
      entryOf(runAt(21), QUIET_WITH_CONFLICT),
    ],
    findings: [
      { kind: 'unexplained change', changedAt: runAt(14) },
      { kind: 'closing due', label: 'stale', plannedSince: runAt(14), dueAt: runAt(21) },
    ],
  },
  {
    name: 'a label that is dropped and planned again within flapHours flaps',
    entries: [
      entryOf(runAt(0), MAINTAINER_SPOKE_LAST),
      entryOf(runAt(0, 1), AUTHOR_REPLIED),
      entryOf(runAt(0, 2), withComment(AUTHOR_REPLIED, 'maintainer', runAt(0, 1.5))),
    ],
    flapHours: 1,
    findings: [
      {
        kind: 'label flapped',
        label: 'waiting-for-author',
        droppedAt: runAt(0, 1),
        plannedAgainAt: runAt(0, 2),
      },
    ],
  },
  {
    name: 'a label that is planned again after more than flapHours does not flap',
    entries: [
      entryOf(runAt(0), MAINTAINER_SPOKE_LAST),
      entryOf(runAt(0, 1), AUTHOR_REPLIED),
      entryOf(runAt(0, 3), withComment(AUTHOR_REPLIED, 'maintainer', runAt(0, 2.5))),
    ],
    flapHours: 1,
    findings: [],
  },
  {
    name: 'a label that a run kept flaps from the run without it',
    entries: [
      entryOf(runAt(0), CONFLICT),
      entryOf(runAt(0, 1), UNKNOWN_MERGEABLE_STATE),
      entryOf(runAt(0, 2), NO_CONFLICT),
      entryOf(runAt(0, 3.5), CONFLICT),
    ],
    flapHours: 2,
    findings: [
      { kind: 'unexplained change', changedAt: runAt(0, 2) },
      { kind: 'unexplained change', changedAt: runAt(0, 3.5) },
      {
        kind: 'label flapped',
        label: 'waiting-for-author',
        droppedAt: runAt(0, 2),
        plannedAgainAt: runAt(0, 3.5),
      },
    ],
  },
];

for (const { name, entries, flapHours = DEFAULT_FLAP_HOURS, findings } of casesOfFindings) {
  test(name, () => {
    assert.deepEqual(findingsOf(entries, { flapHours }), findings);
  });
}

// `daysOfRuns` are the days of the runs, and the state of the pull request
// in each of them. `labelsByDay` holds the labels of the first run and of
// each run that leaves other labels than the run before it.
const casesOfSilenceSinceWaitingForAuthor: {
  name: string;
  daysOfRuns: [day: number, pr: PullRequest][];
  labelsByDay: [day: number, labels: string[]][];
}[] = [
  {
    name: 'a quiet pull request that gets waiting-for-author in the first run is not stale in that run',
    daysOfRuns: [[0, QUIET_WITH_CONFLICT]],
    labelsByDay: [[0, ['waiting-for-author']]],
  },
  {
    name: 'a quiet pull request gets stale in the run in which its plans have had waiting-for-author for idleNoticeDays',
    daysOfRuns: [
      [0, QUIET_WITH_CONFLICT],
      [13, QUIET_WITH_CONFLICT],
      [14, QUIET_WITH_CONFLICT],
    ],
    labelsByDay: [
      [0, ['waiting-for-author']],
      [14, ['stale', 'waiting-for-author']],
    ],
  },
  {
    name: 'waiting-for-author that is dropped and planned again counts from the run that planned it again',
    daysOfRuns: [
      [0, QUIET_WITH_CONFLICT],
      [10, QUIET_WITHOUT_CONFLICT],
      [11, QUIET_WITH_CONFLICT],
      [24, QUIET_WITH_CONFLICT],
      [25, QUIET_WITH_CONFLICT],
    ],
    labelsByDay: [
      [0, ['waiting-for-author']],
      [10, []],
      [11, ['waiting-for-author']],
      [25, ['stale', 'waiting-for-author']],
    ],
  },
  {
    name: 'a run that only keeps waiting-for-author does not restart its days',
    daysOfRuns: [
      [0, QUIET_WITH_CONFLICT],
      [10, { ...QUIET_WITH_CONFLICT, mergeable: 'UNKNOWN' }],
      [14, QUIET_WITH_CONFLICT],
    ],
    labelsByDay: [
      [0, ['waiting-for-author']],
      [14, ['stale', 'waiting-for-author']],
    ],
  },
  {
    name: 'a quiet pull request with failed checks under a changelog label is stale in the first run',
    daysOfRuns: [[0, RED_ROLLUP]],
    labelsByDay: [[0, ['stale']]],
  },
];

for (const { name, daysOfRuns, labelsByDay } of casesOfSilenceSinceWaitingForAuthor) {
  test(`in write mode, ${name}`, () => {
    const [history] = planHistoriesOf(
      daysOfRuns.map(([day, pr]) => entryOf(runAt(day), pr)),
      { flapHours: DEFAULT_FLAP_HOURS },
    );
    assert.deepEqual(
      history!.runsToPrint.map(({ observedAt, plan }) => [observedAt, plan.labels]),
      labelsByDay.map(([day, labels]) => [runAt(day), labels]),
    );
  });
}

test('the reports of the shadow runs plan no stale for a conflict, however long the pull request is quiet', () => {
  assert.deepEqual(
    [0, 14, 30].map((day) => entryOf(runAt(day), QUIET_WITH_CONFLICT).plan.labels),
    [['waiting-for-author'], ['waiting-for-author'], ['waiting-for-author']],
  );
});

// A pull request without an issue is blocked, and this one is not quiet,
// because its author pushed a day before the first run. Its plan therefore
// has a comment and no `stale` whatever its rollup is, and a conflict that
// GitHub computes again keeps `waiting-for-author`. Only the text of the
// comment follows the mergeable state and the rollup.
const WITHOUT_ISSUE: Partial<PullRequest> = {
  labels: ['changelog:bug-fix'],
  linkedIssues: [],
  body: '',
};
const WITHOUT_ISSUE_WITH_CONFLICT = pullRequest({ ...WITHOUT_ISSUE, mergeable: 'CONFLICTING' });
const WITHOUT_ISSUE_WITH_UNKNOWN_MERGEABLE_STATE = pullRequest({
  ...WITHOUT_ISSUE,
  mergeable: 'UNKNOWN',
});

const PUSHED_YESTERDAY_WITH_RED_ROLLUP = pullRequest({
  labels: ['changelog:bug-fix'],
  statusCheckRollup: 'FAILURE',
});
const PUSHED_YESTERDAY_WITH_RED_ROLLUP_AND_CONFLICT: PullRequest = {
  ...PUSHED_YESTERDAY_WITH_RED_ROLLUP,
  mergeable: 'CONFLICTING',
};
// The replay plans `stale` and `waiting-for-author` for this pull request in
// its first run, and it keeps `stale` while the checks run again. The report
// of a shadow run keeps no label, so it plans `waiting-for-author` without `stale` in that run.
const QUIET_WITH_RED_ROLLUP_AND_CONFLICT: PullRequest = { ...RED_ROLLUP, mergeable: 'CONFLICTING' };
// No maintainer has taken part in a pull request with these fields, and it
// has no `changelog:` label, so its author owes the issue.
const OWED_ISSUE_FIELDS: Partial<PullRequest> = { linkedIssues: [], body: '' };
const OWES_ISSUE = pullRequest(OWED_ISSUE_FIELDS);

const casesOfChanges: {
  name: string;
  entries: ReconcileReportEntry[];
  changes: ReplayedChange[];
  countOfRunsWithUnknownCommentText?: number;
}[] = [
  {
    name: 'a label that the plan gains is added with a new comment',
    entries: [entryOf(runAt(0), NOTHING_OWED), entryOf(runAt(0, 1), RED_ROLLUP)],
    changes: [
      { kind: 'add label', changedAt: runAt(0, 1), isPullRequestChanged: false },
      { kind: 'create comment', changedAt: runAt(0, 1), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a pull request that a push unblocks loses its label, and its comment is edited to the resolved text',
    entries: [entryOf(runAt(0), RED_ROLLUP), entryOf(runAt(0, 1), withNewHeadCommit(NOTHING_OWED))],
    changes: [
      { kind: 'remove label', changedAt: runAt(0, 1), isPullRequestChanged: true },
      { kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: true },
    ],
  },
  {
    name: 'the comment of a pull request whose rollup turns green is edited to the resolved text',
    entries: [entryOf(runAt(0), RED_ROLLUP), entryOf(runAt(0, 1), NOTHING_OWED)],
    changes: [
      { kind: 'remove label', changedAt: runAt(0, 1), isPullRequestChanged: false },
      { kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: false },
    ],
  },
  {
    name: 'the comment of a pull request whose checks run again is not edited to the resolved text',
    entries: [entryOf(runAt(0), RED_ROLLUP), entryOf(runAt(0, 1), PENDING_ROLLUP)],
    changes: [],
  },
  {
    name: 'a change after a comment is one of a changed pull request',
    entries: [entryOf(runAt(0), MAINTAINER_SPOKE_LAST), entryOf(runAt(0, 1), AUTHOR_REPLIED)],
    changes: [
      { kind: 'remove label', changedAt: runAt(0, 1), isPullRequestChanged: true },
      { kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: true },
    ],
  },
  {
    name: 'a push that leaves the problem gets a new comment',
    entries: [
      entryOf(runAt(0), WAITING_FOR_REPLY),
      entryOf(runAt(0, 1), withNewHeadCommit(WAITING_FOR_REPLY)),
      entryOf(runAt(0, 2), withNewHeadCommit(WAITING_FOR_REPLY)),
    ],
    changes: [{ kind: 'create comment', changedAt: runAt(0, 1), isPullRequestChanged: true }],
  },
  {
    name: 'a run edits the comment for a problem that returns on the same head commit',
    entries: [
      entryOf(runAt(0), PUSHED_YESTERDAY_WITH_RED_ROLLUP),
      entryOf(runAt(0, 1), { ...PUSHED_YESTERDAY_WITH_RED_ROLLUP, statusCheckRollup: 'SUCCESS' }),
      entryOf(runAt(0, 2), PUSHED_YESTERDAY_WITH_RED_ROLLUP),
    ],
    changes: [
      { kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: false },
      { kind: 'edit comment', changedAt: runAt(0, 2), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a conflict that appears on the head commit of the comment gets a new comment, and the next run changes nothing',
    entries: [
      entryOf(runAt(0), WAITING_FOR_REPLY),
      entryOf(runAt(0, 1), { ...WAITING_FOR_REPLY, mergeable: 'CONFLICTING' }),
      entryOf(runAt(0, 2), { ...WAITING_FOR_REPLY, mergeable: 'CONFLICTING' }),
    ],
    changes: [{ kind: 'create comment', changedAt: runAt(0, 1), isPullRequestChanged: false }],
  },
  {
    name: 'a conflict that returns on the head commit of a comment with the resolved text gets a new comment',
    entries: [
      entryOf(runAt(0), CONFLICT),
      entryOf(runAt(0, 1), NO_CONFLICT),
      entryOf(runAt(0, 2), CONFLICT),
    ],
    changes: [
      { kind: 'remove label', changedAt: runAt(0, 1), isPullRequestChanged: false },
      { kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: false },
      { kind: 'add label', changedAt: runAt(0, 2), isPullRequestChanged: false },
      { kind: 'create comment', changedAt: runAt(0, 2), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a label that the plan gains for a request of a maintainer on the head commit of the comment gets an edit',
    entries: [
      entryOf(runAt(0), PUSHED_YESTERDAY_WITH_RED_ROLLUP),
      entryOf(
        runAt(0, 1),
        withComment(PUSHED_YESTERDAY_WITH_RED_ROLLUP, 'maintainer', runAt(0, 0.5)),
      ),
    ],
    changes: [
      { kind: 'add label', changedAt: runAt(0, 1), isPullRequestChanged: true },
      { kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: true },
    ],
  },
  {
    name: 'a problem that appears after a push that left the pull request without a problem gets a new comment',
    entries: [
      entryOf(runAt(0), CONFLICT),
      entryOf(runAt(0, 1), withNewHeadCommit(NO_CONFLICT)),
      entryOf(runAt(0, 2), withNewHeadCommit(CONFLICT)),
    ],
    changes: [
      { kind: 'remove label', changedAt: runAt(0, 1), isPullRequestChanged: true },
      { kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: true },
      { kind: 'add label', changedAt: runAt(0, 2), isPullRequestChanged: false },
      { kind: 'create comment', changedAt: runAt(0, 2), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a comment whose text changes under the same labels is edited',
    entries: [
      entryOf(runAt(0), WAITING_FOR_REPLY),
      entryOf(runAt(0, 1), { ...WAITING_FOR_REPLY, statusCheckRollup: 'FAILURE' }),
    ],
    changes: [{ kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: false }],
  },
  {
    name: 'a closing posts a new comment, and no run changes the pull request after it',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(7), RED_ROLLUP),
      entryOf(runAt(8), NOTHING_OWED),
    ],
    changes: [
      { kind: 'create comment', changedAt: runAt(7), isPullRequestChanged: false },
      { kind: 'close', changedAt: runAt(7), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a text that alternates with an unknown mergeable state is not edited',
    entries: [
      entryOf(runAt(0), WITHOUT_ISSUE_WITH_CONFLICT),
      entryOf(runAt(0, 1), WITHOUT_ISSUE_WITH_UNKNOWN_MERGEABLE_STATE),
      entryOf(runAt(0, 2), WITHOUT_ISSUE_WITH_CONFLICT),
      entryOf(runAt(0, 3), WITHOUT_ISSUE_WITH_UNKNOWN_MERGEABLE_STATE),
      entryOf(runAt(0, 4), WITHOUT_ISSUE_WITH_CONFLICT),
    ],
    changes: [],
  },
  {
    name: 'an edit that waits for the mergeable state is made in the first run that knows it',
    entries: [
      entryOf(runAt(0), WITHOUT_ISSUE_WITH_CONFLICT),
      entryOf(runAt(0, 1), {
        ...WITHOUT_ISSUE_WITH_UNKNOWN_MERGEABLE_STATE,
        statusCheckRollup: 'FAILURE',
      }),
      entryOf(runAt(0, 2), { ...WITHOUT_ISSUE_WITH_CONFLICT, statusCheckRollup: 'FAILURE' }),
    ],
    changes: [{ kind: 'edit comment', changedAt: runAt(0, 2), isPullRequestChanged: false }],
  },
  {
    name: 'a run whose report closes for a label of a replaced action has an unknown text of the comment',
    entries: [
      entryOf(runAt(0), withStaleLabel(RED_ROLLUP, daysAgo(6.5))),
      entryOf(runAt(1), withStaleLabel(RED_ROLLUP, daysAgo(6.5))),
    ],
    changes: [],
    countOfRunsWithUnknownCommentText: 1,
  },
  {
    name: 'an edit of a comment that was created with an unknown text cannot be counted',
    entries: [
      entryOf(runAt(0), withStaleLabel(RED_ROLLUP, daysAgo(8))),
      entryOf(runAt(0, 1), RED_ROLLUP),
    ],
    changes: [],
    countOfRunsWithUnknownCommentText: 1,
  },
  {
    name: 'after an edit to an unknown text, the next run cannot be counted either',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(0, 1), withStaleLabel(RED_ROLLUP, daysAgo(8))),
      entryOf(runAt(0, 2), RED_ROLLUP),
    ],
    changes: [],
    countOfRunsWithUnknownCommentText: 2,
  },
  {
    name: 'labels without a notice period that the plan gains beside a comment with an unknown text get an edit, which cannot be counted',
    entries: [
      entryOf(runAt(0), withStaleLabel(RED_ROLLUP, daysAgo(8))),
      entryOf(runAt(0, 1), RED_ROLLUP, OLDER_PULL_REQUEST_OF_ISSUE),
    ],
    changes: [
      { kind: 'add label', changedAt: runAt(0, 1), isPullRequestChanged: false },
      { kind: 'add label', changedAt: runAt(0, 1), isPullRequestChanged: false },
    ],
    countOfRunsWithUnknownCommentText: 1,
  },
  {
    name: 'a conflict beside a comment with an unknown text gets a new comment, which is counted',
    entries: [
      entryOf(runAt(0), withStaleLabel(RED_ROLLUP, daysAgo(8))),
      entryOf(runAt(0, 1), { ...RED_ROLLUP, mergeable: 'CONFLICTING' }),
    ],
    changes: [
      { kind: 'add label', changedAt: runAt(0, 1), isPullRequestChanged: false },
      { kind: 'create comment', changedAt: runAt(0, 1), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a push beside a comment with an unknown text gets a new comment, which is counted',
    entries: [
      entryOf(runAt(0), withStaleLabel(RED_ROLLUP, daysAgo(8))),
      entryOf(runAt(0, 1), withNewHeadCommit(RED_ROLLUP)),
    ],
    changes: [{ kind: 'create comment', changedAt: runAt(0, 1), isPullRequestChanged: true }],
  },
  {
    name: 'an edit of a comment that was created while the replay kept a label cannot be counted',
    entries: [
      entryOf(runAt(0), QUIET_WITH_RED_ROLLUP_AND_CONFLICT),
      entryOf(
        runAt(0, 1),
        withNewHeadCommit({ ...QUIET_WITH_RED_ROLLUP_AND_CONFLICT, statusCheckRollup: 'PENDING' }),
      ),
      entryOf(runAt(0, 2), withNewHeadCommit(QUIET_WITH_RED_ROLLUP_AND_CONFLICT)),
    ],
    changes: [{ kind: 'create comment', changedAt: runAt(0, 1), isPullRequestChanged: true }],
    countOfRunsWithUnknownCommentText: 1,
  },
  {
    name: 'a run that adds stale while the mergeable state is unknown posts no comment, and the first run that knows the state posts one',
    entries: [
      entryOf(runAt(0), PUSHED_YESTERDAY_WITH_RED_ROLLUP_AND_CONFLICT),
      entryOf(runAt(20), {
        ...PUSHED_YESTERDAY_WITH_RED_ROLLUP_AND_CONFLICT,
        mergeable: 'UNKNOWN',
      }),
      entryOf(runAt(20, 1), PUSHED_YESTERDAY_WITH_RED_ROLLUP_AND_CONFLICT),
      entryOf(runAt(20, 2), PUSHED_YESTERDAY_WITH_RED_ROLLUP_AND_CONFLICT),
    ],
    changes: [
      { kind: 'add label', changedAt: runAt(20), isPullRequestChanged: false },
      { kind: 'create comment', changedAt: runAt(20, 1), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a comment that a run posted 30 seconds before stale is no notice of stale, so the first run that knows the mergeable state posts a new comment',
    entries: [
      entryOf(runAt(13, -30 / 3600), PUSHED_YESTERDAY_WITH_RED_ROLLUP),
      entryOf(runAt(13), { ...PUSHED_YESTERDAY_WITH_RED_ROLLUP, mergeable: 'UNKNOWN' }),
      entryOf(runAt(13, 10 / 3600), PUSHED_YESTERDAY_WITH_RED_ROLLUP),
      entryOf(runAt(13, 20 / 3600), PUSHED_YESTERDAY_WITH_RED_ROLLUP),
    ],
    changes: [
      { kind: 'add label', changedAt: runAt(13), isPullRequestChanged: false },
      { kind: 'create comment', changedAt: runAt(13, 10 / 3600), isPullRequestChanged: false },
    ],
  },
  {
    name: 'stale that leaves the plan takes its name out of the comment by an edit, so stale that returns gets a new comment once',
    entries: [
      entryOf(runAt(0), RED_ROLLUP),
      entryOf(runAt(1), withComment(RED_ROLLUP, 'contributor', runAt(0, 12))),
      entryOf(runAt(16), withComment(RED_ROLLUP, 'contributor', runAt(0, 12))),
      entryOf(runAt(16, 1), withComment(RED_ROLLUP, 'contributor', runAt(0, 12))),
    ],
    changes: [
      { kind: 'remove label', changedAt: runAt(1), isPullRequestChanged: true },
      { kind: 'edit comment', changedAt: runAt(1), isPullRequestChanged: true },
      { kind: 'add label', changedAt: runAt(16), isPullRequestChanged: false },
      { kind: 'create comment', changedAt: runAt(16), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a push gets no comment while the mergeable state is unknown, and one new comment in the first run that knows the state',
    entries: [
      entryOf(runAt(0), OWES_ISSUE),
      entryOf(runAt(0, 1), withNewHeadCommit({ ...OWES_ISSUE, mergeable: 'UNKNOWN' })),
      entryOf(runAt(0, 2), withNewHeadCommit({ ...OWES_ISSUE, mergeable: 'CONFLICTING' })),
      entryOf(runAt(0, 3), withNewHeadCommit({ ...OWES_ISSUE, mergeable: 'CONFLICTING' })),
    ],
    changes: [{ kind: 'create comment', changedAt: runAt(0, 2), isPullRequestChanged: false }],
  },
  {
    name: 'a push that leaves an owed issue gets one new comment, and the next run changes nothing',
    entries: [
      entryOf(runAt(0), OWES_ISSUE),
      entryOf(runAt(0, 1), withNewHeadCommit(OWES_ISSUE)),
      entryOf(runAt(0, 2), withNewHeadCommit(OWES_ISSUE)),
    ],
    changes: [{ kind: 'create comment', changedAt: runAt(0, 1), isPullRequestChanged: true }],
  },
  {
    name: 'an issue that the author comes to owe on an unchanged head commit gets a new comment once',
    entries: [
      entryOf(runAt(0), CONFLICT),
      entryOf(runAt(0, 1), { ...CONFLICT, ...OWED_ISSUE_FIELDS }),
      entryOf(runAt(0, 2), { ...CONFLICT, ...OWED_ISSUE_FIELDS }),
    ],
    changes: [
      { kind: 'add label', changedAt: runAt(0, 1), isPullRequestChanged: false },
      { kind: 'create comment', changedAt: runAt(0, 1), isPullRequestChanged: false },
    ],
  },
  {
    name: 'a reply that the author comes to owe on an unchanged head commit gets an edit',
    entries: [
      entryOf(runAt(0), CONFLICT),
      entryOf(runAt(0, 1), withComment(CONFLICT, 'maintainer', runAt(0, 0.5))),
    ],
    changes: [{ kind: 'edit comment', changedAt: runAt(0, 1), isPullRequestChanged: true }],
  },
];

for (const { name, entries, changes, countOfRunsWithUnknownCommentText = 0 } of casesOfChanges) {
  test(`in write mode, ${name}`, () => {
    const [history] = planHistoriesOf(entries, { flapHours: DEFAULT_FLAP_HOURS });
    assert.deepEqual(history!.changes, changes);
    assert.equal(history!.countOfRunsWithUnknownCommentText, countOfRunsWithUnknownCommentText);
  });
}

// The reports of the next two states plan the same two labels, so the
// replay knows the text of each comment. The conflict is in the text only.
const WAITING_FOR_REPLY_WITH_CONFLICT: PullRequest = {
  ...WAITING_FOR_REPLY,
  mergeable: 'CONFLICTING',
};
const WAITING_FOR_REPLY_WITH_UNKNOWN_MERGEABLE_STATE: PullRequest = {
  ...WAITING_FOR_REPLY,
  mergeable: 'UNKNOWN',
};

const casesOfWithheldEdits: {
  name: string;
  entries: ReconcileReportEntry[];
  findings: Finding[];
  runsToPrint: string[];
}[] = [
  {
    name: 'a text that alternates with an unknown mergeable state is no change',
    entries: [
      entryOf(runAt(0), WAITING_FOR_REPLY_WITH_CONFLICT),
      entryOf(runAt(0, 1), WAITING_FOR_REPLY_WITH_UNKNOWN_MERGEABLE_STATE),
      entryOf(runAt(0, 2), WAITING_FOR_REPLY_WITH_CONFLICT),
    ],
    findings: [],
    runsToPrint: [runAt(0)],
  },
  {
    name: 'an edit that a run withholds is a finding at the first later run that makes it',
    entries: [
      entryOf(runAt(0), WAITING_FOR_REPLY_WITH_CONFLICT),
      entryOf(runAt(0, 1), {
        ...WAITING_FOR_REPLY_WITH_UNKNOWN_MERGEABLE_STATE,
        statusCheckRollup: 'FAILURE',
      }),
      entryOf(runAt(0, 2), { ...WAITING_FOR_REPLY_WITH_CONFLICT, statusCheckRollup: 'FAILURE' }),
    ],
    findings: [{ kind: 'unexplained change', changedAt: runAt(0, 2) }],
    runsToPrint: [runAt(0), runAt(0, 2)],
  },
];

for (const { name, entries, findings, runsToPrint } of casesOfWithheldEdits) {
  test(`what a run leaves on the pull request: ${name}`, () => {
    const [history] = planHistoriesOf(entries, { flapHours: DEFAULT_FLAP_HOURS });
    assert.deepEqual(history!.findings, findings);
    assert.deepEqual(
      history!.runsToPrint.map(({ observedAt }) => observedAt),
      runsToPrint,
    );
  });
}

test('the line of a run that drops a label and withholds the edit of the comment has no other text', () => {
  const entries = [
    entryOf(runAt(0), { ...WAITING_FOR_REPLY_WITH_CONFLICT, linkedIssues: [], body: '' }),
    entryOf(runAt(0, 1), WAITING_FOR_REPLY_WITH_UNKNOWN_MERGEABLE_STATE),
    entryOf(runAt(0, 2), WAITING_FOR_REPLY_WITH_CONFLICT),
  ];

  const report = renderPlanHistoryMarkdown(
    planHistoriesOf(entries, { flapHours: DEFAULT_FLAP_HOURS }),
  );

  assert.ok(
    report.includes(
      [
        `- ${runAt(0)}: labels \`missing-issue\`, \`waiting-for-author\`; a comment`,
        `- ${runAt(0, 1)}: labels \`waiting-for-author\`; a comment`,
        `- ${runAt(0, 2)}: labels \`waiting-for-author\`; a comment with another text`,
        '',
      ].join('\n'),
    ),
    report,
  );
});

test('the line below a run that plans no comment and edits the comment to the resolved text has no other text', () => {
  const entries = [
    entryOf(runAt(0), RED_ROLLUP),
    entryOf(runAt(0, 1), NOTHING_OWED),
    entryOf(runAt(0, 2), RED_ROLLUP),
  ];

  const report = renderPlanHistoryMarkdown(
    planHistoriesOf(entries, { flapHours: DEFAULT_FLAP_HOURS }),
  );

  assert.ok(
    report.includes(
      [
        `- ${runAt(0)}: labels \`stale\`; a comment`,
        `- ${runAt(0, 1)}: labels none; no comment`,
        `- ${runAt(0, 2)}: labels \`stale\`; a new comment`,
        '',
      ].join('\n'),
    ),
    report,
  );
});

test('a run that posts a new comment with the same text and labels after a push is printed', () => {
  const entries = [
    entryOf(runAt(0), WAITING_FOR_REPLY),
    entryOf(runAt(0, 1), withNewHeadCommit(WAITING_FOR_REPLY)),
    entryOf(runAt(0, 2), withNewHeadCommit(WAITING_FOR_REPLY)),
  ];

  const histories = planHistoriesOf(entries, { flapHours: DEFAULT_FLAP_HOURS });
  const report = renderPlanHistoryMarkdown(histories);

  assert.deepEqual(
    histories[0]!.runsToPrint.map(({ observedAt }) => observedAt),
    [runAt(0), runAt(0, 1)],
  );
  assert.ok(
    report.includes(
      [
        '## example/repo#1',
        '',
        `- ${runAt(0)}: labels \`waiting-for-author\`; a comment`,
        `- ${runAt(0, 1)}: labels \`waiting-for-author\`; a new comment`,
        '',
      ].join('\n'),
    ),
    report,
  );
});

test('a run that posts a new comment for a conflict on the head commit of the comment is printed, and the next run is not', () => {
  const entries = [
    entryOf(runAt(0), WAITING_FOR_REPLY),
    entryOf(runAt(0, 1), WAITING_FOR_REPLY_WITH_CONFLICT),
    entryOf(runAt(0, 2), WAITING_FOR_REPLY_WITH_CONFLICT),
  ];

  const report = renderPlanHistoryMarkdown(
    planHistoriesOf(entries, { flapHours: DEFAULT_FLAP_HOURS }),
  );

  assert.ok(
    report.includes(
      [
        '## example/repo#1',
        '',
        `- ${runAt(0)}: labels \`waiting-for-author\`; a comment`,
        `- ${runAt(0, 1)}: labels \`waiting-for-author\`; a new comment with another text`,
        '',
      ].join('\n'),
    ),
    report,
  );
});

test('the findings follow the rule set that plan-history is given', () => {
  const entries = [entryOf(runAt(0), RED_ROLLUP), entryOf(runAt(7), RED_ROLLUP)];
  const ruleSetWithoutClosingUnderChangelogLabel = loadRuleSet({
    ...ruleSet,
    rules: [
      ...ruleSet.rules,
      {
        conclusion: { kind: 'output', name: OutputName.Close },
        premises: ['has_changelog_label'],
        isVeto: true,
      },
    ],
  });

  assert.deepEqual(findingsOf(entries, { flapHours: DEFAULT_FLAP_HOURS }), [
    { kind: 'closing due', label: 'stale', plannedSince: runAt(0), dueAt: runAt(7) },
  ]);
  assert.deepEqual(
    findingsOf(
      entries,
      { flapHours: DEFAULT_FLAP_HOURS },
      ruleSetWithoutClosingUnderChangelogLabel,
    ),
    [],
  );
});

test('a conflict gets an edit in the replay of a rule set in which no fact is announced only by the comment', () => {
  const entries = [
    entryOf(runAt(0), WAITING_FOR_REPLY),
    entryOf(runAt(0, 1), WAITING_FOR_REPLY_WITH_CONFLICT),
  ];
  const ruleSetWithoutFactsAnnouncedOnlyByComment = loadRuleSet({
    ...ruleSet,
    namesOfFactsAnnouncedOnlyByComment: [],
  });
  const changeKindsOf = (histories: ReturnType<typeof planHistoriesOf>): string[] =>
    histories.flatMap(({ changes }) => changes.map(({ kind }) => kind));

  assert.deepEqual(changeKindsOf(planHistoriesOf(entries, { flapHours: DEFAULT_FLAP_HOURS })), [
    'create comment',
  ]);
  assert.deepEqual(
    changeKindsOf(
      planHistoriesOf(
        entries,
        { flapHours: DEFAULT_FLAP_HOURS },
        ruleSetWithoutFactsAnnouncedOnlyByComment,
      ),
    ),
    ['edit comment'],
  );
});

test('a label age is old after the days that its fact declares', () => {
  const entries = [entryOf(runAt(0), RED_ROLLUP), entryOf(runAt(3), RED_ROLLUP)];
  const ruleSetWithLabelAgeOfThreeDays = loadRuleSet({
    ...ruleSet,
    baseFacts: ruleSet.baseFacts.map((baseFact) =>
      baseFact.ageOf.length > 0
        ? new BaseFact(
            baseFact.name,
            baseFact.predicate,
            baseFact.changedBy,
            baseFact.description,
            baseFact.ageOf,
            undefined,
            () => 3,
          )
        : baseFact,
    ),
  });

  assert.deepEqual(findingsOf(entries, { flapHours: DEFAULT_FLAP_HOURS }), []);
  assert.deepEqual(
    findingsOf(entries, { flapHours: DEFAULT_FLAP_HOURS }, ruleSetWithLabelAgeOfThreeDays),
    [{ kind: 'closing due', label: 'stale', plannedSince: runAt(0), dueAt: runAt(3) }],
  );
});

test('a closing for a reason that reads no label age is a finding, and a line of the report, without a label', () => {
  const entries = [
    entryOf(runAt(0), NO_CONFLICT),
    entryOf(runAt(0, 1), NO_CONFLICT, OLDER_PULL_REQUEST_OF_ISSUE),
  ];
  const ruleSetThatClosesDuplicate = loadRuleSet({
    ...ruleSet,
    rules: [
      ...ruleSet.rules,
      {
        conclusion: { kind: 'output', name: OutputName.Close },
        premises: ['is_duplicate'],
        isVeto: false,
      },
    ],
  });

  assert.deepEqual(
    findingsOf(entries, { flapHours: DEFAULT_FLAP_HOURS }, ruleSetThatClosesDuplicate),
    [
      { kind: 'unexplained change', changedAt: runAt(0, 1) },
      { kind: 'closing due', dueAt: runAt(0, 1) },
    ],
  );
  const report = renderPlanHistoryMarkdown(
    planHistoriesOf(entries, { flapHours: DEFAULT_FLAP_HOURS }, ruleSetThatClosesDuplicate),
  );
  assert.ok(
    report.includes(
      `\n- A run in write mode would have closed the pull request at ${runAt(0, 1)}.\n`,
    ),
    report,
  );
});

test('the histories are in the order of the repositories and the numbers, and their entries in the order of the runs', () => {
  const entryOfPullRequest = (
    repo: string,
    number: number,
    hours: number,
  ): ReconcileReportEntry => ({
    ...entryOf(runAt(0, hours), NOTHING_OWED),
    repo,
    number,
  });

  const histories = planHistoriesOf(
    [
      entryOfPullRequest('example/b', 2, 2),
      entryOfPullRequest('example/a', 10, 1),
      entryOfPullRequest('example/b', 2, 0),
      entryOfPullRequest('example/a', 9, 2),
      entryOfPullRequest('example/a', 10, 0),
      entryOfPullRequest('example/a', 9, 1),
      entryOfPullRequest('example/b', 2, 1),
    ],
    { flapHours: DEFAULT_FLAP_HOURS },
  );

  assert.deepEqual(
    histories.map(({ entries }) =>
      entries.map(({ repo, number, observedAt }) => `${repo}#${number} ${observedAt}`),
    ),
    [
      [`example/a#9 ${runAt(0, 1)}`, `example/a#9 ${runAt(0, 2)}`],
      [`example/a#10 ${runAt(0)}`, `example/a#10 ${runAt(0, 1)}`],
      [`example/b#2 ${runAt(0)}`, `example/b#2 ${runAt(0, 1)}`, `example/b#2 ${runAt(0, 2)}`],
    ],
  );
});

function planHistory(...args: string[]): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(new URL('./index.ts', import.meta.url)),
      'plan-history',
      ...args,
    ],
    { encoding: 'utf8' },
  );
}

function temporaryDirectory(t: { after: (cleanUp: () => void) => void }): string {
  const directory = mkdtempSync(join(tmpdir(), 'plan-history-'));
  t.after(() => rmSync(directory, { recursive: true }));
  return directory;
}

const SPOKE_AGAIN_IN_HOUR_2 = withComment(AUTHOR_REPLIED, 'maintainer', runAt(0, 1.5));
const SPOKE_AGAIN_IN_HOUR_6 = withComment(AUTHOR_REPLIED, 'maintainer', runAt(0, 5.5));
const WAITING_FOR_REPLY_WITH_RED_ROLLUP: PullRequest = {
  ...WAITING_FOR_REPLY,
  statusCheckRollup: 'FAILURE',
};

// The five runs of the snapshot test and, for each of its eight pull
// requests, the state of the pull request in each run.
const RUNS_OF_SNAPSHOT = [runAt(0), runAt(0, 1), runAt(0, 2), runAt(0, 6), runAt(7)];
const PULL_REQUESTS_OF_SNAPSHOT: { states: PullRequest[]; options?: EntryOptions[] }[] = [
  // 1: the plan never changes.
  { states: [NOTHING_OWED, NOTHING_OWED, NOTHING_OWED, NOTHING_OWED, NOTHING_OWED] },
  // 2: `waiting-for-author` flaps within an hour.
  {
    states: [
      MAINTAINER_SPOKE_LAST,
      AUTHOR_REPLIED,
      SPOKE_AGAIN_IN_HOUR_2,
      SPOKE_AGAIN_IN_HOUR_2,
      SPOKE_AGAIN_IN_HOUR_2,
    ],
  },
  // 3: `waiting-for-author` comes back after five hours, which is more
  // than the `--flap-hours` of the test.
  {
    states: [
      MAINTAINER_SPOKE_LAST,
      AUTHOR_REPLIED,
      AUTHOR_REPLIED,
      SPOKE_AGAIN_IN_HOUR_6,
      SPOKE_AGAIN_IN_HOUR_6,
    ],
  },
  // 4: a run with a pending rollup keeps `stale`, and the closing is due on
  // day 7.
  { states: [RED_ROLLUP, PENDING_ROLLUP, RED_ROLLUP, RED_ROLLUP, RED_ROLLUP] },
  // 5: the run of day 7 only keeps `stale`.
  { states: [RED_ROLLUP, RED_ROLLUP, RED_ROLLUP, RED_ROLLUP, PENDING_ROLLUP] },
  // 6: the plan gains labels while the rollup is pending.
  {
    states: [PENDING_ROLLUP, PENDING_ROLLUP, PENDING_ROLLUP, PENDING_ROLLUP, PENDING_ROLLUP],
    options: [
      {},
      OLDER_PULL_REQUEST_OF_ISSUE,
      OLDER_PULL_REQUEST_OF_ISSUE,
      OLDER_PULL_REQUEST_OF_ISSUE,
      OLDER_PULL_REQUEST_OF_ISSUE,
    ],
  },
  // 7: `stale` is gone after the run that kept it and is planned again.
  { states: [RED_ROLLUP, PENDING_ROLLUP, NOTHING_OWED, RED_ROLLUP, RED_ROLLUP] },
  // 8: the rollup turns red, which changes only the text of the comment.
  {
    states: [
      WAITING_FOR_REPLY,
      WAITING_FOR_REPLY,
      WAITING_FOR_REPLY_WITH_RED_ROLLUP,
      WAITING_FOR_REPLY_WITH_RED_ROLLUP,
      WAITING_FOR_REPLY_WITH_RED_ROLLUP,
    ],
  },
];

// The test writes the reports of the runs from reconciliations, so that
// their base facts are the ones that the rules give today. After an
// intended change of the output, regenerate `history.md`:
//
//   UPDATE_PLAN_HISTORY=1 pnpm exec tsx --test cli/src/plan-history.test.ts
test('plan-history prints the runs with changes and the findings of the kept reports', (t) => {
  const directory = temporaryDirectory(t);
  RUNS_OF_SNAPSHOT.forEach((observedAt, run) => {
    const entries = PULL_REQUESTS_OF_SNAPSHOT.map(({ states, options }, index) =>
      entryOf(observedAt, { ...states[run]!, number: index + 1 }, options?.[run]),
    );
    mkdirSync(join(directory, `run-${run}`));
    writeFileSync(join(directory, `run-${run}`, 'plan.json'), JSON.stringify(entries));
  });

  const run = planHistory(directory, '--flap-hours', '2');

  assert.equal(run.status, 0, run.stderr);
  if (process.env.UPDATE_PLAN_HISTORY) writeFileSync(HISTORY_SNAPSHOT_PATH, run.stdout);
  assert.equal(run.stdout, readFileSync(HISTORY_SNAPSHOT_PATH, 'utf8'));
});

const ENTRY_WITHOUT_ONE_BASE_FACT = entryOf(runAt(0), RED_ROLLUP);
delete ENTRY_WITHOUT_ONE_BASE_FACT.baseFacts.is_duplicate;

const refusedEntries: { name: string; entry: Partial<ReconcileReportEntry>; error: RegExp }[] = [
  {
    name: 'none of the fields of a run',
    entry: { repo: 'example/repo', number: 1 },
    error: /plan\.json is not a JSON report of `reconcile`: an entry has no `observedAt`\.\n$/,
  },
  {
    name: 'no ages',
    entry: { ...entryOf(runAt(0), RED_ROLLUP), ages: undefined },
    error: /plan\.json is not a JSON report of `reconcile`: an entry has no `ages`\.\n$/,
  },
  {
    name: 'ages without the age that a label age reads',
    entry: { ...entryOf(runAt(0), RED_ROLLUP), ages: {} as PolicyAges },
    error:
      /plan\.json is a report of another rule set: the label age waiting_for_author_label_old has no finite number of days in the ages \{\}\.\n$/,
  },
  {
    name: 'no baseFacts, as a report of an older version has it',
    entry: { ...entryOf(runAt(0), RED_ROLLUP), baseFacts: undefined },
    error: /plan\.json is not a JSON report of `reconcile`: an entry has no `baseFacts`\.\n$/,
  },
  {
    name: 'baseFacts without a base fact of the rule set',
    entry: ENTRY_WITHOUT_ONE_BASE_FACT,
    error:
      /plan\.json is a report of another rule set: the `baseFacts` of an entry have no `is_duplicate`\.\n$/,
  },
];

for (const { name, entry: refusedEntry, error } of refusedEntries) {
  test(`plan-history refuses a JSON file whose entry has ${name}`, (t) => {
    const directory = temporaryDirectory(t);
    writeFileSync(join(directory, 'plan.json'), JSON.stringify([refusedEntry]));

    const run = planHistory(directory);

    assert.notEqual(run.status, 0);
    assert.match(run.stderr, error);
  });
}

test('plan-history names a file that is not valid JSON', (t) => {
  const directory = temporaryDirectory(t);
  writeFileSync(join(directory, 'plan.json'), '[{');

  const run = planHistory(directory);

  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /plan\.json is not valid JSON/);
});

test('plan-history without a directory prints the usage on stderr and exits with 2', () => {
  const run = planHistory();
  const runWithHelp = planHistory('--help');

  assert.equal(run.status, 2);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^plan-history needs a directory of JSON reports\.\nUsage: /);
  assert.equal(runWithHelp.status, 0);
  assert.match(runWithHelp.stdout, /^Usage: /);
});

test('plan-history says that a directory is missing or holds no report', (t) => {
  const directory = temporaryDirectory(t);

  const runOnMissingDirectory = planHistory(join(directory, 'plans'));
  const runOnEmptyDirectory = planHistory(directory);

  assert.notEqual(runOnMissingDirectory.status, 0);
  assert.match(
    runOnMissingDirectory.stderr,
    /plans cannot be read as a directory of JSON reports \(ENOENT\)\.\n$/,
  );
  assert.notEqual(runOnEmptyDirectory.status, 0);
  assert.match(runOnEmptyDirectory.stderr, /holds no JSON report\.\n$/);
});
