import assert from 'node:assert/strict';
import test from 'node:test';

import { LIFECYCLE_COMMENT_MARKER } from '../policy-comments.js';
import type { BaseFactValue } from '../rules/model.js';
import type { PredicateContext, PullRequest } from '../types.js';
import { maintainerSpokeLastPredicate, maintainerTookPartPredicate } from './authors_turn.js';

const NOW = new Date('2026-11-01T00:00:00Z');

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

const context: PredicateContext = {
  now: NOW,
  openPullRequests: {
    pullRequests: [],
    quotaExemptLogins: new Set(),
    collaborators: {
      'example/repo': { 'maintainer-a': 'WRITE', 'maintainer-c': 'ADMIN', 'contributor-b': 'READ' },
    },
  },
};

type Conversation = Partial<Pick<PullRequest, 'author' | 'comments' | 'reviews'>>;

function pullRequest(conversation: Conversation): PullRequest {
  return {
    repo: { owner: 'example', name: 'repo' },
    author: { login: 'contributor-b', typename: 'User' },
    comments: [],
    reviews: [],
    commits: [],
    ...conversation,
  } as unknown as PullRequest;
}

function holds(value: BaseFactValue): boolean {
  return typeof value === 'boolean' ? value : value.holds;
}

function reviewOf(
  author: string,
  state: PullRequest['reviews'][number]['state'],
): Pick<PullRequest, 'reviews'> {
  return { reviews: [{ author, state, submittedAt: daysAgo(3) }] };
}

const tookPartCases: Array<[string, Conversation, boolean]> = [
  ['commented', { comments: [{ author: 'maintainer-a', createdAt: daysAgo(3) }] }, true],
  ['approved', reviewOf('maintainer-a', 'APPROVED'), true],
  ['reviewed with comments', reviewOf('maintainer-a', 'COMMENTED'), true],
  [
    'is the author and commented',
    {
      author: { login: 'maintainer-c', typename: 'User' },
      comments: [{ author: 'maintainer-c', createdAt: daysAgo(3) }],
    },
    false,
  ],
  [
    'posted only a policy comment',
    {
      comments: [
        {
          author: 'maintainer-a',
          createdAt: daysAgo(3),
          body: `${LIFECYCLE_COMMENT_MARKER}\nThis pull request needs attention.`,
        },
      ],
    },
    false,
  ],
  [
    'did nothing, and an outside contributor commented and reviewed',
    {
      comments: [{ author: 'contributor-d', createdAt: daysAgo(3) }],
      ...reviewOf('contributor-d', 'COMMENTED'),
    },
    false,
  ],
];

for (const [activity, conversation, expected] of tookPartCases) {
  test(`a maintainer who ${activity} ${expected ? 'took' : 'did not take'} part`, () => {
    assert.equal(holds(maintainerTookPartPredicate(pullRequest(conversation), context)), expected);
  });
}

test('a maintainer whom the author answered took part and did not speak last', () => {
  const pr = pullRequest({
    comments: [
      { author: 'maintainer-a', createdAt: daysAgo(3) },
      { author: 'contributor-b', createdAt: daysAgo(2) },
    ],
  });

  assert.equal(holds(maintainerTookPartPredicate(pr, context)), true);
  assert.equal(holds(maintainerSpokeLastPredicate(pr, context)), false);
});
