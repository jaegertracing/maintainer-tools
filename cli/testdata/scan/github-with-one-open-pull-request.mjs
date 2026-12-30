// A stand-in for GitHub in a test that runs the CLI as a process. Its
// repository has one open pull request, which LISTED_PULL_REQUEST describes
// as JSON: the `number`, `updatedAt`, `headSha` and `headRollup` of the
// list query. The pull request links no issue.
const listedPullRequest = JSON.parse(process.env.LISTED_PULL_REQUEST);

const headCommit = {
  oid: listedPullRequest.headSha,
  statusCheckRollup: listedPullRequest.headRollup ? { state: listedPullRequest.headRollup } : null,
};
const noNodes = {
  totalCount: 0,
  pageInfo: { hasPreviousPage: false, startCursor: null },
  nodes: [],
};
const lastPage = { hasNextPage: false, endCursor: null };

const answers = {
  Viewer: { viewer: { login: 'maintainer-a' } },
  ListPRs: {
    repository: {
      pullRequests: {
        pageInfo: lastPage,
        nodes: [
          {
            number: listedPullRequest.number,
            updatedAt: listedPullRequest.updatedAt,
            mergeable: 'MERGEABLE',
            closingIssuesReferences: noNodes,
            commits: { nodes: [{ commit: headCommit }] },
          },
        ],
      },
    },
  },
  PR: {
    repository: {
      pullRequest: {
        number: listedPullRequest.number,
        title: 'Log the dropped spans',
        url: `https://github.com/example/repo/pull/${listedPullRequest.number}`,
        isDraft: false,
        mergeable: 'MERGEABLE',
        createdAt: listedPullRequest.updatedAt,
        updatedAt: listedPullRequest.updatedAt,
        additions: 1,
        deletions: 0,
        changedFiles: 0,
        authorAssociation: 'CONTRIBUTOR',
        author: { login: 'leo', __typename: 'User' },
        body: '',
        labels: noNodes,
        files: noNodes,
        reviewRequests: noNodes,
        reviews: noNodes,
        reviewThreads: noNodes,
        comments: noNodes,
        timelineItems: noNodes,
        closingIssuesReferences: noNodes,
        commits: {
          totalCount: 1,
          pageInfo: { hasPreviousPage: false, startCursor: null },
          nodes: [
            {
              commit: {
                ...headCommit,
                messageHeadline: 'Log the dropped spans',
                messageBody: 'Signed-off-by: Leo <leo@example.com>',
                committedDate: listedPullRequest.updatedAt,
                author: { email: 'leo@example.com', user: { login: 'leo' } },
                parents: { totalCount: 1 },
              },
            },
          ],
        },
        headCommit: { nodes: [{ commit: { id: 'C_1', statusCheckRollup: null } }] },
      },
    },
  },
  MergedCount: { search: { issueCount: 0 } },
};

globalThis.fetch = async (url, { body }) => {
  if (String(url).endsWith('/permission')) {
    const status = Number(process.env.PERMISSION_LOOKUP_STATUS ?? 200);
    return new Response(
      JSON.stringify(
        status === 200
          ? { permission: 'read', role_name: 'read' }
          : { message: 'The permission lookup is refused' },
      ),
      { status, headers: { 'content-type': 'application/json' } },
    );
  }
  const operation = /query (\w+)/.exec(JSON.parse(body).query)[1];
  return new Response(JSON.stringify({ data: answers[operation] }), {
    headers: { 'content-type': 'application/json' },
  });
};
