import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  createGraphqlClient,
  type LinkedIssue,
  type PullRequest,
} from '@jaegertracing/maintainer-tools-checks';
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
// receives the next entry of `responses`. An entry is the whole body of a
// response, because GitHub returns some errors beside the data. It returns
// the query and the variables of the requests, in the order in which they
// were sent.
function mockGraphqlResponses(t: TestContext, responses: object[]): GraphqlRequest[] {
  const requests: GraphqlRequest[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: { body: string }) => {
    const response = responses[requests.length];
    requests.push(JSON.parse(init.body));
    return new Response(JSON.stringify(response), {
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
  const noNodes = {
    totalCount: 0,
    pageInfo: { hasPreviousPage: false, startCursor: null },
    nodes: [],
  };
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
      data: {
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
              totalCount: 3,
              pageInfo: { hasPreviousPage: false, startCursor: null },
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
            reviewThreads: noNodes,
            comments: {
              totalCount: 3,
              pageInfo: { hasPreviousPage: false, startCursor: null },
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
              totalCount: 2,
              pageInfo: { hasPreviousPage: false, startCursor: null },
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
              totalCount: 3,
              pageInfo: { hasPreviousPage: false, startCursor: null },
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

function mockPermissionResponse(
  t: TestContext,
  status: number,
  body: object,
  headers: Record<string, string> = {},
): string[] {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    urls.push(String(url));
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  });
  return urls;
}

const permissionsOfRoles: [permission: string, roleName: string, expected: string][] = [
  ['admin', 'admin', 'ADMIN'],
  ['write', 'maintain', 'MAINTAIN'],
  ['write', 'write', 'WRITE'],
  ['read', 'triage', 'TRIAGE'],
  ['read', 'read', 'READ'],
  ['write', 'release-manager', 'WRITE'],
  ['none', '', 'NONE'],
];

for (const [permission, roleName, expected] of permissionsOfRoles) {
  test(`an account with the role ${roleName} and the base role ${permission} has the permission ${expected}`, async (t) => {
    mockPermissionResponse(t, 200, { permission, role_name: roleName });

    assert.equal(
      await createGraphqlClient('test-token').fetchRepositoryPermission(
        'example',
        'repo',
        'maintainer-a',
      ),
      expected,
    );
  });
}

test('the permission of an account is asked by its login, a bot login included', async (t) => {
  const urls = mockPermissionResponse(t, 200, { permission: 'none', role_name: 'none' });

  await createGraphqlClient('test-token').fetchRepositoryPermission(
    'example',
    'repo',
    'renovate[bot]',
  );

  assert.deepEqual(urls, [
    'https://api.github.com/repos/example/repo/collaborators/renovate%5Bbot%5D/permission',
  ]);
});

test('a login that is not a user has no permission', async (t) => {
  mockPermissionResponse(t, 404, { message: 'Copilot is not a user', status: '404' });

  assert.equal(
    await createGraphqlClient('test-token').fetchRepositoryPermission('example', 'repo', 'Copilot'),
    'NONE',
  );
});

const refusedPermissionLookups: [name: string, status: number, message: string][] = [
  ['the rate limit is exceeded', 403, 'API rate limit exceeded for installation.'],
  ['the repository is not found', 404, 'Not Found'],
  ['the token is refused', 401, 'Bad credentials'],
];

for (const [name, status, message] of refusedPermissionLookups) {
  test(`a permission lookup fails and names the login when ${name}`, async (t) => {
    mockPermissionResponse(t, status, { message });

    await assert.rejects(
      createGraphqlClient('test-token').fetchRepositoryPermission(
        'example',
        'repo',
        'contributor-b',
      ),
      new RegExp(`permission of contributor-b in example/repo.*${status}.*${message}`),
    );
  });
}

test('a permission lookup is sent again after a transport failure and after a status 502', async (t) => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    if (requests === 1) throw new Error('HTTP/2: "GOAWAY" frame received with code 0');
    if (requests === 2) return new Response('Bad Gateway', { status: 502 });
    return new Response(JSON.stringify({ permission: 'admin', role_name: 'admin' }), {
      headers: { 'content-type': 'application/json' },
    });
  });
  const client = createGraphqlClient('test-token');

  assert.equal(await client.fetchRepositoryPermission('example', 'repo', 'maintainer-a'), 'ADMIN');
  assert.equal(requests, 3);
  assert.equal(client.usage().requests, 1);
});

test('an answer without a permission fails the lookup and names the login', async (t) => {
  mockPermissionResponse(t, 200, {});

  await assert.rejects(
    createGraphqlClient('test-token').fetchRepositoryPermission('example', 'repo', 'maintainer-a'),
    /permission of maintainer-a in example\/repo/,
  );
});

test('a permission without a known base role is an error', async (t) => {
  mockPermissionResponse(t, 200, { permission: 'owner', role_name: 'owner' });

  await assert.rejects(
    createGraphqlClient('test-token').fetchRepositoryPermission('example', 'repo', 'maintainer-a'),
    /permission of maintainer-a in example\/repo.*owner/,
  );
});

test('the usage counts a permission lookup and the budget that it was charged to', async (t) => {
  const budgetOfResponses: Array<[resource: string, used: string, remaining: string]> = [
    ['graphql', '10', '990'],
    ['core', '200', '800'],
    ['core', '201', '799'],
    ['graphql', '13', '987'],
  ];
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const [resource, used, remaining] = budgetOfResponses.shift()!;
    const isOfCopilot = String(url).includes('/collaborators/Copilot/');
    const body = String(url).endsWith('/graphql')
      ? { data: { viewer: { login: 'maintainer-a' } } }
      : isOfCopilot
        ? { message: 'Copilot is not a user' }
        : { permission: 'read', role_name: 'read' };
    return new Response(JSON.stringify(body), {
      status: isOfCopilot ? 404 : 200,
      headers: {
        'content-type': 'application/json',
        'x-ratelimit-resource': resource,
        'x-ratelimit-reset': '1000',
        'x-ratelimit-used': used,
        'x-ratelimit-remaining': remaining,
      },
    });
  });
  const client = createGraphqlClient('test-token');
  await client.fetchViewerLogin();
  await client.fetchRepositoryPermission('example', 'repo', 'contributor-b');
  assert.equal(await client.fetchRepositoryPermission('example', 'repo', 'Copilot'), 'NONE');
  await client.fetchViewerLogin();

  assert.deepEqual(client.usage(), { requests: 4, pointsSpent: 4, pointsRemaining: 799 });
});

interface CheckContextsPage {
  nodes: object[];
  // The cursor of the next page, or null on the last page.
  endCursor: string | null;
}

// The check contexts of a head commit, as GitHub returns one page of them.
function checkContextsOf(nodes: object[], totalCount: number, startCursor: string | null): object {
  return {
    statusCheckRollup: {
      contexts: {
        totalCount,
        pageInfo: { hasPreviousPage: startCursor !== null, startCursor },
        nodes,
      },
    },
  };
}

// The response to the query of pull request 7, whose head commit has the check
// contexts `contexts`, with the description `body` and nothing else.
function pullRequestWithCheckContexts(contexts: object, body: string | null = null): object {
  const noNodes = {
    totalCount: 0,
    pageInfo: { hasPreviousPage: false, startCursor: null },
    nodes: [],
  };
  return {
    data: {
      repository: {
        pullRequest: {
          number: 7,
          author: null,
          body,
          labels: noNodes,
          files: noNodes,
          reviewRequests: noNodes,
          reviews: noNodes,
          reviewThreads: noNodes,
          comments: noNodes,
          timelineItems: noNodes,
          closingIssuesReferences: noNodes,
          commits: noNodes,
          headCommit: { nodes: [{ commit: { id: 'C_head', ...contexts } }] },
        },
      },
    },
  };
}

// What every query that reads check contexts selects. The canned responses
// carry these fields whatever the query asks for, so the test compares the
// text of the query too.
const CHECK_CONTEXT_SELECTIONS = [
  /contexts\(last: 100(, before: \$cursor)?\) \{ totalCount pageInfo \{ hasPreviousPage startCursor \}/,
  /\.\.\. on CheckRun \{ name conclusion startedAt databaseId isRequired\(pullRequestNumber: 7\) \}/,
  /\.\.\. on StatusContext \{ context state createdAt isRequired\(pullRequestNumber: 7\) \}/,
];
// The query of the pull request selects the id of the head commit, which the
// query of a further page addresses the commit by.
const HEAD_COMMIT_ID_SELECTION = /headCommit: commits\(last: 1\) \{\s+nodes \{\s+commit \{\s+id\s/;

const CHECK_CONTEXT_CASES: readonly {
  name: string;
  pages: CheckContextsPage[];
  expectedCheckRuns: PullRequest['headCheckRuns'];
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
  },
];

for (const { name, pages, expectedCheckRuns } of CHECK_CONTEXT_CASES) {
  test(`the check contexts of the head commit ${name}`, async (t) => {
    // The pages are chronological. GitHub answers with the newest page, whose
    // start cursor is the end cursor of the page before it, and then with each
    // older page in turn.
    const totalCount = pages.reduce((sum, page) => sum + page.nodes.length, 0);
    const newestFirst = pages
      .map((page, i) => ({ page, startCursor: i > 0 ? pages[i - 1]!.endCursor : null }))
      .reverse();
    const [newest, ...older] = newestFirst;
    const requests = mockGraphqlResponses(t, [
      pullRequestWithCheckContexts(
        checkContextsOf(newest!.page.nodes, totalCount, newest!.startCursor),
      ),
      ...older.map(({ page, startCursor }) => ({
        data: { node: checkContextsOf(page.nodes, totalCount, startCursor) },
      })),
    ]);

    const pr = await createGraphqlClient('test-token').fetchPullRequest('example', 'repo', 7);

    assert.deepEqual(pr.headCheckRuns, expectedCheckRuns);
    const olderCursors = pages
      .slice(0, -1)
      .map((page) => page.endCursor)
      .reverse();
    assert.deepEqual(
      requests.map(({ variables }) => variables),
      [
        { owner: 'example', repo: 'repo', number: 7 },
        ...olderCursors.map((cursor) => ({ id: 'C_head', cursor })),
      ],
    );
    assert.match(requests[0]!.query, HEAD_COMMIT_ID_SELECTION);
    for (const { query } of requests) {
      for (const selection of CHECK_CONTEXT_SELECTIONS) {
        assert.match(query, selection);
      }
    }
  });
}

test('a head commit that GitHub does not return for an older page of check contexts is an error', async (t) => {
  mockGraphqlResponses(t, [
    pullRequestWithCheckContexts(checkContextsOf([], 1, 'cursor-1')),
    { data: { node: null } },
  ]);

  await assert.rejects(
    createGraphqlClient('test-token').fetchPullRequest('example', 'repo', 7),
    /returned no contexts for C_head/,
  );
});

test('a pull request whose comments have an older page carries every comment, oldest first', async (t) => {
  const comment = (id: string, createdAt: string) => ({
    id,
    author: { login: 'maintainer', __typename: 'User' },
    createdAt,
    body: 'Looks good.',
    isMinimized: false,
  });
  const response = pullRequestWithCheckContexts(checkContextsOf([], 0, null)) as {
    data: { repository: { pullRequest: Record<string, unknown> } };
  };
  response.data.repository.pullRequest.id = 'PR_7';
  response.data.repository.pullRequest.comments = {
    totalCount: 2,
    pageInfo: { hasPreviousPage: true, startCursor: 'cursor-comments' },
    nodes: [comment('IC_2', '2026-09-12T08:00:00Z')],
  };
  const requests = mockGraphqlResponses(t, [
    response,
    {
      data: {
        node: {
          comments: {
            totalCount: 2,
            pageInfo: { hasPreviousPage: false, startCursor: null },
            nodes: [comment('IC_1', '2026-09-11T08:00:00Z')],
          },
        },
      },
    },
  ]);

  const pr = await createGraphqlClient('test-token').fetchPullRequest('example', 'repo', 7);

  assert.deepEqual(
    pr.comments.map((c) => c.id),
    ['IC_1', 'IC_2'],
  );
  assert.deepEqual(requests[1]!.variables, { id: 'PR_7', cursor: 'cursor-comments' });
  assert.match(requests[1]!.query, /comments\(last: 100, before: \$cursor\)/);
});

function openPullRequestsResponse(nodes: object[]): object {
  return {
    data: {
      repository: {
        pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes },
      },
    },
  };
}

function openPullRequestNode(
  number: number,
  body: string,
  {
    closingIssues = [],
    mergeable = 'MERGEABLE',
  }: { closingIssues?: object[]; mergeable?: PullRequest['mergeable'] } = {},
): object {
  return {
    number,
    updatedAt: '2026-05-01T00:00:00Z',
    mergeable,
    body,
    closingIssuesReferences: { nodes: closingIssues },
    commits: { nodes: [{ commit: { oid: 'abc', statusCheckRollup: null } }] },
  };
}

test('the list of open pull requests carries the mergeable state of each', async (t) => {
  const requests = mockGraphqlResponses(t, [
    openPullRequestsResponse([
      openPullRequestNode(1, '', { mergeable: 'CONFLICTING' }),
      openPullRequestNode(2, '', { mergeable: 'UNKNOWN' }),
    ]),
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
  const requests = mockGraphqlResponses(t, [openPullRequestsResponse([])]);

  await createGraphqlClient('test-token').listOpenPRsByLabel('example', 'repo', 'stale');

  assert.match(requests[0]!.query, /updatedAt\s+mergeable/);
});

function issueNode(number: number): object {
  return {
    __typename: 'Issue',
    number,
    state: 'OPEN',
    title: 'A feature in several steps',
    author: { login: 'maintainer' },
    repository: { name: 'repo', owner: { login: 'example' } },
    labels: { nodes: [{ name: 'help wanted' }] },
  };
}

function closingIssue(number: number): LinkedIssue {
  return {
    owner: 'example',
    repo: 'repo',
    number,
    state: 'OPEN',
    title: 'A feature in several steps',
    author: 'maintainer',
    labels: ['help wanted'],
  };
}

function issueOfPartOfReference(number: number): LinkedIssue {
  return { ...closingIssue(number), isFromPartOfReference: true };
}

function issuesResponse(numbers: number[]): object {
  return {
    data: Object.fromEntries(
      numbers.map((number, i) => [`issue${i}`, { issueOrPullRequest: issueNode(number) }]),
    ),
  };
}

function numbersOfRequestedIssues({ variables }: GraphqlRequest): unknown[] {
  return Object.keys(variables)
    .filter((name) => name.startsWith('number'))
    .map((name) => variables[name]);
}

async function linkedIssueNumbersOfOpenPullRequests(): Promise<number[][]> {
  const summaries = await createGraphqlClient('test-token').listOpenPRs('example', 'repo');
  return summaries.map(({ linkedIssues }) => linkedIssues.map((issue) => issue.number));
}

// GitHub answers the number of a pull request without the fields of an
// issue, and a number or a repository that does not exist with an error
// beside the data.
const ISSUES_RESPONSE_WITH_MISSING_ISSUES = {
  data: {
    issue0: { issueOrPullRequest: issueNode(9) },
    issue1: { issueOrPullRequest: { __typename: 'PullRequest' } },
    issue2: { issueOrPullRequest: null },
    issue3: null,
  },
  errors: [
    { type: 'NOT_FOUND', path: ['issue2', 'issueOrPullRequest'], message: 'Not found' },
    { type: 'NOT_FOUND', path: ['issue3'], message: 'Not found' },
  ],
};

test('the list of open pull requests fetches the issues of all part-of references in one request', async (t) => {
  const requests = mockGraphqlResponses(t, [
    openPullRequestsResponse([
      openPullRequestNode(1, 'Fixes #3. Towards #9', { closingIssues: [issueNode(3)] }),
      openPullRequestNode(2, 'Part of #9, part of #7 and part of #404'),
      openPullRequestNode(3, 'Part of example/gone#3'),
      openPullRequestNode(4, 'No reference'),
    ]),
    ISSUES_RESPONSE_WITH_MISSING_ISSUES,
  ]);

  const summaries = await createGraphqlClient('test-token').listOpenPRs('example', 'repo');

  assert.deepEqual(
    summaries.map(({ linkedIssues }) => linkedIssues),
    [[closingIssue(3), issueOfPartOfReference(9)], [issueOfPartOfReference(9)], [], []],
  );
  assert.equal(requests.length, 2);
  assert.match(requests[0]!.query, /mergeable\s+body/);
  assert.deepEqual(requests[1]!.variables, {
    owner0: 'example',
    repo0: 'repo',
    number0: 9,
    owner1: 'example',
    repo1: 'repo',
    number1: 7,
    owner2: 'example',
    repo2: 'repo',
    number2: 404,
    owner3: 'example',
    repo3: 'gone',
    number3: 3,
  });
});

const descriptionsWithoutIssueToFetch: [name: string, body: string][] = [
  ['no part-of reference', 'Fixes #1'],
  ['a part-of reference to an issue that the pull request closes', 'Part of #1'],
  ['a part-of reference to an issue of another organization', 'Part of other/repo#2'],
];

for (const [name, body] of descriptionsWithoutIssueToFetch) {
  test(`the list of open pull requests sends no request for issues with ${name}`, async (t) => {
    const requests = mockGraphqlResponses(t, [
      openPullRequestsResponse([openPullRequestNode(1, body, { closingIssues: [issueNode(1)] })]),
    ]);

    const summaries = await createGraphqlClient('test-token').listOpenPRs('example', 'repo');

    assert.deepEqual(summaries[0]!.linkedIssues, [closingIssue(1)]);
    assert.equal(requests.length, 1);
  });
}

test('a part-of reference through the old name of a repository links the issue once', async (t) => {
  const requests = mockGraphqlResponses(t, [
    openPullRequestsResponse([
      openPullRequestNode(1, 'Part of example/old-name#5'),
      openPullRequestNode(2, 'Part of example/old-name#5, part of #5'),
      openPullRequestNode(3, 'Fixes #5. Part of example/old-name#5', {
        closingIssues: [issueNode(5)],
      }),
    ]),
    issuesResponse([5, 5]),
  ]);

  const summaries = await createGraphqlClient('test-token').listOpenPRs('example', 'repo');

  assert.deepEqual(
    summaries.map(({ linkedIssues }) => linkedIssues),
    [[issueOfPartOfReference(5)], [issueOfPartOfReference(5)], [closingIssue(5)]],
  );
  assert.deepEqual(
    [requests[1]!.variables.repo0, requests[1]!.variables.repo1],
    ['old-name', 'repo'],
  );
});

function numbersFrom(firstNumber: number, lastNumber: number): number[] {
  return Array.from({ length: lastNumber - firstNumber + 1 }, (_, i) => firstNumber + i);
}

function partOfReferences(firstNumber: number, lastNumber: number): string {
  return numbersFrom(firstNumber, lastNumber)
    .map((number) => `Part of #${number}`)
    .join('\n');
}

test('at most 20 part-of references of a pull request are fetched', async (t) => {
  const requests = mockGraphqlResponses(t, [
    openPullRequestsResponse([openPullRequestNode(1, partOfReferences(1, 25))]),
    issuesResponse(numbersFrom(1, 20)),
  ]);

  assert.deepEqual(await linkedIssueNumbersOfOpenPullRequests(), [numbersFrom(1, 20)]);
  const fetchedReferenceCount = numbersOfRequestedIssues(requests[1]!).length;
  assert.equal(fetchedReferenceCount, 20);
});

test('the issues of more than 50 part-of references are fetched 50 in a request', async (t) => {
  const requests = mockGraphqlResponses(t, [
    openPullRequestsResponse([
      openPullRequestNode(1, partOfReferences(1, 20)),
      openPullRequestNode(2, partOfReferences(21, 40)),
      openPullRequestNode(3, partOfReferences(41, 60)),
      openPullRequestNode(4, 'Part of #60, part of #1'),
    ]),
    issuesResponse(numbersFrom(1, 50)),
    issuesResponse(numbersFrom(51, 60)),
  ]);

  assert.deepEqual(await linkedIssueNumbersOfOpenPullRequests(), [
    numbersFrom(1, 20),
    numbersFrom(21, 40),
    numbersFrom(41, 60),
    [60, 1],
  ]);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests.slice(1).map(numbersOfRequestedIssues), [
    numbersFrom(1, 50),
    numbersFrom(51, 60),
  ]);
});

test('a pull request carries the issue of a part-of reference as the list does', async (t) => {
  const requests = mockGraphqlResponses(t, [
    pullRequestWithCheckContexts(
      checkContextsOf([], 0, null),
      'Towards #9, part of #7, part of #404 and part of example/gone#3',
    ),
    ISSUES_RESPONSE_WITH_MISSING_ISSUES,
  ]);

  const pr = await createGraphqlClient('test-token').fetchPullRequest('example', 'repo', 7);

  assert.deepEqual(pr.linkedIssues, [issueOfPartOfReference(9)]);
  assert.equal(requests.length, 2);
});

// A repository that GitHub refuses to show must not read as an issue that
// does not exist: the pull request would lack an approved issue.
for (const type of ['FORBIDDEN', 'INTERNAL']) {
  test(`a ${type} error of GitHub for the issue of a part-of reference fails the list of open pull requests`, async (t) => {
    mockGraphqlResponses(t, [
      openPullRequestsResponse([openPullRequestNode(1, 'Towards #9, part of #404')]),
      {
        data: { issue0: null, issue1: { issueOrPullRequest: null } },
        errors: [
          { type, path: ['issue0'], message: `A ${type} error` },
          { type: 'NOT_FOUND', path: ['issue1', 'issueOrPullRequest'], message: 'Not found' },
        ],
      },
    ]);

    await assert.rejects(
      createGraphqlClient('test-token').listOpenPRs('example', 'repo'),
      new RegExp(`A ${type} error`),
    );
  });
}

function forbiddenError(alias: string): object {
  return { type: 'FORBIDDEN', path: [alias], message: 'Resource not accessible by integration' };
}

test('the error for a part-of reference that GitHub refuses to show names each pull request and its reference', async (t) => {
  mockGraphqlResponses(t, [
    openPullRequestsResponse([
      openPullRequestNode(1, 'Towards example/private#9, part of #404'),
      openPullRequestNode(2, 'Part of #7, part of example/secret#2'),
      openPullRequestNode(3, 'Updates example/private#9'),
    ]),
    {
      data: {
        issue0: null,
        issue1: { issueOrPullRequest: null },
        issue2: { issueOrPullRequest: issueNode(7) },
        issue3: null,
      },
      errors: [
        forbiddenError('issue0'),
        { type: 'NOT_FOUND', path: ['issue1', 'issueOrPullRequest'], message: 'Not found' },
        forbiddenError('issue3'),
      ],
    },
  ]);

  await assert.rejects(createGraphqlClient('test-token').listOpenPRs('example', 'repo'), {
    message: [
      'GitHub returned an error for the issue of a part-of reference in the description of a pull request:',
      ' - pull request example/repo#1, reference example/private#9: FORBIDDEN: Resource not accessible by integration',
      ' - pull request example/repo#2, reference example/secret#2: FORBIDDEN: Resource not accessible by integration',
      ' - pull request example/repo#3, reference example/private#9: FORBIDDEN: Resource not accessible by integration',
    ].join('\n'),
  });
});

test('the error for a part-of reference that GitHub refuses to show names the pull request that was fetched in full', async (t) => {
  mockGraphqlResponses(t, [
    pullRequestWithCheckContexts(checkContextsOf([], 0, null), 'Part of example/private#9'),
    { data: { issue0: null }, errors: [forbiddenError('issue0')] },
  ]);

  await assert.rejects(createGraphqlClient('test-token').fetchPullRequest('example', 'repo', 7), {
    message: [
      'GitHub returned an error for the issue of a part-of reference in the description of a pull request:',
      ' - pull request example/repo#7, reference example/private#9: FORBIDDEN: Resource not accessible by integration',
    ].join('\n'),
  });
});

test('the error for a part-of reference names an error of GitHub that has no path to a reference as well', async (t) => {
  mockGraphqlResponses(t, [
    openPullRequestsResponse([openPullRequestNode(1, 'Part of example/private#9')]),
    {
      data: { issue0: null },
      errors: [forbiddenError('issue0'), { type: 'INTERNAL', message: 'Something went wrong' }],
    },
  ]);

  await assert.rejects(createGraphqlClient('test-token').listOpenPRs('example', 'repo'), {
    message: [
      'GitHub returned an error for the issue of a part-of reference in the description of a pull request:',
      ' - pull request example/repo#1, reference example/private#9: FORBIDDEN: Resource not accessible by integration',
      ' - an error that names no reference: INTERNAL: Something went wrong',
    ].join('\n'),
  });
});

test('the error for a part-of reference prints an error of GitHub that has no type as its message', async (t) => {
  mockGraphqlResponses(t, [
    openPullRequestsResponse([openPullRequestNode(1, 'Part of example/private#9')]),
    {
      data: { issue0: null },
      errors: [{ path: ['issue0'], message: 'Something went wrong' }],
    },
  ]);

  await assert.rejects(createGraphqlClient('test-token').listOpenPRs('example', 'repo'), {
    message: [
      'GitHub returned an error for the issue of a part-of reference in the description of a pull request:',
      ' - pull request example/repo#1, reference example/private#9: Something went wrong',
    ].join('\n'),
  });
});

test('an error of GitHub with no path to a part-of reference fails the list of open pull requests with the error of the GraphQL client', async (t) => {
  mockGraphqlResponses(t, [
    openPullRequestsResponse([openPullRequestNode(1, 'Part of #9')]),
    {
      data: { issue0: { issueOrPullRequest: null } },
      errors: [{ type: 'INTERNAL', message: 'Something went wrong' }],
    },
  ]);

  await assert.rejects(createGraphqlClient('test-token').listOpenPRs('example', 'repo'), {
    name: 'GraphqlResponseError',
    message: 'Request failed due to following response errors:\n - Something went wrong',
  });
});

test('the error for a part-of reference in the second request for issues names its pull request and its reference', async (t) => {
  mockGraphqlResponses(t, [
    openPullRequestsResponse([
      openPullRequestNode(1, partOfReferences(1, 20)),
      openPullRequestNode(2, partOfReferences(21, 40)),
      openPullRequestNode(3, partOfReferences(41, 60)),
    ]),
    issuesResponse(numbersFrom(1, 50)),
    { data: { issue4: null }, errors: [forbiddenError('issue4')] },
  ]);

  await assert.rejects(createGraphqlClient('test-token').listOpenPRs('example', 'repo'), {
    message: [
      'GitHub returned an error for the issue of a part-of reference in the description of a pull request:',
      ' - pull request example/repo#3, reference example/repo#55: FORBIDDEN: Resource not accessible by integration',
    ].join('\n'),
  });
});
