import assert from 'node:assert/strict';
import test from 'node:test';

import {
  announcementMarker,
  commitMarker,
  isPolicyComment,
  LIFECYCLE_COMMENT_MARKER,
  policyCommentsOf,
} from './policy-comments.js';
import type { PullRequest } from './types.js';

const STALE_NOTICE = 'This pull request has been automatically marked as stale.';

// Whether the reconciler reads the one comment of a pull request as a
// policy comment.
function isReadAsPolicyComment(author: string, authorIsBot: boolean, body: string): boolean {
  const pr = {
    comments: [{ id: 'c1', author, authorIsBot, createdAt: '2026-06-01T00:00:00Z', body }],
  } as unknown as PullRequest;
  return policyCommentsOf(pr).length === 1;
}

const commentsWithoutMarker: Array<[string, string, boolean, string, boolean]> = [
  [
    'the on-hold notice of the quota workflow',
    'github-actions',
    true,
    'This PR is currently **on hold**.',
    true,
  ],
  ['the unlock notice of the quota workflow', 'github-actions', true, 'PR quota unlocked!', true],
  ['the notice of actions/stale', 'github-actions', true, STALE_NOTICE, true],
  ['another comment of the bot of GitHub Actions', 'github-actions', true, 'CI summary', false],
  ['a person who quotes the stale notice', 'contributor', false, `> ${STALE_NOTICE}`, false],
  ['another bot that quotes the stale notice', 'codecov', true, `> ${STALE_NOTICE}`, false],
];

for (const [comment, author, authorIsBot, body, expected] of commentsWithoutMarker) {
  test(`${comment} is ${expected ? '' : 'not '}read as a policy comment`, () => {
    assert.equal(isReadAsPolicyComment(author, authorIsBot, body), expected);
  });
}

test('a policy comment names the commit and the announced facts of its markers, and a comment without a marker names none', () => {
  const commentWith = (id: string, body: string) => ({
    id,
    author: 'github-actions',
    authorIsBot: true,
    createdAt: '2026-06-01T00:00:00Z',
    body,
  });
  const notice = `${LIFECYCLE_COMMENT_MARKER}\nThis pull request needs attention.`;
  const pr = {
    comments: [
      commentWith(
        'c1',
        [
          notice,
          announcementMarker('merge_conflict'),
          announcementMarker('another_fact'),
          commitMarker('abc1234'),
        ].join('\n'),
      ),
      commentWith('c2', notice),
    ],
  } as unknown as PullRequest;

  assert.equal(commitMarker('abc1234'), '<!-- jaeger-pr-lifecycle-commit: abc1234 -->');
  assert.equal(
    announcementMarker('merge_conflict'),
    '<!-- jaeger-pr-lifecycle-announces: merge_conflict -->',
  );
  assert.deepEqual(
    policyCommentsOf(pr).map(({ id, commitSha, announcedNames }) => [
      id,
      commitSha,
      announcedNames,
    ]),
    [
      ['c1', 'abc1234', ['merge_conflict', 'another_fact']],
      ['c2', undefined, []],
    ],
  );
});

const policyCommentCases: Array<[string, string, boolean]> = [
  [
    'a comment with the marker of pr-linked-issue',
    '<!-- jaeger-pr-linked-issue -->\nThis PR is not linked to an issue.',
    true,
  ],
  [
    'a comment with the marker of pr-duplicates',
    'Another PR closes this issue.\n<!-- jaeger-pr-per-issue-limit -->',
    true,
  ],
  [
    'a comment that quotes the stale notice',
    '> This pull request has been automatically marked as stale.\nI am still working on it.',
    false,
  ],
  ['a comment with another marker', '<!-- ci-summary-report -->\nCI summary', false],
  ['a comment without a marker', 'Thanks, I pushed a fix for the stale cache.', false],
];

for (const [comment, body, expected] of policyCommentCases) {
  test(`${comment} is ${expected ? '' : 'not '}a policy comment`, () => {
    assert.equal(isPolicyComment(body), expected);
  });
}
