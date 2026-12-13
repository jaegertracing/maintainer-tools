import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createGraphqlClient, type PullRequest } from '@jaegertracing/maintainer-tools-checks';
import { retryRequest } from '../../packages/checks/src/retry.js';

test('GraphQL retries a GOAWAY transport failure and returns the response', async (t) => {
  const requests: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: { body: unknown }) => {
    requests.push(init.body);
    if (requests.length === 1) {
      throw new Error('HTTP/2: "GOAWAY" frame received with code 0');
    }
    return new Response(JSON.stringify({ data: { viewer: { login: 'maintainer' } } }), {
      headers: { 'content-type': 'application/json' },
    });
  });
  assert.equal(await createGraphqlClient('test-token').fetchViewerLogin(), 'maintainer');
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
});

test('the usage counts the requests and the points that each budget lost', async (t) => {
  // The responses alternate between two budgets, as those of GitHub do, and
  // the last two of the first budget arrive in the reverse order.
  const budgetOfResponses: Array<[resetTime: string, used: string, remaining: string]> = [
    ['1000', '690', '4310'],
    ['1250', '186', '4814'],
    ['1000', '712', '4288'],
    ['1250', '188', '4812'],
    ['1000', '701', '4299'],
  ];
  t.mock.method(globalThis, 'fetch', async () => {
    const [resetTime, used, remaining] = budgetOfResponses.shift()!;
    return new Response(JSON.stringify({ data: { viewer: { login: 'maintainer' } } }), {
      headers: {
        'content-type': 'application/json',
        'x-ratelimit-reset': resetTime,
        'x-ratelimit-used': used,
        'x-ratelimit-remaining': remaining,
      },
    });
  });
  const client = createGraphqlClient('test-token');
  assert.deepEqual(client.usage(), { requests: 0, pointsSpent: 0 });
  for (let request = 0; request < 5; request++) await client.fetchViewerLogin();

  assert.deepEqual(client.usage(), { requests: 5, pointsSpent: 24, pointsRemaining: 4288 });
});

test('the usage counts a request that GitHub refused', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(JSON.stringify({ message: 'Bad credentials' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
  );
  const client = createGraphqlClient('test-token');
  await assert.rejects(client.fetchViewerLogin());

  assert.deepEqual(client.usage(), { requests: 1, pointsSpent: 0 });
});

for (const status of [500, 502, 503, 504]) {
  test(`retries status ${status} with bounded backoff and preserves the final error`, async () => {
    const error = Object.assign(new Error('unavailable'), { status });
    let attempts = 0;
    const delays: number[] = [];
    await assert.rejects(
      retryRequest(
        async () => {
          attempts++;
          throw error;
        },
        async (delay) => {
          delays.push(delay);
        },
      ),
      (actual) => actual === error,
    );
    assert.equal(attempts, 3);
    assert.deepEqual(delays, [1000, 2000]);
  });
}

for (const error of [
  ...[400, 401, 403, 404, 422, 429].map((status) =>
    Object.assign(new Error('rejected'), { status }),
  ),
  new Error('GraphQL validation failed'),
  Object.assign(new Error('aborted'), { name: 'AbortError', status: 500 }),
]) {
  test(`does not retry ${error.name}: ${'status' in error ? error.status : error.message}`, async () => {
    let attempts = 0;
    await assert.rejects(
      retryRequest(
        async () => {
          attempts++;
          throw error;
        },
        async () => {
          assert.fail('must not sleep');
        },
      ),
      (actual) => actual === error,
    );
    assert.equal(attempts, 1);
  });
}

// mockGraphqlResponses() replaces `fetch` so that each GraphQL request
// receives the next entry of `responses`. It returns the query and the
// variables of the requests, in the order in which they were sent.
function mockGraphqlResponses(t: TestContext, responses: unknown[]): GraphqlRequest[] {
  const requests: GraphqlRequest[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: { body: string }) => {
    const response = responses[requests.length];
    requests.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ data: response }), {
      headers: { 'content-type': 'application/json' },
    });
  });
  return requests;
}

interface GraphqlRequest {
  query: string;
  variables: Record<string, unknown>;
}

test('a pull request carries its linked issues, the text of a comment only when it is a policy comment, and the login of the author of each commit', async (t) => {
  const noNodes = { nodes: [] };
  const commitNode = (oid: string, author: object | null) => ({
    commit: {
      oid,
      messageHeadline: 'Fix the thing',
      messageBody: '',
      committedDate: '2026-09-10T08:00:00Z',
      author,
      statusCheckRollup: null,
      parents: { totalCount: 1 },
    },
  });
  mockGraphqlResponses(t, [
    {
      repository: {
        pullRequest: {
          number: 7,
          title: 'Fix the thing',
          url: 'https://github.com/example/repo/pull/7',
          isDraft: false,
          mergeable: 'MERGEABLE',
          createdAt: '2026-09-10T08:00:00Z',
          updatedAt: '2026-09-18T08:00:00Z',
          additions: 1,
          deletions: 0,
          changedFiles: 1,
          authorAssociation: 'CONTRIBUTOR',
          author: { login: 'contributor', __typename: 'User' },
          body: 'Resolves #3',
          labels: noNodes,
          files: noNodes,
          reviewRequests: noNodes,
          reviews: {
            nodes: [
              {
                author: { login: 'copilot-pull-request-reviewer', __typename: 'Bot' },
                state: 'COMMENTED',
                submittedAt: '2026-09-11T09:00:00Z',
                url: 'https://github.com/example/repo/pull/7#pullrequestreview-1',
                body: '',
                commit: { oid: 'c3' },
              },
              {
                author: { login: 'maintainer', __typename: 'User' },
                state: 'CHANGES_REQUESTED',
                submittedAt: '2026-09-11T10:00:00Z',
                url: 'https://github.com/example/repo/pull/7#pullrequestreview-2',
                body: '',
                commit: null,
              },
              {
                author: null,
                state: 'COMMENTED',
                submittedAt: '2026-09-11T11:00:00Z',
                url: 'https://github.com/example/repo/pull/7#pullrequestreview-3',
                body: '',
              },
            ],
          },
          reviewThreads: {
            totalCount: 0,
            pageInfo: { hasNextPage: false, endCursor: null },
            ...noNodes,
          },
          comments: {
            nodes: [
              {
                id: 'IC_1',
                author: { login: 'maintainer', __typename: 'User' },
                createdAt: '2026-09-11T08:00:00Z',
                body: '<!-- jaeger-pr-linked-issue -->\nThis PR links no approved issue.',
                isMinimized: true,
              },
              {
                id: 'IC_2',
                author: { login: 'contributor', __typename: 'User' },
                createdAt: '2026-09-12T08:00:00Z',
                body: 'I linked the issue.',
                isMinimized: false,
              },
              {
                id: 'IC_3',
                author: { login: 'github-actions', __typename: 'Bot' },
                createdAt: '2026-09-13T08:00:00Z',
                body: 'This PR is currently **on hold**.',
                isMinimized: false,
              },
            ],
          },
          timelineItems: {
            nodes: [
              {
                __typename: 'LabeledEvent',
                createdAt: '2026-09-11T08:00:00Z',
                label: { name: 'missing-issue' },
              },
              {
                __typename: 'UnlabeledEvent',
                createdAt: '2026-09-12T09:00:00Z',
                label: { name: 'missing-issue' },
              },
            ],
          },
          closingIssuesReferences: {
            nodes: [
              {
                number: 3,
                state: 'OPEN',
                title: 'The thing is broken',
                author: { login: 'reporter' },
                repository: { name: 'repo', owner: { login: 'example' } },
                labels: { nodes: [{ name: 'help wanted' }, { name: 'bug' }] },
              },
              {
                number: 4,
                state: 'CLOSED',
                title: 'An issue of a deleted account',
                author: null,
                repository: { name: 'repo', owner: { login: 'example' } },
                labels: { nodes: [] },
              },
            ],
          },
          commits: {
            nodes: [
              commitNode('a1', { email: 'c@example.com', user: { login: 'contributor' } }),
              commitNode('b2', { email: 'unknown@example.com', user: null }),
              commitNode('c3', null),
            ],
          },
          headCommit: noNodes,
        },
      },
    },
  ]);

  const pr = await createGraphqlClient('test-token').fetchPullRequest('example', 'repo', 7);

  assert.deepEqual(pr.linkedIssues, [
    {
      owner: 'example',
      repo: 'repo',
      number: 3,
      state: 'OPEN',
      title: 'The thing is broken',
      author: 'reporter',
      labels: ['help wanted', 'bug'],
    },
    {
      owner: 'example',
      repo: 'repo',
      number: 4,
      state: 'CLOSED',
      title: 'An issue of a deleted account',
      author: null,
      labels: [],
    },
  ]);
  assert.deepEqual(pr.comments, [
    {
      author: 'maintainer',
      createdAt: '2026-09-11T08:00:00Z',
      body: '<!-- jaeger-pr-linked-issue -->\nThis PR links no approved issue.',
      id: 'IC_1',
      isMinimized: true,
      authorIsBot: false,
    },
    {
      author: 'contributor',
      createdAt: '2026-09-12T08:00:00Z',
      id: 'IC_2',
      isMinimized: false,
      authorIsBot: false,
    },
    {
      author: 'github-actions',
      createdAt: '2026-09-13T08:00:00Z',
      body: 'This PR is currently **on hold**.',
      id: 'IC_3',
      isMinimized: false,
      authorIsBot: true,
    },
  ]);
  assert.deepEqual(
    pr.reviews.map((review) => [review.author, review.authorIsBot, review.commitSha]),
    [
      ['copilot-pull-request-reviewer', true, 'c3'],
      // A review whose commit was removed from the branch has none.
      ['maintainer', false, undefined],
      [null, false, undefined],
    ],
  );
  assert.deepEqual(pr.labelEvents, [
    { label: 'missing-issue', event: 'labeled', at: '2026-09-11T08:00:00Z' },
    { label: 'missing-issue', event: 'unlabeled', at: '2026-09-12T09:00:00Z' },
  ]);
  assert.deepEqual(
    pr.commits.map((commit) => commit.authorLogin),
    ['contributor', null, null],
  );
});

test('the collaborators of a repository are read from every page', async (t) => {
  const page = (login: string, permission: string, endCursor: string | null) => ({
    repository: {
      collaborators: {
        pageInfo: { hasNextPage: endCursor !== null, endCursor },
        edges: [{ permission, node: { login } }],
      },
    },
  });
  const requests = mockGraphqlResponses(t, [
    page('alice', 'ADMIN', 'cursor-1'),
    page('bob', 'READ', null),
  ]);

  assert.deepEqual(await createGraphqlClient('test-token').fetchCollaborators('example', 'repo'), {
    alice: 'ADMIN',
    bob: 'READ',
  });
  assert.deepEqual(
    requests.map(({ variables }) => variables.cursor),
    [null, 'cursor-1'],
  );
});

test('a repository without a list of collaborators is an error', async (t) => {
  mockGraphqlResponses(t, [{ repository: { collaborators: null } }]);

  await assert.rejects(
    createGraphqlClient('test-token').fetchCollaborators('example', 'repo'),
    /no list of collaborators for example\/repo/,
  );
});

interface CheckContextsPage {
  nodes: object[];
  // The cursor of the next page, or null on the last page.
  endCursor: string | null;
}

function checkContextsOf({ nodes, endCursor }: CheckContextsPage): object {
  return {
    statusCheckRollup: {
      contexts: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes },
    },
  };
}

// The response to the query of pull request 7, whose head commit has the
// check contexts of `page` and nothing else.
function pullRequestWithCheckContexts(page: CheckContextsPage): object {
  const noNodes = { nodes: [] };
  return {
    repository: {
      pullRequest: {
        number: 7,
        author: null,
        body: null,
        labels: noNodes,
        files: noNodes,
        reviewRequests: noNodes,
        reviews: noNodes,
        reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, ...noNodes },
        comments: noNodes,
        timelineItems: noNodes,
        closingIssuesReferences: noNodes,
        commits: noNodes,
        headCommit: { nodes: [{ commit: { id: 'C_head', ...checkContextsOf(page) } }] },
      },
    },
  };
}

// What every query that reads check contexts selects. The canned responses
// carry these fields whatever the query asks for, so the test compares the
// text of the query too.
const CHECK_CONTEXT_SELECTIONS = [
  /contexts\(first: 100, after: \$checkContextsCursor\) \{\s+pageInfo \{ hasNextPage endCursor \}/,
  /\.\.\. on CheckRun \{ name conclusion startedAt databaseId isRequired\(pullRequestNumber: \$number\) \}/,
  /\.\.\. on StatusContext \{ context state createdAt isRequired\(pullRequestNumber: \$number\) \}/,
];
// The query of the pull request selects the id of the head commit, which the
// query of a further page addresses the commit by.
const HEAD_COMMIT_ID_SELECTION = /headCommit: commits\(last: 1\) \{\s+nodes \{\s+commit \{\s+id\s/;

const CHECK_CONTEXT_CASES: readonly {
  name: string;
  pages: CheckContextsPage[];
  expectedCheckRuns: PullRequest['headCheckRuns'];
  expectedVariables: Record<string, unknown>[];
}[] = [
  {
    name: 'carry whether each check run and each status is required',
    pages: [
      {
        nodes: [
          {
            __typename: 'CheckRun',
            name: 'unit',
            conclusion: 'FAILURE',
            startedAt: '2026-09-18T08:01:00Z',
            databaseId: 101,
            isRequired: true,
          },
          {
            __typename: 'CheckRun',
            name: 'e2e',
            conclusion: null,
            startedAt: null,
            databaseId: null,
            isRequired: false,
          },
          {
            __typename: 'StatusContext',
            context: 'codecov/patch',
            state: 'ERROR',
            createdAt: '2026-09-18T08:02:00Z',
            isRequired: true,
          },
          {
            __typename: 'StatusContext',
            context: 'netlify',
            state: 'PENDING',
            createdAt: '2026-09-18T08:03:00Z',
            isRequired: false,
          },
        ],
        endCursor: null,
      },
    ],
    expectedCheckRuns: [
      {
        kind: 'CheckRun',
        name: 'unit',
        conclusion: 'failure',
        isRequired: true,
        startedAt: '2026-09-18T08:01:00Z',
        databaseId: 101,
      },
      {
        kind: 'CheckRun',
        name: 'e2e',
        conclusion: null,
        isRequired: false,
        startedAt: null,
        databaseId: null,
      },
      {
        kind: 'StatusContext',
        name: 'codecov/patch',
        conclusion: 'failure',
        isRequired: true,
        startedAt: '2026-09-18T08:02:00Z',
      },
      {
        kind: 'StatusContext',
        name: 'netlify',
        conclusion: null,
        isRequired: false,
        startedAt: '2026-09-18T08:03:00Z',
      },
    ],
    expectedVariables: [{ owner: 'example', repo: 'repo', number: 7 }],
  },
  {
    name: 'are read from every page',
    pages: [
      {
        nodes: [
          {
            __typename: 'CheckRun',
            name: 'unit',
            conclusion: 'SUCCESS',
            startedAt: '2026-09-18T08:01:00Z',
            databaseId: 102,
            isRequired: false,
          },
        ],
        endCursor: 'cursor-1',
      },
      {
        nodes: [
          {
            __typename: 'CheckRun',
            name: 'lint',
            conclusion: 'SUCCESS',
            startedAt: '2026-09-18T08:02:00Z',
            databaseId: 103,
            isRequired: false,
          },
        ],
        endCursor: 'cursor-2',
      },
      {
        nodes: [
          {
            __typename: 'StatusContext',
            context: 'codecov/patch',
            state: 'FAILURE',
            createdAt: '2026-09-18T08:03:00Z',
            isRequired: true,
          },
        ],
        endCursor: null,
      },
    ],
    expectedCheckRuns: [
      {
        kind: 'CheckRun',
        name: 'unit',
        conclusion: 'success',
        isRequired: false,
        startedAt: '2026-09-18T08:01:00Z',
        databaseId: 102,
      },
      {
        kind: 'CheckRun',
        name: 'lint',
        conclusion: 'success',
        isRequired: false,
        startedAt: '2026-09-18T08:02:00Z',
        databaseId: 103,
      },
      {
        kind: 'StatusContext',
        name: 'codecov/patch',
        conclusion: 'failure',
        isRequired: true,
        startedAt: '2026-09-18T08:03:00Z',
      },
    ],
    expectedVariables: [
      { owner: 'example', repo: 'repo', number: 7 },
      { commitId: 'C_head', number: 7, checkContextsCursor: 'cursor-1' },
      { commitId: 'C_head', number: 7, checkContextsCursor: 'cursor-2' },
    ],
  },
];

for (const { name, pages, expectedCheckRuns, expectedVariables } of CHECK_CONTEXT_CASES) {
  test(`the check contexts of the head commit ${name}`, async (t) => {
    const [firstPage, ...laterPages] = pages;
    const requests = mockGraphqlResponses(t, [
      pullRequestWithCheckContexts(firstPage!),
      ...laterPages.map((page) => ({ node: checkContextsOf(page) })),
    ]);

    const pr = await createGraphqlClient('test-token').fetchPullRequest('example', 'repo', 7);

    assert.deepEqual(pr.headCheckRuns, expectedCheckRuns);
    assert.deepEqual(
      requests.map(({ variables }) => variables),
      expectedVariables,
    );
    assert.match(requests[0]!.query, HEAD_COMMIT_ID_SELECTION);
    for (const { query } of requests) {
      for (const selection of CHECK_CONTEXT_SELECTIONS) {
        assert.match(query, selection);
      }
    }
  });
}

test('a head commit that GitHub does not return for a further page of check contexts is an error', async (t) => {
  mockGraphqlResponses(t, [
    pullRequestWithCheckContexts({ nodes: [], endCursor: 'cursor-1' }),
    { node: null },
  ]);

  await assert.rejects(
    createGraphqlClient('test-token').fetchPullRequest('example', 'repo', 7),
    /no head commit for the check contexts of example\/repo#7/,
  );
});

test('the list of open pull requests carries the mergeable state of each', async (t) => {
  const node = (number: number, mergeable: PullRequest['mergeable']) => ({
    number,
    updatedAt: '2026-05-01T00:00:00Z',
    mergeable,
    closingIssuesReferences: { nodes: [] },
    commits: { nodes: [{ commit: { oid: 'abc', statusCheckRollup: null } }] },
  });
  const requests = mockGraphqlResponses(t, [
    {
      repository: {
        pullRequests: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [node(1, 'CONFLICTING'), node(2, 'UNKNOWN')],
        },
      },
    },
  ]);

  const summaries = await createGraphqlClient('test-token').listOpenPRs('example', 'repo');

  assert.deepEqual(
    summaries.map(({ number, mergeable }) => [number, mergeable]),
    [
      [1, 'CONFLICTING'],
      [2, 'UNKNOWN'],
    ],
  );
  assert.match(requests[0]!.query, /updatedAt\s+mergeable/);
});

test('the list of open pull requests with a label asks for the mergeable state of each', async (t) => {
  const requests = mockGraphqlResponses(t, [
    {
      repository: {
        pullRequests: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
        },
      },
    },
  ]);

  await createGraphqlClient('test-token').listOpenPRsByLabel('example', 'repo', 'stale');

  assert.match(requests[0]!.query, /updatedAt\s+mergeable/);
});
