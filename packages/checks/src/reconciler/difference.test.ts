import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { LIFECYCLE_COMMENT_MARKER } from '../policy-comments.js';
import { ruleSet } from '../policy.js';
import { labelsWithNoticePeriodOf } from '../rules/evaluate.js';
import { DEFAULT_POLICY_AGES } from '../types.js';
import type { HeadCheckRun, OpenPullRequests, PolicyAges, PullRequest } from '../types.js';
import { changesOf, commentDecision } from './difference.js';
import type { Change } from './difference.js';
import { planOf, RESOLVED_COMMENT_TEXT } from './plan.js';
import type { Plan } from './plan.js';
import {
  afterPush,
  approvedIssue,
  carrying,
  carryingFor,
  daysAgo,
  HEAD_COMMIT_MARKER,
  NOW,
  pullRequest,
  PUSHED_COMMIT_MARKER,
  quietFor,
  unapprovedIssue,
} from './pull-request-fixture.js';

type Comment = PullRequest['comments'][number];

const APPEAL =
  'This comment is from the automated PR lifecycle check of this repository, which applies the [contributing guidelines](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md). If you think it is wrong, reply here or ask in the `#jaeger` channel on [Slack](https://www.jaegertracing.io/get-in-touch/).';

function reconcilerComment(id: string, days: number, body: string): Comment {
  return {
    id,
    author: 'github-actions',
    authorIsBot: true,
    createdAt: daysAgo(days),
    body,
    isMinimized: false,
  };
}

function plan(
  pr: PullRequest,
  others: PullRequest[] = [],
  ages: PolicyAges = DEFAULT_POLICY_AGES,
  mergedCounts?: Record<string, number>,
  now: Date = NOW,
): Plan {
  const openPullRequests: OpenPullRequests = {
    pullRequests: [pr, ...others],
    quotaExemptLogins: new Set(),
    collaborators: { 'example/repo': { maintainer: 'ADMIN' } },
    mergedCounts,
  };
  return planOf(pr, ruleSet.evaluate(pr, { now, openPullRequests, ages }), ages);
}

function print(change: Change): string {
  if (change.kind === 'add label' || change.kind === 'remove label') {
    return `${change.kind} ${change.label}`;
  }
  if (change.kind === 'edit comment' || change.kind === 'minimize comment') {
    return `${change.kind} ${change.id}`;
  }
  return change.kind;
}

// The changes of a pull request, with the text of a comment left out.
function changes(
  pr: PullRequest,
  others: PullRequest[] = [],
  mergedCounts?: Record<string, number>,
): string[] {
  return changesOf(pr, plan(pr, others, DEFAULT_POLICY_AGES, mergedCounts)).map(print);
}

const withoutIssue = { linkedIssues: [], body: '' };
// A pull request without an issue that the reconciler closes: nobody has
// acted on it for 30 days, and it has carried `waiting-for-author` for 22
// days and `stale` for 8 days.
const expiredWithoutIssue = {
  ...withoutIssue,
  ...quietFor(30),
  ...carryingFor({ 'missing-issue': 22, stale: 8, 'waiting-for-author': 22 }),
};
const EARLIER_NOTICE = `${LIFECYCLE_COMMENT_MARKER}\nAn earlier notice.\n${HEAD_COMMIT_MARKER}`;
const OWED_ISSUE_MARKER = '<!-- jaeger-pr-lifecycle-announces: author_owes_issue -->';
const STALE_MARKER = '<!-- jaeger-pr-lifecycle-announces: label:stale -->';
const EARLIER_NOTICE_OF_OWED_ISSUE = `${EARLIER_NOTICE}\n${OWED_ISSUE_MARKER}`;
const RESOLVED_NOTICE = `${RESOLVED_COMMENT_TEXT}\n${HEAD_COMMIT_MARKER}`;
const NOTICE_OF_REPLACED_ACTION = '<!-- jaeger-pr-linked-issue -->\nThis PR links no issue.';
const NOTICE_OF_ACTIONS_STALE = 'This pull request has been automatically marked as stale.';

// The body of the comment that a run posts for `pr` on the head commit of
// `pullRequest()`.
function noticeOf(pr: PullRequest): string {
  return `${plan(pr).comment}\n${HEAD_COMMIT_MARKER}`;
}

test('a pull request that meets every policy has no change', () => {
  assert.deepEqual(changes(pullRequest()), []);
});

test('a pull request without an issue gets its labels and a new comment', () => {
  const pr = pullRequest(withoutIssue);
  assert.deepEqual(changes(pr), [
    'add label missing-issue',
    'add label waiting-for-author',
    'create comment',
  ]);
  assert.equal(
    plan(pr).comment,
    [
      LIFECYCLE_COMMENT_MARKER,
      '@contributor, this pull request needs attention.',
      '',
      '- This pull request must link an open issue that is labelled `help wanted`: no issue is linked. Write `Fixes #123` in the description if this pull request completes the issue, or `Part of #123` if it delivers one part of it. See the [linked issue policy](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md#link-each-pull-request-to-an-issue).',
      '',
      'If nobody comments, reviews or pushes for 14 days after this pull request got `waiting-for-author`, it is labelled `stale`, and it is closed 7 days after that. A maintainer can waive the issue requirement with the `no-issue-needed` label.',
      '',
      APPEAL,
      OWED_ISSUE_MARKER,
    ].join('\n'),
  );
});

test('the first comment of a pull request without an issue states the ages of the config', () => {
  const comment = plan(pullRequest(withoutIssue), [], {
    ...DEFAULT_POLICY_AGES,
    idleNoticeDays: 30,
    idleCloseDays: 20,
  }).comment!;
  assert.match(
    comment,
    /for 30 days after this pull request got `waiting-for-author`, it is labelled `stale`, and it is closed 20 days after that/,
  );
});

test('a comment states an age of one day in the singular', () => {
  const ages = { idleNoticeDays: 1, idleCloseDays: 1 };
  assert.match(
    plan(pullRequest(withoutIssue), [], ages).comment!,
    /for 1 day after this pull request got `waiting-for-author`, it is labelled `stale`, and it is closed 1 day after that/,
  );
  const idlePullRequest = pullRequest({
    ...withoutIssue,
    ...quietFor(1),
    ...carrying(1, 'waiting-for-author'),
  });
  const idleComment = plan(idlePullRequest, [], ages).comment!;
  assert.match(idleComment, /pushed to it for 1 day\./);
  assert.match(idleComment, /is closed 1 day after it was labelled `stale`/);
});

test('a pull request that is never closed is told of no closing', () => {
  const comment = plan(pullRequest({ ...withoutIssue, labels: ['do-not-expire'] })).comment!;
  assert.doesNotMatch(comment, /closed/);
});

test('a pull request that is blocked for another reason than its issue is told of no closing', () => {
  const older = pullRequest({ number: 1, linkedIssues: [approvedIssue] });
  const duplicate = pullRequest({ number: 2, linkedIssues: [approvedIssue] });
  assert.doesNotMatch(plan(duplicate, [older]).comment!, /closed/);
  assert.match(
    plan(duplicate, [older]).comment!,
    /- An older open pull request \(#1\) closes the same issue, and one pull request per issue is reviewed\./,
  );
  const thirdOfSameIssue = pullRequest({ number: 3, linkedIssues: [approvedIssue] });
  assert.match(
    plan(thirdOfSameIssue, [older, duplicate]).comment!,
    /- Older open pull requests \(#1, #2\) close the same issue, and one pull request per issue is reviewed\./,
  );
});

test('an issue that no maintainer approved gets the other flag label', () => {
  const pr = pullRequest({ linkedIssues: [unapprovedIssue] });
  assert.deepEqual(changes(pr).slice(0, 1), ['add label unapproved-issue']);
  assert.match(plan(pr).comment!, /#101 is not labelled `help wanted`/);
});

test('a flag label is swapped by adding before removing, without a new comment', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'unapproved-issue', 'waiting-for-author'),
  });
  const told = { ...pr, comments: [reconcilerComment('c1', 3, noticeOf(pr))] };
  assert.deepEqual(changes(told), ['add label missing-issue', 'remove label unapproved-issue']);
});

test('a label of the reconciler that a person applied by hand is removed', () => {
  assert.deepEqual(changes(pullRequest(carrying(3, 'duplicate'))), ['remove label duplicate']);
});

test('a comment whose text changed is edited on an unchanged head commit', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const told = { ...pr, comments: [reconcilerComment('c1', 3, EARLIER_NOTICE_OF_OWED_ISSUE)] };
  assert.deepEqual(changes(told), ['edit comment c1']);
});

test('the stale notice that a replaced action posted a second before its label is edited once and gets the commit marker', () => {
  const labelledAt = new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000);
  const pr = pullRequest({
    ...quietAfterMaintainerSpoke,
    labels: ['stale', 'waiting-for-author'],
    labelEvents: [
      { label: 'stale', event: 'labeled', at: labelledAt.toISOString() },
      { label: 'waiting-for-author', event: 'labeled', at: daysAgo(15) },
    ],
  });
  const noticeOfReplacedAction: Comment = {
    ...reconcilerComment('c1', 3, NOTICE_OF_ACTIONS_STALE),
    createdAt: new Date(labelledAt.getTime() - 1000).toISOString(),
  };
  const told = { ...pr, comments: [...pr.comments, noticeOfReplacedAction] };
  const planned = changesOf(told, plan(told));
  assert.deepEqual(planned, [{ kind: 'edit comment', id: 'c1', body: noticeOf(told) }]);
  const edited = { ...noticeOfReplacedAction, body: noticeOf(told) };
  assert.deepEqual(changes({ ...pr, comments: [...pr.comments, edited] }), []);
});

test('a notice of a replaced action that is 2 days older than stale is no notice of it', () => {
  const pr = pullRequest({
    ...quietAfterMaintainerSpoke,
    ...carryingFor({ stale: 3, 'waiting-for-author': 15 }),
  });
  const noticeOf5DaysAgo = reconcilerComment('c1', 5, NOTICE_OF_ACTIONS_STALE);
  assert.deepEqual(changes({ ...pr, comments: [...pr.comments, noticeOf5DaysAgo] }), [
    'create comment',
    'minimize comment c1',
  ]);
});

test('a comment of the reconciler that is a second older than stale and does not name it is no notice of it', () => {
  const labelledAt = new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000);
  const pr = pullRequest({
    ...quietAfterMaintainerSpoke,
    labels: ['stale', 'waiting-for-author'],
    labelEvents: [
      { label: 'stale', event: 'labeled', at: labelledAt.toISOString() },
      { label: 'waiting-for-author', event: 'labeled', at: daysAgo(15) },
    ],
  });
  const noticeBeforeLabel: Comment = {
    ...reconcilerComment('c1', 3, EARLIER_NOTICE),
    createdAt: new Date(labelledAt.getTime() - 1000).toISOString(),
  };
  const told = { ...pr, comments: [...pr.comments, noticeBeforeLabel] };
  assert.deepEqual(changes(told), ['create comment', 'minimize comment c1']);
  const toldOfStale = {
    ...pr,
    comments: [...pr.comments, { ...noticeBeforeLabel, body: noticeOf(pr) }],
  };
  assert.deepEqual(changes(toldOfStale), []);
});

test('stale that the earlier notice does not name gets a new comment, and another label gets an edit', () => {
  const stalePullRequest = pullRequest({
    ...quietAfterMaintainerSpoke,
    ...carryingFor({ stale: 3, 'waiting-for-author': 15 }),
  });
  const pullRequestWithoutStale = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const noticeOf5DaysAgo = reconcilerComment('c1', 5, EARLIER_NOTICE_OF_OWED_ISSUE);
  assert.deepEqual(
    changes({
      ...stalePullRequest,
      comments: [...stalePullRequest.comments, noticeOf5DaysAgo],
    }),
    ['create comment', 'minimize comment c1'],
  );
  assert.deepEqual(changes({ ...pullRequestWithoutStale, comments: [noticeOf5DaysAgo] }), [
    'edit comment c1',
  ]);
});

test('a label that no event dates gets no second comment with the same text', () => {
  const pr = pullRequest({
    ...quietAfterMaintainerSpoke,
    labels: ['stale', 'waiting-for-author'],
    labelEvents: carrying(15, 'waiting-for-author').labelEvents,
  });
  assert.deepEqual(changes(pr), ['create comment']);
  const told = {
    ...pr,
    comments: [...pr.comments, reconcilerComment('c1', 1, noticeOf(pr))],
  };
  assert.deepEqual(changes(told), []);
});

test('stale that a person removed is applied again without a new comment, because the newest comment names it', () => {
  const pr = pullRequest({
    ...quietAfterMaintainerSpoke,
    labels: ['waiting-for-author'],
    labelEvents: [
      { label: 'waiting-for-author', event: 'labeled', at: daysAgo(15) },
      { label: 'stale', event: 'labeled', at: daysAgo(9) },
      { label: 'stale', event: 'unlabeled', at: daysAgo(1) },
    ],
  });
  const toldBeforeRemoval = {
    ...pr,
    comments: [...pr.comments, reconcilerComment('c1', 9, noticeOf(pr))],
  };
  assert.match(noticeOf(pr), /announces: label:stale/);
  assert.deepEqual(changes(toldBeforeRemoval), ['add label stale']);
});

test('a comment that a person minimized is edited to the resolved text, and a minimized closing comment counts as posted', () => {
  const minimizedNotice = { ...reconcilerComment('c1', 3, EARLIER_NOTICE), isMinimized: true };
  const resolved = pullRequest({ comments: [minimizedNotice] });
  assert.deepEqual(changes(resolved), ['edit comment c1']);

  const expired = pullRequest(expiredWithoutIssue);
  const minimizedClosing = {
    ...reconcilerComment('c2', 0, noticeOf(expired)),
    isMinimized: true,
  };
  assert.deepEqual(changes({ ...expired, comments: [minimizedClosing] }), ['close']);
});

test('a notice that a maintainer posted is no comment of the bot, so the run posts its own', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const toldByMaintainer = {
    ...pr,
    comments: [
      {
        id: 'c1',
        author: 'maintainer',
        authorIsBot: false,
        createdAt: daysAgo(3),
        body: '<!-- jaeger-pr-linked-issue -->\nThis PR links no approved issue.',
        isMinimized: false,
      },
    ],
  };
  assert.deepEqual(changes(toldByMaintainer), ['create comment']);
});

test('a pull request whose notice period has passed is closed with a new comment', () => {
  const pr = pullRequest(expiredWithoutIssue);
  const told = { ...pr, comments: [reconcilerComment('c1', 8, EARLIER_NOTICE)] };
  assert.deepEqual(changes(told), ['create comment', 'minimize comment c1', 'close']);
  // The comment that closes says so first and repeats no warning.
  assert.equal(
    plan(told).comment,
    [
      LIFECYCLE_COMMENT_MARKER,
      '@contributor, this pull request is closed, because its notice period has passed and the following still holds.',
      '',
      '- This pull request must link an open issue that is labelled `help wanted`: no issue is linked. Write `Fixes #123` in the description if this pull request completes the issue, or `Part of #123` if it delivers one part of it. See the [linked issue policy](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md#link-each-pull-request-to-an-issue).',
      '- No person has commented on this pull request or pushed to it for 14 days.',
      '',
      'It can be reopened once that has changed.',
      '',
      APPEAL,
      OWED_ISSUE_MARKER,
      STALE_MARKER,
    ].join('\n'),
  );
});

test('a run that stopped between the comment and the closing only closes', () => {
  const pr = pullRequest(expiredWithoutIssue);
  const told = { ...pr, comments: [reconcilerComment('c1', 0, noticeOf(pr))] };
  assert.deepEqual(changes(told), ['close']);
});

test('a closing comment counts as posted when a reason went away after it', () => {
  const pr = pullRequest({
    ...expiredWithoutIssue,
    ...carryingFor({ 'missing-issue': 22, stale: 8, duplicate: 8, 'waiting-for-author': 22 }),
  });
  const closingCommentWithDuplicate = plan(pr).comment!.replace(
    '\n\nIt can be reopened',
    '\n- Another pull request closes the same issue.\n\nIt can be reopened',
  );
  const told = { ...pr, comments: [reconcilerComment('c1', 0, closingCommentWithDuplicate)] };
  assert.deepEqual(changes(told), ['remove label duplicate', 'close']);
});

test('a pull request that is no longer blocked loses its labels, and its comment is edited to the resolved text', () => {
  const pr = pullRequest({
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
    comments: [reconcilerComment('c1', 3, EARLIER_NOTICE)],
  });
  const planned = changesOf(pr, plan(pr));
  assert.deepEqual(planned.map(print), [
    'remove label missing-issue',
    'remove label waiting-for-author',
    'edit comment c1',
  ]);
  assert.deepEqual(planned[2], { kind: 'edit comment', id: 'c1', body: RESOLVED_NOTICE });
});

test('a run that stopped after it posted its comment only minimizes the earlier one', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const withBothComments = {
    ...pr,
    comments: [
      reconcilerComment('c1', 3, EARLIER_NOTICE),
      reconcilerComment('c2', 0, noticeOf(pr)),
    ],
  };
  assert.deepEqual(changes(withBothComments), ['minimize comment c1']);
});

test('of two policy comments with the same time, the later one in the thread is the newest', () => {
  const pr = pullRequest({
    comments: [
      reconcilerComment('c1', 3, EARLIER_NOTICE),
      reconcilerComment('c2', 3, RESOLVED_NOTICE),
    ],
  });
  assert.deepEqual(changes(pr), ['minimize comment c1']);
});

test('a newest comment that a person minimized is left, and so is an older visible one', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const minimized = {
    ...reconcilerComment('c2', 1, EARLIER_NOTICE_OF_OWED_ISSUE),
    isMinimized: true,
  };
  const withVisibleNotice = {
    ...pr,
    comments: [reconcilerComment('c1', 2, EARLIER_NOTICE), minimized],
  };
  assert.deepEqual(changes(withVisibleNotice), []);
});

test('a pull request that carries do-not-expire is told of no deadline', () => {
  const pr = pullRequest({ ...withoutIssue, labels: ['do-not-expire'] });
  assert.match(plan(pr).comment!, /no issue is linked/);
  assert.doesNotMatch(plan(pr).comment!, /is closed/);
});

test('a pull request whose comment has the resolved text has no change', () => {
  const pr = pullRequest({ comments: [reconcilerComment('c1', 1, RESOLVED_NOTICE)] });
  assert.deepEqual(changes(pr), []);
});

test('the comment of a replaced action stays when the plan has no comment', () => {
  const pr = pullRequest({
    comments: [reconcilerComment('c1', 3, NOTICE_OF_REPLACED_ACTION)],
  });
  assert.deepEqual(changes(pr), []);
});

// A maintainer asked for a change the given number of days ago, and nobody
// has acted since.
function silentAfterMaintainerSpokeFor(days: number) {
  return {
    createdAt: daysAgo(90),
    commits: [{ ...pullRequest().commits[0]!, committedDate: daysAgo(30) }],
    comments: [
      {
        id: 'm1',
        author: 'maintainer',
        authorIsBot: false,
        createdAt: daysAgo(days),
        body: 'Please add a test.',
        isMinimized: false,
      },
    ],
  };
}
const quietAfterMaintainerSpoke = silentAfterMaintainerSpokeFor(15);

test('a pull request that waited 14 days for its author is labelled stale and told', () => {
  const pr = pullRequest({ ...quietAfterMaintainerSpoke, ...carrying(15, 'waiting-for-author') });
  assert.deepEqual(changes(pr), ['add label stale', 'create comment']);
});

test('a pull request that waits for a maintainer is not stale, however long', () => {
  const pr = pullRequest({
    createdAt: daysAgo(400),
    commits: [{ ...pullRequest().commits[0]!, committedDate: daysAgo(300) }],
  });
  assert.deepEqual(changes(pr), []);
});

const olderQuietPullRequest = pullRequest({ number: 1, ...quietFor(40) });

// No maintainer spoke on the pull request of any case, and no review thread
// waits for its author.
const idleCases: {
  name: string;
  pr: PullRequest;
  others?: PullRequest[];
  mergedCounts?: Record<string, number>;
  changes: string[];
}[] = [
  {
    name: 'a quiet pull request without an issue that carries no label is not stale',
    pr: pullRequest({ ...withoutIssue, ...quietFor(30) }),
    changes: ['add label missing-issue', 'add label waiting-for-author', 'create comment'],
  },
  {
    name: 'a quiet pull request without an issue that has carried waiting-for-author for 14 days is labelled stale',
    pr: pullRequest({
      ...withoutIssue,
      ...quietFor(30),
      ...carrying(14, 'missing-issue', 'waiting-for-author'),
    }),
    changes: ['add label stale', 'create comment'],
  },
  {
    name: 'a pull request without an issue on which a person commented 5 days ago is not stale',
    pr: pullRequest({
      ...withoutIssue,
      ...quietFor(30),
      comments: [
        {
          id: 'a1',
          author: 'contributor',
          authorIsBot: false,
          createdAt: daysAgo(5),
          body: 'Ping.',
        },
      ],
    }),
    changes: ['add label missing-issue', 'add label waiting-for-author', 'create comment'],
  },
  {
    name: 'a pull request without an issue is not closed for the age of its flag label',
    pr: pullRequest({
      ...withoutIssue,
      ...quietFor(400),
      labels: ['missing-issue', 'stale', 'waiting-for-author'],
      labelEvents: [
        ...carrying(400, 'missing-issue', 'waiting-for-author').labelEvents!,
        ...carrying(3, 'stale').labelEvents!,
      ],
    }),
    changes: ['create comment'],
  },
  {
    name: 'a quiet duplicate that needs no issue is not stale',
    pr: pullRequest({ number: 2, ...quietFor(30) }),
    others: [olderQuietPullRequest],
    changes: ['add label duplicate', 'add label waiting-for-author', 'create comment'],
  },
  {
    name: 'a quiet duplicate that has carried waiting-for-author for 15 days is stale in the run that first sees its conflict',
    pr: pullRequest({
      number: 2,
      ...quietFor(30),
      ...carryingFor({ duplicate: 15, 'waiting-for-author': 15 }),
      mergeable: 'CONFLICTING',
    }),
    others: [olderQuietPullRequest],
    changes: ['add label stale', 'create comment'],
  },
  {
    name: 'a quiet pull request over the quota that needs no issue is not stale',
    pr: pullRequest({
      number: 2,
      ...quietFor(30),
      linkedIssues: [{ ...approvedIssue, number: 102 }],
    }),
    others: [olderQuietPullRequest],
    mergedCounts: { 'example/repo|contributor': 0 },
    changes: ['add label pr-quota-reached', 'add label waiting-for-author', 'create comment'],
  },
  {
    name: 'a quiet pull request without an issue that carries do-not-expire loses stale and stays open',
    pr: pullRequest({
      ...expiredWithoutIssue,
      labels: ['do-not-expire', ...expiredWithoutIssue.labels!],
    }),
    changes: ['remove label stale', 'create comment'],
  },
];

for (const { name, pr, others, mergedCounts, changes: expected } of idleCases) {
  test(name, () => {
    assert.deepEqual(changes(pr, others, mergedCounts), expected);
  });
}

const CHANGELOG_LABEL = 'changelog:bugfix-or-minor-feature';

function commentOf(author: string, days: number): Comment {
  return { id: `${author}-${days}`, author, authorIsBot: false, createdAt: daysAgo(days) };
}

const LABEL_AND_NOTICE_OF_STALE = ['add label stale', 'create comment'];
// The pull request of a case that is stale has carried its flag label and
// `waiting-for-author` for 15 days.
const flaggedFor15Days = carrying(15, 'missing-issue', 'waiting-for-author');
const authorOwesIssueCases: {
  name: string;
  pr: PullRequest;
  changes: string[];
  announcesClosing: boolean;
}[] = [
  {
    name: 'in which no maintainer took part is stale and waits for its author',
    pr: pullRequest({ ...withoutIssue, ...quietFor(15), ...flaggedFor15Days }),
    changes: LABEL_AND_NOTICE_OF_STALE,
    announcesClosing: true,
  },
  {
    name: 'whose author answered a maintainer is neither stale nor waiting for its author',
    pr: pullRequest({
      ...withoutIssue,
      ...quietFor(30),
      comments: [commentOf('maintainer', 20), commentOf('contributor', 16)],
    }),
    changes: ['add label missing-issue', 'create comment'],
    announcesClosing: false,
  },
  {
    name: 'that a maintainer approved is neither stale nor waiting for its author',
    pr: pullRequest({
      ...withoutIssue,
      ...quietFor(30),
      reviews: [{ author: 'maintainer', state: 'APPROVED', submittedAt: daysAgo(20) }],
    }),
    changes: ['add label missing-issue', 'create comment'],
    announcesClosing: false,
  },
  {
    name: 'with a changelog label is neither stale nor waiting for its author',
    pr: pullRequest({ ...withoutIssue, ...quietFor(15), labels: [CHANGELOG_LABEL] }),
    changes: ['add label missing-issue', 'create comment'],
    announcesClosing: false,
  },
  {
    name: 'on which a maintainer spoke last is stale and waits for its author',
    pr: pullRequest({
      ...withoutIssue,
      ...quietFor(30),
      ...flaggedFor15Days,
      comments: [commentOf('maintainer', 15)],
    }),
    changes: LABEL_AND_NOTICE_OF_STALE,
    announcesClosing: true,
  },
  {
    name: 'that got stale 8 days ago, although its author had answered a maintainer, loses stale and stays open',
    pr: pullRequest({
      ...expiredWithoutIssue,
      comments: [
        commentOf('maintainer', 25),
        commentOf('contributor', 24),
        reconcilerComment('c1', 8, EARLIER_NOTICE),
      ],
    }),
    changes: ['remove label stale', 'remove label waiting-for-author', 'edit comment c1'],
    announcesClosing: false,
  },
];

for (const { name, pr, changes: expected, announcesClosing } of authorOwesIssueCases) {
  test(`a quiet pull request without an issue ${name}`, () => {
    assert.deepEqual(changes(pr), expected);
    assert.equal(/closed/.test(plan(pr).comment!), announcesClosing);
  });
}

test('a pull request without an issue on which a maintainer spoke 5 days ago waits for its author and is told of no closing', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...quietFor(30),
    comments: [commentOf('maintainer', 5)],
  });
  assert.deepEqual(changes(pr), [
    'add label missing-issue',
    'add label waiting-for-author',
    'create comment',
  ]);
  assert.doesNotMatch(plan(pr).comment!, /closed/);
});

// A pull request that meets the issue policy and on which no maintainer
// spoke, so that only the rollup of its head commit and its mergeable state
// can make it idle. Nobody has acted on it for 30 days.
const withRedRollup: Partial<PullRequest> = {
  ...quietFor(30),
  statusCheckRollup: 'FAILURE',
  labels: [CHANGELOG_LABEL],
};
// A conflict makes it the author's turn on the first day, so the quiet pull
// request has carried `waiting-for-author` for its 30 days.
const withConflict: Partial<PullRequest> = {
  ...quietFor(30),
  mergeable: 'CONFLICTING',
  ...carrying(30, 'waiting-for-author'),
};
const UNSIGNED_COMMIT: PullRequest['commits'][number] = {
  ...pullRequest().commits[0]!,
  messageBody: '',
};
// The DCO app reports the unsigned commit as a check run with the conclusion
// `action_required`, which the CI facts do not count as a failed check, so
// only the missing sign-off can make this pull request idle. Like a conflict,
// it makes it the author's turn on the first day, so the quiet pull request
// has carried `waiting-for-author` for its 30 days.
const withUnsignedCommit: Partial<PullRequest> = {
  createdAt: daysAgo(30),
  commits: [{ ...UNSIGNED_COMMIT, committedDate: daysAgo(30) }],
  statusCheckRollup: 'FAILURE',
  headCheckRuns: [
    { name: 'unit', conclusion: 'success', startedAt: daysAgo(30) },
    { name: 'DCO', conclusion: 'action_required', startedAt: daysAgo(30) },
  ],
  ...carrying(30, 'waiting-for-author'),
};
const dependencyBot: PullRequest['author'] = { login: 'renovate', typename: 'Bot' };

// Nobody has acted on the pull request of any case for at least 14 days.
// The cases differ in what the author owes and in the days for which the
// pull request has carried `waiting-for-author`.
const quietWithConflict: Partial<PullRequest> = { ...quietFor(30), mergeable: 'CONFLICTING' };
const casesOfSilenceSinceWaitingForAuthor: { name: string; pr: PullRequest; changes: string[] }[] =
  [
    {
      name: 'a quiet pull request that gets a conflict today is labelled waiting-for-author and is not stale',
      pr: pullRequest(quietWithConflict),
      changes: ['add label waiting-for-author', 'create comment'],
    },
    {
      name: 'a quiet pull request with a conflict that has carried waiting-for-author for 13 days is not stale',
      pr: pullRequest({ ...quietWithConflict, ...carrying(13, 'waiting-for-author') }),
      changes: ['create comment'],
    },
    {
      name: 'a quiet pull request with a conflict that has carried waiting-for-author for 14 days is labelled stale',
      pr: pullRequest({ ...quietWithConflict, ...carrying(14, 'waiting-for-author') }),
      changes: LABEL_AND_NOTICE_OF_STALE,
    },
    {
      name: 'a pull request whose author has owed a reply for 14 days and that has carried waiting-for-author for 13 days is not stale',
      pr: pullRequest({
        ...silentAfterMaintainerSpokeFor(14),
        ...carrying(13, 'waiting-for-author'),
      }),
      changes: ['create comment'],
    },
    {
      name: 'a pull request whose author has owed a reply for 14 days and that has carried waiting-for-author for 14 days is labelled stale',
      pr: pullRequest({
        ...silentAfterMaintainerSpokeFor(14),
        ...carrying(14, 'waiting-for-author'),
      }),
      changes: LABEL_AND_NOTICE_OF_STALE,
    },
    {
      name: 'a quiet pull request with a conflict that lost waiting-for-author and got it again 5 days ago is not stale',
      pr: pullRequest({
        ...quietWithConflict,
        labels: ['waiting-for-author'],
        labelEvents: [
          { label: 'waiting-for-author', event: 'labeled', at: daysAgo(30) },
          { label: 'waiting-for-author', event: 'unlabeled', at: daysAgo(20) },
          { label: 'waiting-for-author', event: 'labeled', at: daysAgo(5) },
        ],
      }),
      changes: ['create comment'],
    },
    {
      name: 'a quiet pull request with a conflict whose waiting-for-author no event dates is not stale',
      pr: pullRequest({ ...quietWithConflict, labels: ['waiting-for-author'] }),
      changes: ['create comment'],
    },
    {
      name: 'a quiet pull request with a red rollup and a changelog label that gets a conflict today is labelled stale for the red rollup',
      pr: pullRequest({ ...withRedRollup, mergeable: 'CONFLICTING' }),
      changes: ['add label stale', 'add label waiting-for-author', 'create comment'],
    },
  ];

for (const { name, pr, changes: expected } of casesOfSilenceSinceWaitingForAuthor) {
  test(name, () => {
    assert.deepEqual(changes(pr), expected);
  });
}

test('the silence of the author is counted in the idleNoticeDays of the config', () => {
  const pr = pullRequest({ ...quietWithConflict, ...carrying(20, 'waiting-for-author') });
  const labelsWithNoticeDays = (idleNoticeDays: number): string[] =>
    plan(pr, [], { ...DEFAULT_POLICY_AGES, idleNoticeDays }).labels;

  assert.deepEqual(labelsWithNoticeDays(20), ['stale', 'waiting-for-author']);
  assert.deepEqual(labelsWithNoticeDays(21), ['waiting-for-author']);
});

const authorOwesPushCases: { name: string; pr: PullRequest; changes: string[] }[] = [
  {
    name: 'a quiet pull request with a red rollup and a changelog label is labelled stale',
    pr: pullRequest(withRedRollup),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a quiet pull request whose rollup is ERROR is labelled stale',
    pr: pullRequest({ ...withRedRollup, statusCheckRollup: 'ERROR' }),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a quiet pull request whose only failed runs were followed by a passing run of the same check is neither stale nor told',
    pr: pullRequest({
      ...withRedRollup,
      headCheckRuns: [
        { name: 'check-label', conclusion: 'failure', startedAt: daysAgo(30) },
        { name: 'check-label', conclusion: 'success', startedAt: daysAgo(29) },
        { name: 'unit', conclusion: 'success', startedAt: daysAgo(30) },
      ],
    }),
    changes: [],
  },
  {
    name: 'a quiet pull request whose only check that did not pass was cancelled is neither stale nor told',
    pr: pullRequest({
      ...withRedRollup,
      headCheckRuns: [
        { name: 'unit', conclusion: 'success', startedAt: daysAgo(30) },
        { name: 'publish', conclusion: 'cancelled', startedAt: daysAgo(30) },
      ],
    }),
    changes: [],
  },
  {
    name: 'a quiet pull request whose only check that did not pass waits for a maintainer is neither stale nor told',
    pr: pullRequest({
      ...withRedRollup,
      headCheckRuns: [
        { name: 'unit', conclusion: 'success', startedAt: daysAgo(30) },
        { name: 'publish', conclusion: 'action_required', startedAt: daysAgo(30) },
      ],
    }),
    changes: [],
  },
  {
    name: 'a quiet pull request whose label gate failed before the changelog label and did not run again is neither stale nor told',
    pr: pullRequest({
      ...withRedRollup,
      headCheckRuns: [
        { name: 'check-label', conclusion: 'failure', startedAt: daysAgo(30) },
        { name: 'unit', conclusion: 'success', startedAt: daysAgo(30) },
      ],
    }),
    changes: [],
  },
  {
    name: 'a quiet pull request with a conflict and a failed label gate is labelled stale',
    pr: pullRequest({
      ...withConflict,
      statusCheckRollup: 'FAILURE',
      labels: [CHANGELOG_LABEL, 'waiting-for-author'],
      headCheckRuns: [{ name: 'check-label', conclusion: 'failure', startedAt: daysAgo(30) }],
    }),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a quiet pull request with a red rollup and no changelog label is not stale',
    pr: pullRequest({ ...withRedRollup, labels: [] }),
    changes: [],
  },
  {
    name: 'a label that only contains the changelog prefix is no changelog label',
    pr: pullRequest({ ...withRedRollup, labels: ['needs-changelog:review'] }),
    changes: [],
  },
  {
    name: 'a quiet pull request with a pending rollup is not stale',
    pr: pullRequest({ ...withRedRollup, statusCheckRollup: 'PENDING' }),
    changes: [],
  },
  {
    name: 'a quiet pull request with a conflict is labelled stale',
    pr: pullRequest(withConflict),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a quiet pull request with a commit without a sign-off and no changelog label is labelled stale',
    pr: pullRequest(withUnsignedCommit),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a quiet pull request with a commit without a sign-off and a changelog label is labelled stale',
    pr: pullRequest({ ...withUnsignedCommit, labels: [CHANGELOG_LABEL, 'waiting-for-author'] }),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a quiet pull request of a dependency bot with a red rollup is not stale',
    pr: pullRequest({ ...withRedRollup, author: dependencyBot }),
    changes: [],
  },
  {
    name: 'a quiet pull request of a dependency bot with a conflict is not stale',
    pr: pullRequest({ ...withConflict, labels: [], author: dependencyBot }),
    changes: [],
  },
  {
    name: 'a quiet draft with a red rollup is labelled stale',
    pr: pullRequest({ ...withRedRollup, isDraft: true }),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a quiet pull request with a red rollup that a maintainer approved is labelled stale',
    pr: pullRequest({
      ...withRedRollup,
      reviews: [
        {
          author: 'maintainer',
          authorIsBot: false,
          state: 'APPROVED',
          submittedAt: daysAgo(20),
        },
      ],
    }),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a quiet pull request of a maintainer with a red rollup is labelled stale',
    pr: pullRequest({ ...withRedRollup, author: { login: 'maintainer', typename: 'User' } }),
    changes: LABEL_AND_NOTICE_OF_STALE,
  },
  {
    name: 'a pull request with a red rollup on which a person commented 5 days ago is told and is not stale',
    pr: pullRequest({
      ...withRedRollup,
      comments: [
        {
          id: 'a1',
          author: 'contributor',
          authorIsBot: false,
          createdAt: daysAgo(5),
          body: 'Ping.',
        },
      ],
    }),
    changes: ['create comment'],
  },
  {
    name: 'a quiet pull request with a red rollup that carries do-not-expire is told and is not stale',
    pr: pullRequest({ ...withRedRollup, labels: [CHANGELOG_LABEL, 'do-not-expire'] }),
    changes: ['create comment'],
  },
  {
    name: 'a pull request that has carried stale for 8 days and still has a red rollup is closed',
    pr: pullRequest({
      ...withRedRollup,
      labels: [CHANGELOG_LABEL, 'stale'],
      labelEvents: carrying(8, 'stale').labelEvents,
    }),
    changes: ['create comment', 'close'],
  },
];

for (const { name, pr, changes: expected } of authorOwesPushCases) {
  test(name, () => {
    assert.deepEqual(changes(pr), expected);
  });
}

const CLOSING_NOTICE_OF_STALE =
  'This pull request is closed 7 days after it was labelled `stale`, unless someone comments or pushes before that.';
const CONFLICT_DETAILS =
  '- This pull request has a conflict with the base branch. Rebase the branch or merge the base branch into it.';
const MISSING_SIGN_OFF_DETAILS =
  '- Each non-merge commit must include a `Signed-off-by: Name <email>` trailer. Run `git commit --amend -s` or `git rebase --signoff` and force-push.';
const FAILED_CHECKS_DETAILS = '- The checks of the latest commit failed.';
const CONFLICT_MARKER = '<!-- jaeger-pr-lifecycle-announces: merge_conflict -->';
const commentsOfAuthorOwesPush: [
  reason: string,
  pr: PullRequest,
  expectedDetails: string,
  expectedMarkers: string[],
][] = [
  ['a red rollup', pullRequest(withRedRollup), FAILED_CHECKS_DETAILS, [STALE_MARKER]],
  ['a conflict', pullRequest(withConflict), CONFLICT_DETAILS, [CONFLICT_MARKER, STALE_MARKER]],
  [
    'a commit without a sign-off',
    pullRequest(withUnsignedCommit),
    MISSING_SIGN_OFF_DETAILS,
    [STALE_MARKER],
  ],
];

for (const [reason, pr, expectedDetails, expectedMarkers] of commentsOfAuthorOwesPush) {
  test(`the comment of a quiet pull request with ${reason} lists the silence and the reason, says when it is closed, and names stale and, of the reasons, only a conflict as announced by it`, () => {
    assert.equal(
      plan(pr).comment,
      [
        LIFECYCLE_COMMENT_MARKER,
        '@contributor, this pull request needs attention.',
        '',
        '- No person has commented on this pull request or pushed to it for 14 days.',
        expectedDetails,
        '',
        CLOSING_NOTICE_OF_STALE,
        '',
        APPEAL,
        ...expectedMarkers,
      ].join('\n'),
    );
  });
}

const withConflictAndWaitingForAuthorFor3Days: Partial<PullRequest> = {
  mergeable: 'CONFLICTING',
  ...carrying(3, 'waiting-for-author'),
};
const withRedRollupAndChangelogLabel: Partial<PullRequest> = {
  statusCheckRollup: 'FAILURE',
  labels: [CHANGELOG_LABEL],
};
// A pull request after the run that saw `problem` today, which makes it the
// turn of the author: it carries `waiting-for-author` and the notice of
// that run.
function toldToday(problem: Partial<PullRequest>): PullRequest {
  const pr = pullRequest({ ...problem, ...carrying(0, 'waiting-for-author') });
  return { ...pr, comments: [...pr.comments, reconcilerComment('c1', 0, noticeOf(pr))] };
}
const toldOfOwedReply = toldToday({ comments: [commentOf('maintainer', 0)] });
const toldOfConflictOnly = toldToday({ mergeable: 'CONFLICTING' });

// The head commit of each pull request is a day old, so none is idle, and
// `waiting-for-author` is the only label that can change.
const casesOfAuthorsTurnForConflictOrMissingSignOff: {
  name: string;
  pr: PullRequest;
  changes: string[];
}[] = [
  {
    name: 'a pull request with a conflict is labelled waiting-for-author and told',
    pr: pullRequest({ mergeable: 'CONFLICTING' }),
    changes: ['add label waiting-for-author', 'create comment'],
  },
  {
    name: 'a pull request of a dependency bot with a conflict is not labelled waiting-for-author',
    pr: pullRequest({ mergeable: 'CONFLICTING', author: dependencyBot }),
    changes: [],
  },
  {
    name: 'a pull request with a red rollup and no conflict is told and is not labelled waiting-for-author',
    pr: pullRequest(withRedRollupAndChangelogLabel),
    changes: ['create comment'],
  },
  {
    name: 'a pull request of a dependency bot with a red rollup is not told',
    pr: pullRequest({ ...withRedRollupAndChangelogLabel, author: dependencyBot }),
    changes: [],
  },
  {
    name: 'a pull request with a conflict that carries waiting-for-author without a notice is told',
    pr: pullRequest(withConflictAndWaitingForAuthorFor3Days),
    changes: ['create comment'],
  },
  {
    name: 'a conflict that the notice of the head commit does not name gets a new comment',
    pr: pullRequest({
      ...withConflictAndWaitingForAuthorFor3Days,
      comments: [reconcilerComment('c1', 5, EARLIER_NOTICE)],
    }),
    changes: ['create comment', 'minimize comment c1'],
  },
  {
    name: 'a conflict on the head commit of a comment with the resolved text gets a new comment',
    pr: pullRequest({
      ...withConflictAndWaitingForAuthorFor3Days,
      comments: [reconcilerComment('c1', 5, RESOLVED_NOTICE)],
    }),
    changes: ['create comment', 'minimize comment c1'],
  },
  {
    name: 'a conflict that appears on a pull request whose author owes a reply gets a new comment in the run that sees it',
    pr: { ...toldOfOwedReply, mergeable: 'CONFLICTING' },
    changes: ['create comment', 'minimize comment c1'],
  },
  {
    name: 'a notice that names the conflict is left in the next run',
    pr: toldOfConflictOnly,
    changes: [],
  },
  {
    name: 'a notice that names the conflict is edited for a red rollup',
    pr: {
      ...toldOfConflictOnly,
      statusCheckRollup: 'FAILURE',
      labels: [...toldOfConflictOnly.labels, CHANGELOG_LABEL],
    },
    changes: ['edit comment c1'],
  },
  {
    name: 'a notice of the head commit is edited when a maintainer asks for a change and the run adds waiting-for-author',
    pr: pullRequest({
      ...withRedRollupAndChangelogLabel,
      comments: [reconcilerComment('c1', 3, EARLIER_NOTICE), commentOf('maintainer', 0)],
    }),
    changes: ['add label waiting-for-author', 'edit comment c1'],
  },
  {
    name: 'the notice of a pull request without a label is edited for a red rollup',
    pr: pullRequest({
      ...withRedRollupAndChangelogLabel,
      comments: [reconcilerComment('c1', 3, EARLIER_NOTICE)],
    }),
    changes: ['edit comment c1'],
  },
  {
    name: 'a comment with the resolved text is edited for a red rollup',
    pr: pullRequest({
      ...withRedRollupAndChangelogLabel,
      comments: [reconcilerComment('c1', 3, RESOLVED_NOTICE)],
    }),
    changes: ['edit comment c1'],
  },
  {
    name: 'a pull request with a red rollup and no label whose only notice a person minimized gets no new comment',
    pr: pullRequest({
      ...withRedRollupAndChangelogLabel,
      comments: [{ ...reconcilerComment('c1', 3, EARLIER_NOTICE), isMinimized: true }],
    }),
    changes: [],
  },
  {
    name: 'the comment of a replaced action from 30 days ago is edited for a red rollup on a pull request without a label',
    pr: pullRequest({
      ...withRedRollupAndChangelogLabel,
      comments: [reconcilerComment('c1', 30, NOTICE_OF_REPLACED_ACTION)],
    }),
    changes: ['edit comment c1'],
  },
  {
    name: 'a pull request with a commit without a sign-off is labelled waiting-for-author and told',
    pr: pullRequest({ commits: [UNSIGNED_COMMIT] }),
    changes: ['add label waiting-for-author', 'create comment'],
  },
  {
    name: 'a pull request of a dependency bot with a commit without a sign-off is not labelled waiting-for-author',
    pr: pullRequest({ commits: [UNSIGNED_COMMIT], author: dependencyBot }),
    changes: [],
  },
];

for (const { name, pr, changes: expected } of casesOfAuthorsTurnForConflictOrMissingSignOff) {
  test(name, () => {
    assert.deepEqual(changes(pr), expected);
  });
}

const MISSING_ISSUE_DETAILS_START =
  '- This pull request must link an open issue that is labelled `help wanted`: no issue is linked.';
const OWED_REPLY_DETAILS =
  '- A maintainer commented on this pull request or reviewed it, and its author has not answered since.';
const COMMENTS_SNAPSHOT_PATH = fileURLToPath(
  new URL('../../testdata/reconciler/comments.md', import.meta.url),
);

// No pull request of these cases is idle. `details` are the lines that the
// comment must have, and `announcesClosing` says whether it names a closing.
const casesOfCommentDetails: {
  name: string;
  pr: PullRequest;
  details: string[];
  announcesClosing: boolean;
}[] = [
  {
    name: 'a pull request whose only problem is a conflict',
    pr: pullRequest({ mergeable: 'CONFLICTING' }),
    details: [CONFLICT_DETAILS],
    announcesClosing: false,
  },
  {
    name: 'a pull request whose only problem is a red rollup',
    pr: pullRequest(withRedRollupAndChangelogLabel),
    details: [FAILED_CHECKS_DETAILS],
    announcesClosing: false,
  },
  {
    name: 'a pull request without an issue that has a conflict and a commit without a sign-off',
    pr: pullRequest({ ...withoutIssue, mergeable: 'CONFLICTING', commits: [UNSIGNED_COMMIT] }),
    details: [MISSING_ISSUE_DETAILS_START, CONFLICT_DETAILS, MISSING_SIGN_OFF_DETAILS],
    announcesClosing: true,
  },
  {
    name: 'a pull request with a conflict and a red rollup on which a maintainer spoke last',
    pr: pullRequest({
      ...withRedRollupAndChangelogLabel,
      mergeable: 'CONFLICTING',
      comments: [commentOf('maintainer', 0)],
    }),
    details: [OWED_REPLY_DETAILS, CONFLICT_DETAILS, FAILED_CHECKS_DETAILS],
    announcesClosing: false,
  },
];

// After an intended change of the comments, regenerate `comments.md`:
//
//   UPDATE_COMMENTS=1 pnpm exec tsx --test packages/checks/src/reconciler/difference.test.ts
test('the comment lists every problem of the author, and a closing only when the pull request can be closed', () => {
  const comments = casesOfCommentDetails.map(({ name, pr, details, announcesClosing }) => {
    const comment = plan(pr).comment!;
    for (const line of details) assert.ok(comment.includes(line), `${name} lacks: ${line}`);
    assert.equal(/closed/.test(comment), announcesClosing, name);
    return `## The comment of ${name}\n\n${comment}\n`;
  });
  const snapshot = comments.join('\n');

  if (process.env.UPDATE_COMMENTS) writeFileSync(COMMENTS_SNAPSHOT_PATH, snapshot);
  assert.equal(snapshot, readFileSync(COMMENTS_SNAPSHOT_PATH, 'utf8'));
});

const pushed30DaysAgo: Partial<PullRequest> = {
  createdAt: daysAgo(90),
  commits: quietAfterMaintainerSpoke.commits,
};
function reviewThreadWithoutAnswerFor(days: number): Partial<PullRequest> {
  return {
    ...pushed30DaysAgo,
    reviewThreads: [
      {
        isResolved: false,
        resolvedBy: null,
        comments: [{ author: 'maintainer', createdAt: daysAgo(days) }],
      },
    ],
  };
}
function withNoticeOfReconciler(days: number, pr: Partial<PullRequest>): Partial<PullRequest> {
  return {
    ...pr,
    comments: [...(pr.comments ?? []), reconcilerComment('c1', days, EARLIER_NOTICE)],
  };
}
const WAITING_FOR_AUTHOR_IS_REMOVED = ['remove label waiting-for-author'];
const STALE_AND_WAITING_FOR_AUTHOR_ARE_REMOVED = [
  'remove label stale',
  'remove label waiting-for-author',
];

// Each case is evaluated for an outside contributor and for a dependency
// bot, so that the bot is shown to be the only reason for the difference.
// `olderPullRequest` is another open pull request of the same author.
const casesOfDependencyBot: {
  name: string;
  pr: Partial<PullRequest>;
  olderPullRequest?: Partial<PullRequest>;
  mergedCounts?: Record<string, number>;
  changesOfContributor: string[];
  changesOfDependencyBot: string[];
}[] = [
  {
    name: 'a pull request of a dependency bot with a review thread that has no answer is neither labelled waiting-for-author nor told',
    pr: reviewThreadWithoutAnswerFor(5),
    changesOfContributor: ['add label waiting-for-author', 'create comment'],
    changesOfDependencyBot: [],
  },
  {
    name: 'a pull request of a dependency bot on which a maintainer spoke last is neither labelled waiting-for-author nor told',
    pr: silentAfterMaintainerSpokeFor(5),
    changesOfContributor: ['add label waiting-for-author', 'create comment'],
    changesOfDependencyBot: [],
  },
  {
    name: 'a quiet pull request of a dependency bot with a review thread that has no answer is not stale, and loses a waiting-for-author label of 29 days',
    pr: { ...reviewThreadWithoutAnswerFor(29), ...carrying(29, 'waiting-for-author') },
    changesOfContributor: LABEL_AND_NOTICE_OF_STALE,
    changesOfDependencyBot: WAITING_FOR_AUTHOR_IS_REMOVED,
  },
  {
    name: 'a quiet pull request of a dependency bot on which a maintainer spoke last is not stale, and loses a waiting-for-author label of 15 days',
    pr: { ...silentAfterMaintainerSpokeFor(15), ...carrying(15, 'waiting-for-author') },
    changesOfContributor: LABEL_AND_NOTICE_OF_STALE,
    changesOfDependencyBot: WAITING_FOR_AUTHOR_IS_REMOVED,
  },
  {
    name: 'a quiet pull request of a dependency bot with a commit without a sign-off is not stale, and loses a waiting-for-author label of 30 days',
    pr: withUnsignedCommit,
    changesOfContributor: LABEL_AND_NOTICE_OF_STALE,
    changesOfDependencyBot: WAITING_FOR_AUTHOR_IS_REMOVED,
  },
  {
    name: 'a pull request of a dependency bot with a review thread that has no answer loses a stale label of 8 days and is not closed',
    pr: withNoticeOfReconciler(8, {
      ...reviewThreadWithoutAnswerFor(29),
      ...carryingFor({ stale: 8, 'waiting-for-author': 29 }),
    }),
    changesOfContributor: ['create comment', 'minimize comment c1', 'close'],
    changesOfDependencyBot: STALE_AND_WAITING_FOR_AUTHOR_ARE_REMOVED,
  },
  {
    name: 'a pull request of a dependency bot on which a maintainer spoke last loses a stale label of 8 days and is not closed',
    pr: withNoticeOfReconciler(8, {
      ...silentAfterMaintainerSpokeFor(15),
      ...carryingFor({ stale: 8, 'waiting-for-author': 15 }),
    }),
    changesOfContributor: ['create comment', 'minimize comment c1', 'close'],
    changesOfDependencyBot: STALE_AND_WAITING_FOR_AUTHOR_ARE_REMOVED,
  },
  {
    name: 'a duplicate pull request of a dependency bot is labelled duplicate, and gets neither waiting-for-author nor a comment',
    pr: { number: 2 },
    olderPullRequest: { number: 1, createdAt: daysAgo(40) },
    changesOfContributor: ['add label duplicate', 'add label waiting-for-author', 'create comment'],
    changesOfDependencyBot: ['add label duplicate'],
  },
  {
    name: 'a duplicate pull request of a dependency bot with a notice of 3 days loses waiting-for-author and does not get the resolved text',
    pr: withNoticeOfReconciler(3, { number: 2, ...carrying(3, 'duplicate', 'waiting-for-author') }),
    olderPullRequest: { number: 1, createdAt: daysAgo(40) },
    changesOfContributor: ['edit comment c1'],
    changesOfDependencyBot: ['remove label waiting-for-author'],
  },
  {
    name: 'a pull request of a dependency bot over the quota is labelled pr-quota-reached, and gets neither waiting-for-author nor a comment',
    pr: { number: 2, linkedIssues: [{ ...approvedIssue, number: 102 }] },
    olderPullRequest: { number: 1, createdAt: daysAgo(40) },
    mergedCounts: { 'example/repo|contributor': 0, 'example/repo|renovate': 0 },
    changesOfContributor: [
      'add label pr-quota-reached',
      'add label waiting-for-author',
      'create comment',
    ],
    changesOfDependencyBot: ['add label pr-quota-reached'],
  },
];

for (const {
  name,
  pr,
  olderPullRequest,
  mergedCounts,
  changesOfContributor,
  changesOfDependencyBot,
} of casesOfDependencyBot) {
  test(name, () => {
    const changesWhenAuthorIs = (author: PullRequest['author']): string[] =>
      changes(
        pullRequest({ ...pr, author }),
        olderPullRequest ? [pullRequest({ ...olderPullRequest, author })] : [],
        mergedCounts,
      );
    assert.deepEqual(changesWhenAuthorIs(pullRequest().author), changesOfContributor);
    assert.deepEqual(changesWhenAuthorIs(dependencyBot), changesOfDependencyBot);
  });
}

// A pull request that got `stale` and its notice 3 days ago, for `reason`.
// Each case changes what happened since.
function staleFor(reason: Partial<PullRequest>): Partial<PullRequest> {
  return {
    ...reason,
    labels: [...(reason.labels ?? []), 'stale'],
    labelEvents: [...(reason.labelEvents ?? []), ...carrying(3, 'stale').labelEvents!],
    comments: [reconcilerComment('c1', 3, noticeOf(pullRequest(reason)))],
  };
}
const commentOfPersonYesterday: Comment = {
  id: 'a1',
  author: 'contributor',
  authorIsBot: false,
  createdAt: daysAgo(1),
  body: 'Ping.',
  isMinimized: false,
};
const STALE_IS_REMOVED_AND_NOTICE_IS_EDITED = ['remove label stale', 'edit comment c1'];

const casesOfStaleThatGoesWhileThePushIsOwed: { name: string; pr: PullRequest }[] = [
  {
    name: 'a person commented and the rollup is still red',
    pr: pullRequest({
      ...staleFor(withRedRollup),
      comments: [...staleFor(withRedRollup).comments!, commentOfPersonYesterday],
    }),
  },
  {
    name: 'a person commented and the conflict is still there',
    pr: pullRequest({
      ...staleFor(withConflict),
      comments: [...staleFor(withConflict).comments!, commentOfPersonYesterday],
    }),
  },
  {
    name: 'a person commented and the commit still has no sign-off',
    pr: pullRequest({
      ...staleFor(withUnsignedCommit),
      comments: [...staleFor(withUnsignedCommit).comments!, commentOfPersonYesterday],
    }),
  },
];

for (const { name, pr } of casesOfStaleThatGoesWhileThePushIsOwed) {
  test(`the notice of a stale pull request stays and no longer lists the silence when ${name}`, () => {
    assert.deepEqual(changes(pr), STALE_IS_REMOVED_AND_NOTICE_IS_EDITED);
    assert.doesNotMatch(plan(pr).comment!, /No person has commented|closed/);
  });
}

// The label gate failed and then passed on the head commit, which leaves
// the rollup red.
const LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURE: HeadCheckRun[] = [
  { kind: 'CheckRun', name: 'check-label', conclusion: 'failure', startedAt: daysAgo(30) },
  { kind: 'CheckRun', name: 'check-label', conclusion: 'success', startedAt: daysAgo(29) },
];
const UNFINISHED_UNIT_CHECK = { name: 'unit', conclusion: null, startedAt: daysAgo(29) };

// Each case is a pull request as one run sees it. GitHub has not settled
// the mergeable state or the rollup in that run, unless the name says so.
const casesOfUnsettledInput: { name: string; pr: PullRequest; changes: string[] }[] = [
  {
    name: 'a stale pull request with a conflict that GitHub has settled is left as it is',
    pr: pullRequest(staleFor(withConflict)),
    changes: [],
  },
  {
    name: 'a stale pull request whose conflict GitHub computes again keeps both labels and its notice',
    pr: pullRequest({ ...staleFor(withConflict), mergeable: 'UNKNOWN' }),
    changes: [],
  },
  {
    name: 'a stale pull request whose checks run again after a red rollup keeps the label and its notice',
    pr: pullRequest({ ...staleFor(withRedRollup), statusCheckRollup: 'PENDING' }),
    changes: [],
  },
  {
    name: 'a stale pull request keeps the label and its notice while a check run is unfinished under a rollup that is red only for a superseded run',
    pr: pullRequest({
      ...staleFor(withRedRollup),
      headCheckRuns: [
        ...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURE,
        { ...UNFINISHED_UNIT_CHECK, kind: 'CheckRun' },
      ],
    }),
    changes: [],
  },
  {
    name: 'a status that has not reported counts as settled, so a stale pull request whose rollup is red only for a superseded run loses the label and gets the resolved text',
    pr: pullRequest({
      ...staleFor(withRedRollup),
      headCheckRuns: [
        ...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURE,
        { ...UNFINISHED_UNIT_CHECK, kind: 'StatusContext' },
      ],
    }),
    changes: ['remove label stale', 'edit comment c1'],
  },
  {
    name: 'a stale pull request keeps the label and its notice when the check that failed was cancelled in a later run',
    pr: pullRequest({
      ...staleFor(withRedRollup),
      headCheckRuns: [
        { kind: 'CheckRun', name: 'unit', conclusion: 'failure', startedAt: daysAgo(30) },
        { kind: 'CheckRun', name: 'unit', conclusion: 'cancelled', startedAt: daysAgo(29) },
      ],
    }),
    changes: [],
  },
  {
    // A limitation: the check never passed on the head commit.
    name: 'a check whose only run was cancelled counts as settled, so a stale pull request loses the label and gets the resolved text',
    pr: pullRequest({
      ...staleFor(withRedRollup),
      headCheckRuns: [
        { kind: 'CheckRun', name: 'unit', conclusion: 'cancelled', startedAt: daysAgo(29) },
      ],
    }),
    changes: ['remove label stale', 'edit comment c1'],
  },
  {
    name: 'a rollup that waits for a required check counts as settled, so a stale pull request loses the label and gets the resolved text',
    pr: pullRequest({ ...staleFor(withRedRollup), statusCheckRollup: 'EXPECTED' }),
    changes: ['remove label stale', 'edit comment c1'],
  },
  {
    name: 'a pull request that has carried stale for 8 days is not closed while its conflict is unknown',
    pr: pullRequest({
      ...staleFor(withConflict),
      mergeable: 'UNKNOWN',
      labelEvents: carryingFor({ stale: 8, 'waiting-for-author': 30 }).labelEvents,
    }),
    changes: [],
  },
  {
    name: 'a quiet pull request without labels gets none while its mergeable state is unknown',
    pr: pullRequest({ ...withConflict, mergeable: 'UNKNOWN', labels: [] }),
    changes: [],
  },
  {
    name: 'a comment of a person takes stale away while the mergeable state is unknown, and the notice stays',
    pr: pullRequest({
      ...staleFor(withConflict),
      mergeable: 'UNKNOWN',
      comments: [...staleFor(withConflict).comments!, commentOfPersonYesterday],
    }),
    changes: ['remove label stale'],
  },
  {
    name: 'a comment of a person takes stale away while the checks run again, and the notice stays',
    pr: pullRequest({
      ...staleFor(withRedRollup),
      statusCheckRollup: 'PENDING',
      comments: [...staleFor(withRedRollup).comments!, commentOfPersonYesterday],
    }),
    changes: ['remove label stale'],
  },
  {
    name: 'a pull request without stale does not get the resolved text while the checks run again',
    pr: pullRequest({
      ...withRedRollup,
      statusCheckRollup: 'PENDING',
      comments: [...staleFor(withRedRollup).comments!, commentOfPersonYesterday],
    }),
    changes: [],
  },
  {
    name: 'a pull request without stale gets the resolved text when GitHub has settled that the checks passed',
    pr: pullRequest({
      ...withRedRollup,
      statusCheckRollup: 'SUCCESS',
      comments: [...staleFor(withRedRollup).comments!, commentOfPersonYesterday],
    }),
    changes: ['edit comment c1'],
  },
  {
    name: 'a stale pull request whose checks passed does not get the resolved text while stale is kept for an unknown mergeable state',
    pr: pullRequest({
      ...staleFor(withRedRollup),
      statusCheckRollup: 'SUCCESS',
      mergeable: 'UNKNOWN',
    }),
    changes: [],
  },
  {
    name: 'a notice is neither edited nor minimized for a red rollup that GitHub has settled while waiting-for-author is kept',
    pr: pullRequest({
      statusCheckRollup: 'FAILURE',
      mergeable: 'UNKNOWN',
      labels: [CHANGELOG_LABEL, 'waiting-for-author'],
      labelEvents: carrying(3, 'waiting-for-author').labelEvents,
      comments: [reconcilerComment('c1', 3, EARLIER_NOTICE)],
    }),
    changes: [],
  },
  {
    name: 'do-not-expire takes stale away while the mergeable state is unknown',
    pr: pullRequest({
      ...staleFor(withConflict),
      mergeable: 'UNKNOWN',
      labels: [...staleFor(withConflict).labels!, 'do-not-expire'],
    }),
    changes: ['remove label stale'],
  },
  {
    name: 'waiting-for-author goes when GitHub has settled that the conflict is gone',
    pr: pullRequest({ mergeable: 'MERGEABLE', ...carrying(3, 'waiting-for-author') }),
    changes: ['remove label waiting-for-author'],
  },
  {
    name: 'waiting-for-author goes while the checks run, because a red rollup is no reason of it',
    pr: pullRequest({ statusCheckRollup: 'PENDING', ...carrying(3, 'waiting-for-author') }),
    changes: ['remove label waiting-for-author'],
  },
];

for (const { name, pr, changes: expected } of casesOfUnsettledInput) {
  test(name, () => {
    assert.deepEqual(changes(pr), expected);
  });
}

// A quiet pull request without an issue that got `stale` and its notice 3
// days ago, and its other labels 30 days ago. The notice lists the missing
// issue, the silence, and the conflict or the failed checks of `reason`.
function toldWithoutIssue(
  reason: Partial<PullRequest>,
  carried = carryingFor({ 'missing-issue': 30, stale: 3, 'waiting-for-author': 30 }),
): PullRequest {
  const pr = pullRequest({
    ...withoutIssue,
    ...quietFor(30),
    ...reason,
    labels: [...(reason.labels ?? []), ...carried.labels!],
    labelEvents: carried.labelEvents,
  });
  return { ...pr, comments: [reconcilerComment('c1', 3, noticeOf(pr))] };
}
const toldOfConflict = toldWithoutIssue({ mergeable: 'CONFLICTING' });
// The author of a pull request with a changelog label owes no issue, so it
// does not carry `waiting-for-author`.
const carriedWithChangelogLabel = carrying(3, 'missing-issue', 'stale');
const toldOfFailedChecks = toldWithoutIssue(
  { statusCheckRollup: 'FAILURE', labels: [CHANGELOG_LABEL] },
  carriedWithChangelogLabel,
);
const withoutConflictOrFailedChecks = toldWithoutIssue(
  { labels: [CHANGELOG_LABEL] },
  carriedWithChangelogLabel,
);
// The notice of this one lists neither, and it names `stale`.
const toldOfNeither: PullRequest = {
  ...withoutConflictOrFailedChecks,
  comments: [
    reconcilerComment('c1', 3, `${noticeOf(withoutConflictOrFailedChecks)}\n${STALE_MARKER}`),
  ],
};
// The conflict keeps this one idle and waiting for its author.
const toldOfConflictAndFailedChecks = toldWithoutIssue({
  mergeable: 'CONFLICTING',
  statusCheckRollup: 'FAILURE',
  labels: [CHANGELOG_LABEL],
});
const toldWhileMergeableStateWasUnknown = toldWithoutIssue({ mergeable: 'UNKNOWN' });
// The newest notice of the pull request does not name `stale`.
const staleNotNamedByNotice: PullRequest = {
  ...toldOfConflict,
  comments: [reconcilerComment('c1', 3, noticeOf(toldOfConflict).replace(`\n${STALE_MARKER}`, ''))],
};

const casesOfNoticeWhoseTextChanges: { name: string; pr: PullRequest; changes: string[] }[] = [
  {
    name: 'a notice that lists a conflict is not edited while the mergeable state is unknown',
    pr: { ...toldOfConflict, mergeable: 'UNKNOWN' },
    changes: [],
  },
  {
    name: 'a notice that lists the failed checks is not edited while the checks run again',
    pr: { ...toldOfFailedChecks, statusCheckRollup: 'PENDING' },
    changes: [],
  },
  {
    name: 'a notice that lists the failed checks is not edited while a check run is unfinished under a rollup that is red only for a superseded run',
    pr: {
      ...toldOfFailedChecks,
      headCheckRuns: [
        ...LABEL_GATE_RUNS_WITH_SUPERSEDED_FAILURE,
        { ...UNFINISHED_UNIT_CHECK, kind: 'CheckRun' },
      ],
    },
    changes: [],
  },
  {
    name: 'a notice is not edited for a red rollup that GitHub has settled while the mergeable state is unknown',
    pr: { ...toldOfNeither, statusCheckRollup: 'FAILURE', mergeable: 'UNKNOWN' },
    changes: [],
  },
  {
    name: 'a notice is edited for a red rollup in the first run in which GitHub has settled the mergeable state',
    pr: { ...toldOfNeither, statusCheckRollup: 'FAILURE' },
    changes: ['edit comment c1'],
  },
  {
    name: 'a notice that was posted while the mergeable state was unknown is followed by a new comment when GitHub has settled it as a conflict',
    pr: { ...toldWhileMergeableStateWasUnknown, mergeable: 'CONFLICTING' },
    changes: ['create comment', 'minimize comment c1'],
  },
  {
    name: 'an older visible notice is minimized while the mergeable state is unknown, and the newest is not edited',
    pr: {
      ...toldOfConflict,
      mergeable: 'UNKNOWN',
      comments: [reconcilerComment('c0', 3, EARLIER_NOTICE), ...toldOfConflict.comments],
    },
    changes: ['minimize comment c0'],
  },
  {
    name: 'a label that the author was not told about gets no comment while the mergeable state is unknown',
    pr: { ...staleNotNamedByNotice, mergeable: 'UNKNOWN' },
    changes: [],
  },
  {
    name: 'a label that a run added while the mergeable state was unknown gets a new comment in the first run that knows the state',
    pr: staleNotNamedByNotice,
    changes: ['create comment', 'minimize comment c1'],
  },
  {
    name: 'a pull request whose notice period has passed is closed with a new comment while the checks run',
    pr: {
      ...toldOfConflictAndFailedChecks,
      statusCheckRollup: 'PENDING',
      labelEvents: carryingFor({ 'missing-issue': 30, stale: 8, 'waiting-for-author': 30 })
        .labelEvents,
    },
    changes: ['create comment', 'minimize comment c1', 'close'],
  },
];

for (const { name, pr, changes: expected } of casesOfNoticeWhoseTextChanges) {
  test(name, () => {
    assert.deepEqual(changes(pr), expected);
  });
}

test('a new comment names the head commit, and a new comment after a push names the pushed commit', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const toldBeforePush = afterPush({ ...pr, comments: [reconcilerComment('c1', 3, noticeOf(pr))] });

  assert.deepEqual(changesOf(pr, plan(pr)), [{ kind: 'create comment', body: noticeOf(pr) }]);
  assert.deepEqual(changesOf(toldBeforePush, plan(toldBeforePush)), [
    { kind: 'create comment', body: `${plan(pr).comment}\n${PUSHED_COMMIT_MARKER}` },
    { kind: 'minimize comment', id: 'c1' },
  ]);
});

test('stale is the only label that starts a notice period, because the age of waiting-for-author leads to stale and not to the closing', () => {
  assert.deepEqual([...labelsWithNoticePeriodOf(ruleSet)], ['stale']);
});

test('a run that adds stale on an unchanged head commit posts a new comment', () => {
  const waitingForAuthor = pullRequest({
    ...quietAfterMaintainerSpoke,
    ...carrying(15, 'waiting-for-author'),
  });
  const told = {
    ...waitingForAuthor,
    comments: [...waitingForAuthor.comments, reconcilerComment('c1', 15, EARLIER_NOTICE)],
  };

  assert.deepEqual(changes(told), ['add label stale', 'create comment', 'minimize comment c1']);
});

test('a comment of the reconciler that names no commit gets the commit marker by an edit', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const told = { ...pr, comments: [reconcilerComment('c1', 3, plan(pr).comment!)] };

  assert.deepEqual(changesOf(told, plan(told)), [
    { kind: 'edit comment', id: 'c1', body: noticeOf(pr) },
  ]);
});

test('a comment that a person minimized is left on its head commit, and a push gets a new comment', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const minimizedByPerson = {
    ...pr,
    comments: [{ ...reconcilerComment('c1', 3, EARLIER_NOTICE_OF_OWED_ISSUE), isMinimized: true }],
  };

  assert.deepEqual(changes(minimizedByPerson), []);
  assert.deepEqual(changes(afterPush(minimizedByPerson)), ['create comment']);
});

test('stale that left the plan loses its name in a minimized comment, so stale that returns gets a new comment', () => {
  const stale = pullRequest(staleFor(withRedRollup));
  const notice = stale.comments[0]!;
  const authorSpoke: PullRequest = {
    ...stale,
    comments: [{ ...notice, isMinimized: true }, commentOfPersonYesterday],
  };
  const noticeWithoutStale = notice.body!.replace(`\n${STALE_MARKER}`, '');
  const staleAgain: PullRequest = {
    ...pullRequest(withRedRollup),
    comments: [{ ...notice, body: noticeWithoutStale, isMinimized: true }],
  };

  assert.match(notice.body!, /label:stale/);
  assert.deepEqual(changesOf(authorSpoke, plan(authorSpoke)), [
    { kind: 'remove label', label: 'stale' },
    { kind: 'edit comment', id: 'c1', body: noticeWithoutStale },
  ]);
  assert.deepEqual(changes(staleAgain), ['add label stale', 'create comment']);
});

test('a conflict that left the plan loses its name in a minimized comment, unless the mergeable state is unknown, so a conflict that returns gets a new comment', () => {
  const pr = pullRequest({
    ...withoutIssue,
    mergeable: 'CONFLICTING',
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const minimizedNotice = { ...reconcilerComment('c1', 3, noticeOf(pr)), isMinimized: true };
  const prWithConflictNotice: PullRequest = { ...pr, comments: [minimizedNotice] };
  const prWithResolvedConflict: PullRequest = { ...prWithConflictNotice, mergeable: 'MERGEABLE' };
  const noticeWithoutConflict = noticeOf(pr).replace(`\n${CONFLICT_MARKER}`, '');
  const conflictAgain: PullRequest = {
    ...pr,
    comments: [{ ...minimizedNotice, body: noticeWithoutConflict }],
  };

  assert.match(noticeOf(pr), /announces: merge_conflict/);
  assert.deepEqual(changes(prWithConflictNotice), []);
  assert.deepEqual(changes({ ...prWithConflictNotice, mergeable: 'UNKNOWN' }), []);
  assert.deepEqual(changesOf(prWithResolvedConflict, plan(prWithResolvedConflict)), [
    { kind: 'edit comment', id: 'c1', body: noticeWithoutConflict },
  ]);
  assert.deepEqual(changes(conflictAgain), ['create comment']);
});

test('the edit of the markers of a minimized comment minimizes no older comment', () => {
  const pr = pullRequest({
    ...withoutIssue,
    mergeable: 'CONFLICTING',
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const prWithResolvedConflict: PullRequest = {
    ...pr,
    mergeable: 'MERGEABLE',
    comments: [
      reconcilerComment('c0', 5, EARLIER_NOTICE),
      { ...reconcilerComment('c1', 3, noticeOf(pr)), isMinimized: true },
    ],
  };

  assert.deepEqual(changes(prWithResolvedConflict), ['edit comment c1']);
});

test('a minimized comment whose marker shares its line with other text gets no edit when its name left the plan', () => {
  const pr = pullRequest({
    ...withoutIssue,
    mergeable: 'CONFLICTING',
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const noticeWithMarkerInLineOfText = noticeOf(pr).replace(
    `\n${CONFLICT_MARKER}`,
    ` ${CONFLICT_MARKER}`,
  );
  const prWithResolvedConflict: PullRequest = {
    ...pr,
    mergeable: 'MERGEABLE',
    comments: [{ ...reconcilerComment('c1', 3, noticeWithMarkerInLineOfText), isMinimized: true }],
  };

  assert.match(
    noticeWithMarkerInLineOfText,
    /\S <!-- jaeger-pr-lifecycle-announces: merge_conflict/,
  );
  assert.deepEqual(changes(prWithResolvedConflict), []);
});

test('a run posts a new comment when a person minimized the newest comment and that comment names no commit', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const minimizedNoticeOfReplacedAction = {
    ...reconcilerComment('c1', 3, NOTICE_OF_REPLACED_ACTION),
    isMinimized: true,
  };

  assert.deepEqual(changes({ ...pr, comments: [minimizedNoticeOfReplacedAction] }), [
    'create comment',
  ]);
});

test('a push gets no new comment while GitHub has not settled the mergeable state, and a new comment while only the checks run', () => {
  const told: PullRequest = { ...toldOfConflict, mergeable: 'UNKNOWN' };

  assert.deepEqual(changes(told), []);
  assert.deepEqual(changes(afterPush(told)), []);
  assert.deepEqual(changes(afterPush({ ...toldOfConflict, statusCheckRollup: 'PENDING' })), [
    'create comment',
    'minimize comment c1',
  ]);
});

test('an issue that the author comes to owe on the head commit of the comment gets a new comment, and the comment that names it is edited', () => {
  const pr = pullRequest({
    ...withoutIssue,
    ...carrying(3, 'missing-issue', 'waiting-for-author'),
  });
  const toldOfAnotherProblem = { ...pr, comments: [reconcilerComment('c1', 3, EARLIER_NOTICE)] };
  const toldOfOwedIssue = {
    ...pr,
    comments: [reconcilerComment('c1', 3, EARLIER_NOTICE_OF_OWED_ISSUE)],
  };

  assert.deepEqual(changes(toldOfAnotherProblem), ['create comment', 'minimize comment c1']);
  assert.deepEqual(changes(toldOfOwedIssue), ['edit comment c1']);
});

test('a pull request that needs an issue and whose author does not owe it names no issue as announced by its comment', () => {
  const pr = pullRequest({ ...withoutIssue, labels: [CHANGELOG_LABEL] });
  const told = { ...pr, comments: [reconcilerComment('c1', 3, EARLIER_NOTICE)] };

  assert.doesNotMatch(plan(pr).comment!, /announces/);
  assert.deepEqual(changes(told), ['add label missing-issue', 'edit comment c1']);
});

test('a pull request without a comment of the bot gets none while the mergeable state is unknown, and its labels all the same', () => {
  const pr = pullRequest({ ...withoutIssue, mergeable: 'UNKNOWN' });

  assert.deepEqual(changes(pr), ['add label missing-issue', 'add label waiting-for-author']);
});

test('a pull request whose notice period has passed is closed with a new comment while the mergeable state is unknown', () => {
  const pr = pullRequest({ ...expiredWithoutIssue, mergeable: 'UNKNOWN' });
  const told = { ...pr, comments: [reconcilerComment('c1', 8, EARLIER_NOTICE_OF_OWED_ISSUE)] };

  assert.deepEqual(changes(told), ['create comment', 'minimize comment c1', 'close']);
});

const PLAN_WITH_COMMENT: Parameters<typeof commentDecision>[0] = {
  comment: `${LIFECYCLE_COMMENT_MARKER}\nA notice.`,
  shouldClose: false,
  isResolvedCommentWithheld: false,
  isCommentEditWithheld: false,
  isNewCommentWithheld: false,
  namesAnnouncedOnlyByComment: [],
};

test('without a head commit, a new comment names no commit, and a comment that names a commit is edited', () => {
  assert.deepEqual(commentDecision(PLAN_WITH_COMMENT, null, undefined), {
    change: { kind: 'create comment', text: PLAN_WITH_COMMENT.comment, commitSha: undefined },
    keeps: 'none',
  });
  assert.deepEqual(
    commentDecision(PLAN_WITH_COMMENT, null, {
      body: EARLIER_NOTICE,
      isOfReconciler: true,
      isMinimized: false,
      commitSha: 'abc1234',
      announcedNames: [],
    }),
    {
      change: { kind: 'edit comment', text: PLAN_WITH_COMMENT.comment, commitSha: 'abc1234' },
      keeps: 'newest',
    },
  );
});

// A duplicate has a comment whether it is idle or not. With a red rollup
// this one is idle, and with a pending rollup it only keeps `stale`.
const staleDuplicate: Partial<PullRequest> = {
  ...withRedRollup,
  number: 2,
  labels: [CHANGELOG_LABEL, 'stale', 'duplicate', 'waiting-for-author'],
  labelEvents: carrying(3, 'stale', 'duplicate', 'waiting-for-author').labelEvents,
};

test('a duplicate that keeps stale while its checks run is not idle and is told of no closing', () => {
  const { labels, comment } = plan(
    pullRequest({ ...staleDuplicate, statusCheckRollup: 'PENDING' }),
    [olderQuietPullRequest],
  );
  assert.deepEqual(labels, ['stale', 'duplicate', 'waiting-for-author']);
  assert.doesNotMatch(comment!, /closed/);
});

test('a stale duplicate that is idle for a red rollup is told when it is closed', () => {
  const { labels, comment } = plan(pullRequest(staleDuplicate), [olderQuietPullRequest]);
  assert.deepEqual(labels, ['stale', 'duplicate', 'waiting-for-author']);
  assert.ok(comment!.endsWith(`\n\n${CLOSING_NOTICE_OF_STALE}\n\n${APPEAL}\n${STALE_MARKER}`));
});

// The three runs of this test show that a `stale` label is not kept through
// a rollup of EXPECTED. Each run sees the labels that the run before it left.
// On the day of the first run the pull request has carried its flag label and
// `waiting-for-author` for 14 days.
test('a pull request with a required check that has not reported loses stale when its issue is approved, and a conflict 5 days later brings only waiting-for-author', () => {
  const dayOfLastRun = 8;
  const reconcileOnDay = (
    day: number,
    pr: PullRequest,
  ): { changes: string[]; prAfterRun: PullRequest } => {
    const timeOfRun = daysAgo(dayOfLastRun - day);
    const changesOfRun = changesOf(
      pr,
      plan(pr, [], DEFAULT_POLICY_AGES, undefined, new Date(timeOfRun)),
    );
    const labelsOf = (kind: 'add label' | 'remove label'): string[] =>
      changesOfRun.flatMap((change) => (change.kind === kind ? [change.label] : []));
    const prAfterRun: PullRequest = {
      ...pr,
      labels: [
        ...pr.labels.filter((label) => !labelsOf('remove label').includes(label)),
        ...labelsOf('add label'),
      ],
      labelEvents: [
        ...pr.labelEvents!,
        ...labelsOf('add label').map((label) => ({
          label,
          event: 'labeled' as const,
          at: timeOfRun,
        })),
        ...labelsOf('remove label').map((label) => ({
          label,
          event: 'unlabeled' as const,
          at: timeOfRun,
        })),
      ],
    };
    return { changes: changesOfRun.map(print), prAfterRun };
  };

  const day0 = reconcileOnDay(
    0,
    pullRequest({
      ...quietFor(30),
      linkedIssues: [unapprovedIssue],
      statusCheckRollup: 'EXPECTED',
      ...carrying(dayOfLastRun + 14, 'unapproved-issue', 'waiting-for-author'),
    }),
  );
  assert.deepEqual(day0.changes, LABEL_AND_NOTICE_OF_STALE);

  const day3 = reconcileOnDay(3, { ...day0.prAfterRun, linkedIssues: [approvedIssue] });
  assert.deepEqual(day3.changes, [
    'remove label unapproved-issue',
    'remove label stale',
    'remove label waiting-for-author',
  ]);

  const day8 = reconcileOnDay(8, { ...day3.prAfterRun, mergeable: 'CONFLICTING' });
  assert.deepEqual(day8.changes, ['add label waiting-for-author', 'create comment']);
});

test('a stale pull request gets the resolved text when its author pushed and the rollup is green', () => {
  const pushedYesterday = pullRequest().commits;
  const pr = pullRequest({
    ...staleFor(withRedRollup),
    statusCheckRollup: 'SUCCESS',
    commits: pushedYesterday,
  });
  const planned = changesOf(pr, plan(pr));

  assert.deepEqual(planned.map(print), ['remove label stale', 'edit comment c1']);
  assert.deepEqual(planned[1], { kind: 'edit comment', id: 'c1', body: RESOLVED_NOTICE });
});

test('a notice that a person minimized keeps its text while the rollup is red, and is edited to the resolved text when the rollup turns green', () => {
  const noticeOfRedRollup = { ...staleFor(withRedRollup).comments![0]!, isMinimized: true };
  const noticeWithoutStale = {
    ...noticeOfRedRollup,
    body: noticeOfRedRollup.body!.replace(`\n${STALE_MARKER}`, ''),
  };
  const afterStaleWent = {
    labels: [CHANGELOG_LABEL],
    comments: [noticeWithoutStale, commentOfPersonYesterday],
  };
  const withNameOfStale = pullRequest({
    ...afterStaleWent,
    statusCheckRollup: 'FAILURE',
    comments: [noticeOfRedRollup, commentOfPersonYesterday],
  });

  assert.deepEqual(changesOf(withNameOfStale, plan(withNameOfStale)), [
    { kind: 'edit comment', id: 'c1', body: noticeWithoutStale.body },
  ]);
  assert.deepEqual(changes(pullRequest({ ...afterStaleWent, statusCheckRollup: 'FAILURE' })), []);
  assert.deepEqual(changes(pullRequest({ ...afterStaleWent, statusCheckRollup: 'SUCCESS' })), [
    'edit comment c1',
  ]);
});

test('a pull request that owes a push does not get the resolved text, and its notice of something else is edited', () => {
  // The notice reported a missing issue, which the author has linked since.
  // The rollup is red on a pull request with a changelog label.
  const pr = pullRequest({
    statusCheckRollup: 'FAILURE',
    labels: [CHANGELOG_LABEL, 'missing-issue', 'waiting-for-author'],
    labelEvents: carrying(3, 'missing-issue', 'waiting-for-author').labelEvents,
    comments: [reconcilerComment('c1', 3, EARLIER_NOTICE)],
  });

  assert.deepEqual(changes(pr), [
    'remove label missing-issue',
    'remove label waiting-for-author',
    'edit comment c1',
  ]);
});

test('a stale pull request whose changelog label a maintainer removed owes no push and gets the resolved text', () => {
  // The rules ignore a red rollup on a pull request without a changelog
  // label, so `author_owes_push` does not hold although the rollup is red.
  const pr = pullRequest({ ...staleFor(withRedRollup), labels: ['stale'] });

  assert.deepEqual(changes(pr), ['remove label stale', 'edit comment c1']);
});

test('the comment of a quiet pull request without an issue lists both reasons and one deadline', () => {
  assert.equal(
    plan(
      pullRequest({
        ...withoutIssue,
        ...quietFor(30),
        ...carrying(30, 'missing-issue', 'waiting-for-author'),
      }),
    ).comment,
    [
      LIFECYCLE_COMMENT_MARKER,
      '@contributor, this pull request needs attention.',
      '',
      '- This pull request must link an open issue that is labelled `help wanted`: no issue is linked. Write `Fixes #123` in the description if this pull request completes the issue, or `Part of #123` if it delivers one part of it. See the [linked issue policy](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md#link-each-pull-request-to-an-issue).',
      '- No person has commented on this pull request or pushed to it for 14 days.',
      '',
      'This pull request is closed 7 days after it was labelled `stale`, unless someone comments or pushes before that.',
      '',
      APPEAL,
      OWED_ISSUE_MARKER,
      STALE_MARKER,
    ].join('\n'),
  );
});

test('a comment of a bot is no activity on an idle pull request', () => {
  const pr = pullRequest({
    ...quietAfterMaintainerSpoke,
    ...carrying(15, 'waiting-for-author'),
    comments: [
      ...quietAfterMaintainerSpoke.comments,
      { author: 'codecov', authorIsBot: true, createdAt: daysAgo(2), id: 'c1', isMinimized: false },
    ],
  });
  assert.deepEqual(changes(pr), ['add label stale', 'create comment']);
});

test('a pull request that carries do-not-expire is told and is neither stale nor closed', () => {
  const pr = pullRequest({
    ...quietAfterMaintainerSpoke,
    labels: ['do-not-expire', 'waiting-for-author'],
    labelEvents: carrying(15, 'waiting-for-author').labelEvents,
  });
  assert.deepEqual(changes(pr), ['create comment']);
  assert.doesNotMatch(plan(pr).comment!, /closed/);
});

test('an idle pull request is closed 7 days after it was labelled stale', () => {
  const carryingStaleFor = (days: number): PullRequest =>
    pullRequest({
      ...quietAfterMaintainerSpoke,
      ...carryingFor({ stale: days, 'waiting-for-author': 15 }),
    });
  assert.deepEqual(changes(carryingStaleFor(8)), ['create comment', 'close']);
  assert.deepEqual(changes(carryingStaleFor(6)), ['create comment']);

  const longerNotice = plan(carryingStaleFor(15), [], {
    ...DEFAULT_POLICY_AGES,
    idleCloseDays: 20,
  });
  assert.equal(longerNotice.shouldClose, false);
  assert.match(longerNotice.comment!, /closed 20 days after it was labelled `stale`/);

  // The same notice period closes a pull request that is idle because it
  // needs an issue.
  const withoutIssueAndLongerNotice = plan(pullRequest(expiredWithoutIssue), [], {
    ...DEFAULT_POLICY_AGES,
    idleCloseDays: 20,
  });
  assert.equal(plan(pullRequest(expiredWithoutIssue)).shouldClose, true);
  assert.equal(withoutIssueAndLongerNotice.shouldClose, false);
});

test('a pull request on which a maintainer spoke 5 days ago is told and is not stale yet', () => {
  const pr = pullRequest({
    comments: [{ ...quietAfterMaintainerSpoke.comments[0]!, createdAt: daysAgo(5) }],
    commits: quietAfterMaintainerSpoke.commits,
  });
  assert.deepEqual(changes(pr), ['add label waiting-for-author', 'create comment']);
});

test('two review threads in which a reviewer replied after the author are named as waiting for the author', () => {
  const threadWithReplyAfterAuthor = {
    isResolved: false,
    resolvedBy: null,
    comments: [
      { author: 'reviewer', createdAt: daysAgo(3) },
      { author: 'contributor', createdAt: daysAgo(2) },
      { author: 'reviewer', createdAt: daysAgo(1) },
    ],
  };
  const pr = pullRequest({
    reviewThreads: [threadWithReplyAfterAuthor, threadWithReplyAfterAuthor],
  });
  assert.match(
    plan(pr).comment!,
    /- 2 review threads wait for the author: the newest comment in each is not the author's\. Answer each one or resolve it/,
  );
});

test('a review thread of a bot that the author left unanswered makes a quiet pull request stale', () => {
  const pr = pullRequest({
    commits: quietAfterMaintainerSpoke.commits,
    reviewThreads: [
      {
        isResolved: false,
        resolvedBy: null,
        comments: [{ author: 'copilot-pull-request-reviewer', createdAt: daysAgo(29) }],
      },
    ],
    ...carrying(29, 'waiting-for-author'),
  });
  assert.deepEqual(changes(pr), LABEL_AND_NOTICE_OF_STALE);
  assert.match(
    plan(pr).comment!,
    /- 1 review thread waits for the author: the newest comment in it is not the author's\. Answer each one or resolve it/,
  );

  const prWithAnsweredThread = {
    ...pr,
    reviewThreads: [
      {
        ...pr.reviewThreads![0]!,
        comments: [
          ...pr.reviewThreads![0]!.comments,
          { author: 'contributor', createdAt: daysAgo(28) },
        ],
      },
    ],
  };
  assert.deepEqual(changes(prWithAnsweredThread), ['remove label waiting-for-author']);
});

test('the younger of two pull requests of one issue is labelled duplicate', () => {
  const older = pullRequest({ number: 1, createdAt: daysAgo(20) });
  const younger = pullRequest({ number: 2, createdAt: daysAgo(10) });
  assert.deepEqual(changes(older, [younger]), []);
  assert.deepEqual(changes(younger, [older]), [
    'add label duplicate',
    'add label waiting-for-author',
    'create comment',
  ]);
});

const partOfApprovedIssue = { ...approvedIssue, isFromPartOfReference: true as const };
const partOfUnapprovedIssue = { ...unapprovedIssue, isFromPartOfReference: true as const };

const casesOfPartOfReference: { name: string; pr: PullRequest; changes: string[] }[] = [
  {
    name: 'a pull request that is part of an approved issue needs no other issue',
    pr: pullRequest({ body: 'Towards #100', linkedIssues: [partOfApprovedIssue] }),
    changes: [],
  },
  {
    name: 'a pull request that is part of an issue without help wanted gets unapproved-issue',
    pr: pullRequest({ body: 'Towards #101', linkedIssues: [partOfUnapprovedIssue] }),
    changes: ['add label unapproved-issue', 'add label waiting-for-author', 'create comment'],
  },
  {
    name: 'a pull request that is part of a closed issue gets missing-issue',
    pr: pullRequest({
      body: 'Part of #100',
      linkedIssues: [{ ...partOfApprovedIssue, state: 'CLOSED' }],
    }),
    changes: ['add label missing-issue', 'add label waiting-for-author', 'create comment'],
  },
];

for (const { name, pr, changes: expected } of casesOfPartOfReference) {
  test(name, () => {
    assert.deepEqual(changes(pr), expected);
  });
}

test('two pull requests that are part of one issue are not duplicates', () => {
  const older = pullRequest({
    number: 1,
    createdAt: daysAgo(20),
    linkedIssues: [partOfApprovedIssue],
  });
  const younger = pullRequest({
    number: 2,
    createdAt: daysAgo(10),
    linkedIssues: [partOfApprovedIssue],
  });
  assert.deepEqual(changes(older, [younger]), []);
  assert.deepEqual(changes(younger, [older]), []);
});

test('a pull request that is part of an issue is no duplicate of the one that closes it', () => {
  const closing = pullRequest({ number: 1, createdAt: daysAgo(20) });
  const partOf = pullRequest({
    number: 2,
    createdAt: daysAgo(10),
    linkedIssues: [partOfApprovedIssue],
  });
  assert.deepEqual(changes(partOf, [closing]), []);
  assert.deepEqual(changes(closing, [partOf]), []);
});

test('a pull request that closes one issue and is part of another is a duplicate only through the issue it closes', () => {
  const pr = pullRequest({
    number: 3,
    createdAt: daysAgo(10),
    body: 'Fixes #101. Part of #100',
    linkedIssues: [unapprovedIssue, partOfApprovedIssue],
  });
  const olderThatClosesThePartOfIssue = pullRequest({ number: 1, createdAt: daysAgo(20) });
  const olderThatClosesTheSameIssue = pullRequest({
    number: 2,
    createdAt: daysAgo(20),
    linkedIssues: [unapprovedIssue],
  });

  // The approved issue of the part-of reference satisfies the linked-issue
  // policy, although the issue that the pull request closes is not approved.
  assert.deepEqual(changes(pr), []);
  assert.deepEqual(changes(pr, [olderThatClosesThePartOfIssue]), []);
  assert.deepEqual(changes(pr, [olderThatClosesTheSameIssue]), [
    'add label duplicate',
    'add label waiting-for-author',
    'create comment',
  ]);
});
