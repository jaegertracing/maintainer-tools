// Octokit GraphQL data layer.
//
// Three queries are exposed:
//   - fetchViewerLogin()     -> who am I (used by the CLI to identify "you")
//   - listOpenPRs()          -> {number, updatedAt} pairs per repo, paginated
//   - fetchPullRequest()     -> the full PullRequest shape used by predicates
//                               and the triage CLI
//
// One full-PR query pulls every field any current or planned consumer might
// need. Cache eviction is keyed by `updatedAt` — see cache.ts.

import { graphql, type withCustomRequest } from '@octokit/graphql';
import { request } from '@octokit/request';
import { retryRequest } from './retry.js';
import { partOfIssueRefs, refKey } from './issue-refs.js';
import { sameLogin } from './logins.js';
import { ACTIONS_BOT_LOGIN, isPolicyComment } from './policy-comments.js';
import { REPOSITORY_PERMISSIONS } from './types.js';
import type {
  AuthorAssociation,
  AuthorTypename,
  HeadCheckRun,
  IssueRef,
  LinkedIssue,
  RepositoryPermission,
  PullRequest,
  ReviewState,
} from './types.js';

// Fields returned by listOpenPRs. Together (updatedAt, headSha, headRollup,
// linkedIssues) they form the cache freshness key — see scan.ts. `updatedAt`
// alone is not enough because GitHub does not advance it when CI checks
// complete or when a linked issue is closed or relabelled. listOpenPRs()
// adds the issues of the part-of references to `linkedIssues`, and
// listOpenPRsByLabel() does not.
export interface PrSummary {
  number: number;
  updatedAt: string;
  // The mergeable state is not part of the key, because it changes for
  // every open PR when the base branch advances. The scan takes it from
  // here for a cached PR.
  mergeable: PullRequest['mergeable'];
  headSha: string | null;
  headRollup: PullRequest['statusCheckRollup'];
  linkedIssues: LinkedIssue[];
}

// What the requests of one client cost. Each response of GitHub reports the
// hourly budget that the request was charged to: when it resets, and the
// points used and left in it. GitHub charges the requests of one token to
// more than one budget, and a run of 10 requests saw two of them.
export interface ApiUsage {
  requests: number;
  // The points that each budget lost between its earliest response and its
  // latest, added up. The sum leaves out the first request of each budget,
  // whose cost no earlier response shows, and it includes whatever else
  // spent the budgets of the token in that time.
  pointsSpent: number;
  // The points left in the budget that has the fewest. It is undefined
  // until a response reports a budget.
  pointsRemaining?: number;
}

export interface GraphqlClient {
  usage(): ApiUsage;
  fetchViewerLogin(): Promise<string>;
  listOpenPRs(owner: string, repo: string): Promise<PrSummary[]>;
  // Same shape as `listOpenPRs`, but server-side filtered to PRs carrying
  // the given label. Used by `pr-weekly-digest` to scope down to the
  // `waiting-for-author` set without paying for every open PR's details.
  listOpenPRsByLabel(owner: string, repo: string, label: string): Promise<PrSummary[]>;
  fetchPullRequest(owner: string, repo: string, number: number): Promise<PullRequest>;
  // Count merged PRs by `author` in `owner/repo`. Used by the quota
  // computation in the CLI. Implemented via GraphQL search, which returns
  // an exact `issueCount` without paginating — far cheaper than walking
  // closed PRs page-by-page.
  countMergedPRs(owner: string, repo: string, author: string): Promise<number>;
  fetchRepositoryPermission(
    owner: string,
    repo: string,
    login: string,
  ): Promise<RepositoryPermission>;
}

interface PullRequestNode {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  authorAssociation: AuthorAssociation;
  author: { login: string; __typename: AuthorTypename } | null;
  body: string | null;
  labels: { nodes: Array<{ name: string }> };
  files: {
    nodes: Array<{ path: string; additions: number; deletions: number; changeType: string }>;
  };
  reviewRequests: {
    nodes: Array<{
      requestedReviewer:
        { __typename: 'User'; login: string } | { __typename: 'Team'; slug: string } | null;
    }>;
  };
  reviews: {
    nodes: Array<{
      author: { login: string; __typename: AuthorTypename } | null;
      state: ReviewState;
      submittedAt: string | null;
      url: string;
      body: string;
      commit: { oid: string } | null;
    }>;
  };
  reviewThreads: {
    totalCount: number;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: Array<{
      isResolved: boolean;
      resolvedBy: { login: string } | null;
      comments: {
        nodes: Array<{ author: { login: string } | null; createdAt: string }>;
      };
    }>;
  };
  comments: {
    nodes: Array<{
      id: string;
      author: { login: string; __typename: AuthorTypename } | null;
      createdAt: string;
      body: string;
      isMinimized: boolean;
    }>;
  };
  timelineItems: {
    nodes: Array<{
      __typename: 'LabeledEvent' | 'UnlabeledEvent';
      createdAt: string;
      label: { name: string };
    }>;
  };
  closingIssuesReferences: LinkedIssuesConnection;
  commits: {
    nodes: Array<{
      commit: {
        oid: string;
        messageHeadline: string;
        messageBody: string;
        committedDate: string;
        author: { email: string | null; user: { login: string } | null } | null;
        statusCheckRollup: { state: PullRequest['statusCheckRollup'] } | null;
        parents: { totalCount: number };
      };
    }>;
  };
  // Separate head-only selection so we can fetch check contexts without
  // paying for them on all 100 commits (which are only needed for DCO).
  headCommit: {
    nodes: Array<{
      commit: {
        id: string;
        statusCheckRollup: { contexts: CheckContextsConnection } | null;
      };
    }>;
  };
}

type RawCheckContext =
  | {
      __typename: 'CheckRun';
      name: string;
      conclusion: string | null;
      startedAt: string | null;
      databaseId: number | null;
      isRequired: boolean;
    }
  | {
      __typename: 'StatusContext';
      context: string;
      state: string;
      createdAt: string;
      isRequired: boolean;
    };

interface CheckContextsConnection {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: RawCheckContext[];
}

// A check is required or not for one pull request, because the rules of the
// base branch decide it, so the query that selects these fields declares
// `$number`.
const CHECK_CONTEXTS_FIELD = `
  contexts(first: 100, after: $checkContextsCursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on CheckRun { name conclusion startedAt databaseId isRequired(pullRequestNumber: $number) }
      ... on StatusContext { context state createdAt isRequired(pullRequestNumber: $number) }
    }
  }
`;

// The `pr-linked-issue` action of jaeger reads the first 20 closing issue
// references, and the lifecycle policies keep that limit for them and for
// the part-of references.
const MAX_LINKED_ISSUES = 20;

const ISSUE_FIELDS = `
  number
  state
  title
  author { login }
  repository { name owner { login } }
  labels(first: 50) { nodes { name } }
`;

const LINKED_ISSUES_FIELD = `
  closingIssuesReferences(first: ${MAX_LINKED_ISSUES}) {
    nodes { ${ISSUE_FIELDS} }
  }
`;

interface IssueNode {
  number: number;
  state: 'OPEN' | 'CLOSED';
  title: string;
  author: { login: string } | null;
  repository: { name: string; owner: { login: string } };
  labels: { nodes: Array<{ name: string }> };
}

interface LinkedIssuesConnection {
  nodes: IssueNode[];
}

function linkedIssueOf(issue: IssueNode): LinkedIssue {
  return {
    owner: issue.repository.owner.login,
    repo: issue.repository.name,
    number: issue.number,
    state: issue.state,
    title: issue.title,
    author: issue.author?.login ?? null,
    labels: issue.labels.nodes.map((label) => label.name),
  };
}

function linkedIssuesOf(connection: LinkedIssuesConnection): LinkedIssue[] {
  return connection.nodes.map(linkedIssueOf);
}

// A part-of reference is text of the description, so the issue that it
// names is fetched by its number. One request asks for this many issues,
// each with up to 50 labels, which keeps the request well below the limit
// of GitHub of 500,000 nodes.
const ISSUES_PER_REQUEST = 50;

// The error of fetchIssues() for the references that GitHub answered with
// an error other than `NOT_FOUND`. The caller knows which pull requests
// have the references, and names them in the error that ends the run.
class IssueRefErrors extends Error {
  constructor(
    readonly failures: readonly { ref: IssueRef; reason: string }[],
    // The errors of the same response whose path names no reference, kept
    // because the error that ends the run is all that the run log shows.
    readonly reasonsWithoutRef: readonly string[],
    cause: unknown,
  ) {
    super('GitHub returned an error for the issue of a reference', { cause });
  }
}

// fetchIssues() returns the issue of each reference, in the order of the
// references. The entry is null for a number that is a pull request and
// for a reference whose issue or repository GitHub does not find. Every
// other error fails the call, a refusal to show a repository included,
// because a pull request must not lose its approved issue to a failure.
async function fetchIssues(
  gql: typeof graphql,
  refs: readonly IssueRef[],
): Promise<(LinkedIssue | null)[]> {
  const issues: (LinkedIssue | null)[] = [];
  for (let start = 0; start < refs.length; start += ISSUES_PER_REQUEST) {
    const batch = refs.slice(start, start + ISSUES_PER_REQUEST);
    const query = `
      query Issues(${batch.map((_, i) => `$owner${i}: String!, $repo${i}: String!, $number${i}: Int!`).join(', ')}) {
        ${batch
          .map(
            (_, i) => `issue${i}: repository(owner: $owner${i}, name: $repo${i}) {
              issueOrPullRequest(number: $number${i}) { __typename ... on Issue { ${ISSUE_FIELDS} } }
            }`,
          )
          .join('\n')}
      }
    `;
    const variables = Object.fromEntries(
      batch.flatMap((ref, i) => [
        [`owner${i}`, ref.owner],
        [`repo${i}`, ref.repo],
        [`number${i}`, ref.number],
      ]),
    );
    type IssuesResponse = Record<
      string,
      { issueOrPullRequest: ({ __typename: string } & Partial<IssueNode>) | null } | null
    >;
    let data: IssuesResponse;
    try {
      data = await gql<IssuesResponse>(query, variables);
    } catch (error) {
      // GitHub returns `NOT_FOUND` beside the issues that it does return.
      const { data: partialData, errors } = error as {
        data?: IssuesResponse | null;
        errors?: Array<{ type?: string; message?: string; path?: unknown[] }>;
      };
      const otherErrors = errors?.filter(({ type }) => type !== 'NOT_FOUND');
      if (!partialData || !otherErrors) throw error;
      if (otherErrors.length > 0) {
        // The first element of the path is the alias of the reference.
        const failures: { ref: IssueRef; reason: string }[] = [];
        const reasonsWithoutRef: string[] = [];
        for (const { type, message, path } of otherErrors) {
          const ref = batch[Number(/^issue(\d+)$/.exec(String(path?.[0]))?.[1])];
          const reason = type ? `${type}: ${message}` : `${message}`;
          if (ref) failures.push({ ref, reason });
          else reasonsWithoutRef.push(reason);
        }
        throw failures.length > 0 ? new IssueRefErrors(failures, reasonsWithoutRef, error) : error;
      }
      data = partialData;
    }
    for (let i = 0; i < batch.length; i++) {
      const node = data[`issue${i}`]?.issueOrPullRequest;
      issues.push(node?.__typename === 'Issue' ? linkedIssueOf(node as IssueNode) : null);
    }
  }
  return issues;
}

// The linked issues of each pull request: its closing issue references,
// then the issues of its part-of references, which one call of
// fetchIssues() gets for all pull requests. A reference counts only to an
// issue of the organization, because no other issue satisfies the
// linked-issue policy.
async function linkedIssuesWithPartOfReferences(
  gql: typeof graphql,
  repository: { owner: string; name: string },
  pullRequests: readonly { number: number; body: string; linkedIssues: LinkedIssue[] }[],
): Promise<LinkedIssue[][]> {
  const keyOf = (ref: IssueRef): string => refKey(ref).toLowerCase();
  const refsOfEach = pullRequests.map(({ body, linkedIssues }) => {
    const closingKeys = new Set(linkedIssues.map(keyOf));
    return partOfIssueRefs(body, repository)
      .filter((ref) => sameLogin(ref.owner, repository.owner) && !closingKeys.has(keyOf(ref)))
      .slice(0, MAX_LINKED_ISSUES);
  });
  const refs = [...new Map(refsOfEach.flat().map((ref) => [keyOf(ref), ref])).values()];
  const issues = await fetchIssues(gql, refs).catch((error: unknown) => {
    if (!(error instanceof IssueRefErrors)) throw error;
    // The description is the only place where the reference can be removed,
    // so the error names each pull request that has it.
    const lines = pullRequests.flatMap(({ number }, i) =>
      error.failures
        .filter(({ ref }) => refsOfEach[i]!.some((own) => keyOf(own) === keyOf(ref)))
        .map(
          ({ ref, reason }) =>
            ` - pull request ${repository.owner}/${repository.name}#${number}, reference ${refKey(ref)}: ${reason}`,
        ),
    );
    throw new Error(
      [
        'GitHub returned an error for the issue of a part-of reference in the description of a pull request:',
        ...lines,
        ...error.reasonsWithoutRef.map(
          (reason) => ` - an error that names no reference: ${reason}`,
        ),
      ].join('\n'),
      { cause: error.cause },
    );
  });
  const issueOfRef = new Map(refs.map((ref, i) => [keyOf(ref), issues[i]]));
  return pullRequests.map(({ linkedIssues }, i) => {
    // GitHub returns an issue of a renamed repository under the new name,
    // so one issue can come back for two references, or for a reference
    // and a closing issue reference.
    const linkedKeys = new Set(linkedIssues.map(keyOf));
    const partOfIssues: LinkedIssue[] = [];
    for (const ref of refsOfEach[i]!) {
      const issue = issueOfRef.get(keyOf(ref));
      if (!issue || linkedKeys.has(keyOf(issue))) continue;
      linkedKeys.add(keyOf(issue));
      partOfIssues.push({ ...issue, isFromPartOfReference: true });
    }
    return [...linkedIssues, ...partOfIssues];
  });
}

const PR_QUERY = `
  query PR($owner: String!, $repo: String!, $number: Int!, $checkContextsCursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        number
        title
        url
        isDraft
        mergeable
        createdAt
        updatedAt
        additions
        deletions
        changedFiles
        authorAssociation
        author { login __typename }
        body
        labels(first: 50) { nodes { name } }
        files(first: 100) { nodes { path additions deletions changeType } }
        reviewRequests(first: 50) {
          nodes {
            requestedReviewer {
              __typename
              ... on User { login }
              ... on Team { slug }
            }
          }
        }
        reviews(last: 50) {
          nodes {
            author { login __typename }
            state
            submittedAt
            url
            body
            commit { oid }
          }
        }
        reviewThreads(first: 100) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            isResolved
            resolvedBy { login }
            comments(first: 50) {
              nodes {
                author { login }
                createdAt
              }
            }
          }
        }
        comments(last: 50) {
          nodes {
            id
            author { login __typename }
            createdAt
            body
            isMinimized
          }
        }
        timelineItems(last: 100, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) {
          nodes {
            __typename
            ... on LabeledEvent { createdAt label { name } }
            ... on UnlabeledEvent { createdAt label { name } }
          }
        }
        ${LINKED_ISSUES_FIELD}
        commits(last: 100) {
          nodes {
            commit {
              oid
              messageHeadline
              messageBody
              committedDate
              author { email user { login } }
              statusCheckRollup { state }
              parents { totalCount }
            }
          }
        }
        headCommit: commits(last: 1) {
          nodes {
            commit {
              id
              statusCheckRollup { ${CHECK_CONTEXTS_FIELD} }
            }
          }
        }
      }
    }
  }
`;

// Check contexts beyond the first page. Only fired for a PR whose head commit
// has more than 100 of them, so the ordinary PR costs no extra request. The
// query addresses the commit by its id, so that every page comes from the
// same commit when the author pushes between two requests.
const CHECK_CONTEXTS_QUERY = `
  query CheckContexts($commitId: ID!, $number: Int!, $checkContextsCursor: String!) {
    node(id: $commitId) {
      ... on Commit {
        statusCheckRollup { ${CHECK_CONTEXTS_FIELD} }
      }
    }
  }
`;

// Review threads beyond the first page. Only fired for the rare PR that has
// more than 100 of them, so the ordinary PR costs no extra request.
const REVIEW_THREADS_QUERY = `
  query ReviewThreads($owner: String!, $repo: String!, $number: Int!, $cursor: String!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        reviewThreads(first: 100, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            isResolved
            resolvedBy { login }
            comments(first: 50) {
              nodes {
                author { login }
                createdAt
              }
            }
          }
        }
      }
    }
  }
`;

const LIST_QUERY = `
  query ListPRs($owner: String!, $repo: String!, $cursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequests(states: OPEN, first: 100, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}) {
        pageInfo { hasNextPage endCursor }
        nodes {
          number
          updatedAt
          mergeable
          body
          ${LINKED_ISSUES_FIELD}
          commits(last: 1) {
            nodes {
              commit {
                oid
                statusCheckRollup { state }
              }
            }
          }
        }
      }
    }
  }
`;

// Same shape as LIST_QUERY but server-filtered to a single label. The
// `labels` arg on `pullRequests` is an AND across all values, which is
// what we want — pass one label and you get exactly the PRs with that
// label. Used by `pr-weekly-digest` for the `waiting-for-author` set.
const LIST_BY_LABEL_QUERY = `
  query ListPRsByLabel($owner: String!, $repo: String!, $label: String!, $cursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequests(states: OPEN, labels: [$label], first: 100, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}) {
        pageInfo { hasNextPage endCursor }
        nodes {
          number
          updatedAt
          mergeable
          ${LINKED_ISSUES_FIELD}
          commits(last: 1) {
            nodes {
              commit {
                oid
                statusCheckRollup { state }
              }
            }
          }
        }
      }
    }
  }
`;

const VIEWER_QUERY = `query Viewer { viewer { login } }`;

// `first: 1` (not 0 — GraphQL search rejects 0) and we read only issueCount;
// the actual node is discarded. issueCount is the authoritative total.
const MERGED_COUNT_QUERY = `
  query MergedCount($q: String!) {
    search(query: $q, type: ISSUE, first: 1) {
      issueCount
    }
  }
`;

// Shared pagination loop for any query that returns a `repository.
// pullRequests` connection with PrSummary-shaped nodes. The two list
// queries (with/without label filter) differ only in their `$label` var,
// so the loop is identical — extracting it keeps the two methods
// trivially short and avoids drift.
async function paginateListQuery(
  gql: typeof graphql,
  query: string,
  vars: Record<string, string>,
): Promise<{ summaries: PrSummary[]; bodies: string[] }> {
  type ListNode = {
    number: number;
    updatedAt: string;
    mergeable: PullRequest['mergeable'];
    body?: string | null;
    closingIssuesReferences: LinkedIssuesConnection;
    commits: {
      nodes: Array<{
        commit: {
          oid: string;
          statusCheckRollup: { state: PullRequest['statusCheckRollup'] } | null;
        };
      }>;
    };
  };
  type ListResp = {
    repository: {
      pullRequests: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: ListNode[];
      };
    };
  };
  const summaries: PrSummary[] = [];
  const bodies: string[] = [];
  let cursor: string | null = null;
  do {
    const data: ListResp = await gql<ListResp>(query, { ...vars, cursor });
    for (const n of data.repository.pullRequests.nodes) {
      const head = n.commits.nodes[0]?.commit;
      bodies.push(n.body ?? '');
      summaries.push({
        number: n.number,
        updatedAt: n.updatedAt,
        mergeable: n.mergeable,
        headSha: head?.oid ?? null,
        headRollup: head?.statusCheckRollup?.state ?? null,
        linkedIssues: linkedIssuesOf(n.closingIssuesReferences),
      });
    }
    cursor = data.repository.pullRequests.pageInfo.hasNextPage
      ? data.repository.pullRequests.pageInfo.endCursor
      : null;
  } while (cursor);
  return { summaries, bodies };
}

type RawReviewThread = {
  isResolved: boolean;
  resolvedBy: { login: string } | null;
  comments: { nodes: Array<{ author: { login: string } | null; createdAt: string }> };
};

function mapReviewThread(t: RawReviewThread): NonNullable<PullRequest['reviewThreads']>[number] {
  return {
    isResolved: t.isResolved,
    resolvedBy: t.resolvedBy?.login ?? null,
    comments: t.comments.nodes.map((c) => ({
      author: c.author?.login ?? null,
      createdAt: c.createdAt,
    })),
  };
}

// Walk the remaining review-thread pages. `reviewThreads` caps at 100 per page
// and jaeger has a PR with 181 threads, so without this the counts derived from
// them are a prefix: that PR reports 47 unresolved threads out of 118, and
// `resolved_without_reply` undercounts 57 as 53.
async function fetchRemainingReviewThreads(
  gql: typeof graphql,
  owner: string,
  repo: string,
  number: number,
  startCursor: string,
): Promise<Array<NonNullable<PullRequest['reviewThreads']>[number]>> {
  const out: Array<NonNullable<PullRequest['reviewThreads']>[number]> = [];
  let cursor: string | null = startCursor;
  while (cursor) {
    const data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: RawReviewThread[];
          };
        };
      };
    } = await gql(REVIEW_THREADS_QUERY, { owner, repo, number, cursor });
    const rt = data.repository.pullRequest.reviewThreads;
    out.push(...rt.nodes.map(mapReviewThread));
    cursor = rt.pageInfo.hasNextPage ? rt.pageInfo.endCursor : null;
  }
  return out;
}

function mapCheckContext(ctx: RawCheckContext): HeadCheckRun {
  if (ctx.__typename === 'CheckRun') {
    return {
      kind: ctx.__typename,
      name: ctx.name,
      conclusion: ctx.conclusion?.toLowerCase() ?? null,
      isRequired: ctx.isRequired,
      startedAt: ctx.startedAt,
      databaseId: ctx.databaseId,
    };
  }
  // StatusContext: map GitHub's PENDING/EXPECTED to null (not yet run),
  // SUCCESS to 'success', and ERROR/FAILURE to 'failure'.
  const state = ctx.state.toUpperCase();
  const conclusion =
    state === 'SUCCESS'
      ? 'success'
      : state === 'PENDING' || state === 'EXPECTED'
        ? null
        : 'failure';
  return {
    kind: ctx.__typename,
    name: ctx.context,
    conclusion,
    isRequired: ctx.isRequired,
    startedAt: ctx.createdAt,
  };
}

// Walk the remaining pages of check contexts. `contexts` caps at 100 per page
// and jaeger PRs reach 145, so without this a failing required check on a
// later page is not seen.
async function fetchRemainingCheckContexts(
  gql: typeof graphql,
  owner: string,
  repo: string,
  number: number,
  commitId: string,
  startCursor: string,
): Promise<Array<HeadCheckRun>> {
  const out: Array<HeadCheckRun> = [];
  let checkContextsCursor: string | null = startCursor;
  while (checkContextsCursor) {
    const data: {
      node: { statusCheckRollup: { contexts: CheckContextsConnection } | null } | null;
    } = await gql(CHECK_CONTEXTS_QUERY, { commitId, number, checkContextsCursor });
    // An absent commit must not be read as a commit without further checks:
    // a failing required check on a later page would then be missed.
    if (!data.node) {
      throw new Error(
        `GitHub returned no head commit for the check contexts of ${owner}/${repo}#${number}`,
      );
    }
    const contexts = data.node.statusCheckRollup?.contexts;
    out.push(...(contexts?.nodes.map(mapCheckContext) ?? []));
    checkContextsCursor = contexts?.pageInfo.hasNextPage ? contexts.pageInfo.endCursor : null;
  }
  return out;
}

export function createGraphqlClient(token: string): GraphqlClient {
  const requestDefaults = {
    headers: { authorization: `token ${token}` },
    request: {
      hook: (
        request: Parameters<typeof withCustomRequest>[0],
        options: Parameters<typeof graphql.defaults>[0] & { url: string },
      ) => countedRequest(() => retryRequest(() => request(options))),
    },
  };
  const gql = graphql.defaults(requestDefaults);

  // A request that was retried counts once.
  let requests = 0;
  // The budgets that the responses reported, by their resource and their
  // reset time, because the budget of the REST requests and the budget of
  // the GraphQL requests can reset at the same time. The
  // responses of concurrent requests arrive in any order, so a budget keeps
  // the lowest and the highest figures and not the first and the last.
  const budgets = new Map<
    string,
    { lowestPointsUsed: number; highestPointsUsed: number; lowestPointsRemaining: number }
  >();
  // GitHub also charges a request that it answers with an error, and Octokit
  // throws such an answer with its headers.
  const countedRequest = async <T>(send: () => Promise<T>): Promise<T> => {
    requests++;
    const response = await send().catch((error: unknown) => {
      countBudgetOf((error as { response?: object } | null)?.response);
      throw error;
    });
    countBudgetOf(response);
    return response;
  };
  const countBudgetOf = (response: unknown): void => {
    const headers = (response as { headers?: Record<string, string | undefined> } | undefined)
      ?.headers;
    const resetTime = headers?.['x-ratelimit-reset'];
    if (resetTime !== undefined) {
      const pointsUsed = Number(headers?.['x-ratelimit-used']);
      const pointsRemaining = Number(headers?.['x-ratelimit-remaining']);
      const budgetKey = `${headers?.['x-ratelimit-resource']} ${resetTime}`;
      const budget = budgets.get(budgetKey);
      budgets.set(budgetKey, {
        lowestPointsUsed: Math.min(budget?.lowestPointsUsed ?? pointsUsed, pointsUsed),
        highestPointsUsed: Math.max(budget?.highestPointsUsed ?? pointsUsed, pointsUsed),
        lowestPointsRemaining: Math.min(
          budget?.lowestPointsRemaining ?? pointsRemaining,
          pointsRemaining,
        ),
      });
    }
  };

  return {
    usage: () => {
      const reported = [...budgets.values()];
      return {
        requests,
        pointsSpent: reported.reduce(
          (sum, budget) => sum + budget.highestPointsUsed - budget.lowestPointsUsed,
          0,
        ),
        ...(reported.length > 0 && {
          pointsRemaining: Math.min(...reported.map((budget) => budget.lowestPointsRemaining)),
        }),
      };
    },

    async fetchViewerLogin() {
      const data = await gql<{ viewer: { login: string } }>(VIEWER_QUERY);
      return data.viewer.login;
    },

    async countMergedPRs(owner, repo, author) {
      const data = await gql<{ search: { issueCount: number } }>(MERGED_COUNT_QUERY, {
        q: `repo:${owner}/${repo} author:${author} is:pr is:merged`,
      });
      return data.search.issueCount;
    },

    // Every answer that is not a permission fails the call, because a
    // maintainer must not be treated as an outside contributor for a
    // request that GitHub refused.
    async fetchRepositoryPermission(owner, repo, login) {
      const failure = (reason: string, cause?: unknown): Error =>
        new Error(
          `GitHub did not report the permission of ${login} in ${owner}/${repo}: ${reason}`,
          { cause },
        );
      // An answer without a body has no role.
      let role: { permission?: string; role_name?: string } | undefined;
      try {
        ({ data: role } = await request(
          'GET /repos/{owner}/{repo}/collaborators/{username}/permission',
          { ...requestDefaults, owner, repo, username: login },
        ));
      } catch (error) {
        const { status, message, response } = error as {
          status?: number;
          message?: string;
          response?: { data?: { message?: string } };
        };
        if (status === 404 && response?.data?.message?.endsWith(' is not a user')) return 'NONE';
        throw failure(`HTTP ${status}: ${message}`, error);
      }
      // `role_name` alone tells `maintain` and `triage` apart, and for a
      // custom role it holds the name of that role, so the other permissions
      // come from `permission`.
      const permission = (
        role?.role_name === 'maintain' || role?.role_name === 'triage'
          ? role.role_name
          : role?.permission
      )?.toUpperCase();
      if (!permission || !(REPOSITORY_PERMISSIONS as readonly string[]).includes(permission)) {
        throw failure(`the role ${role?.role_name} with the base role ${role?.permission}`);
      }
      return permission as RepositoryPermission;
    },

    // The issues of the part-of references are fetched in the same call as
    // the list, so that a change of such an issue reaches the freshness test
    // of the scan as a change of a closing issue reference does.
    async listOpenPRs(owner, repo) {
      const { summaries, bodies } = await paginateListQuery(gql, LIST_QUERY, { owner, repo });
      const linkedIssues = await linkedIssuesWithPartOfReferences(
        gql,
        { owner, name: repo },
        summaries.map(({ number, linkedIssues }, i) => ({
          number,
          body: bodies[i]!,
          linkedIssues,
        })),
      );
      return summaries.map((summary, i) => ({ ...summary, linkedIssues: linkedIssues[i]! }));
    },

    // The digest reads no linked issue of this list, so the list has only
    // the closing issue references.
    async listOpenPRsByLabel(owner, repo, label) {
      return (await paginateListQuery(gql, LIST_BY_LABEL_QUERY, { owner, repo, label })).summaries;
    },

    async fetchPullRequest(owner, repo, number) {
      const data = await gql<{ repository: { pullRequest: PullRequestNode } }>(PR_QUERY, {
        owner,
        repo,
        number,
      });
      const pr = data.repository.pullRequest;
      const [linkedIssues] = await linkedIssuesWithPartOfReferences(gql, { owner, name: repo }, [
        { number, body: pr.body ?? '', linkedIssues: linkedIssuesOf(pr.closingIssuesReferences) },
      ]);
      const head = pr.commits.nodes[pr.commits.nodes.length - 1];
      const headCommit = pr.headCommit.nodes[0]?.commit;
      const headCheckContexts = headCommit?.statusCheckRollup?.contexts;
      const headCheckRuns = headCheckContexts?.nodes.map(mapCheckContext);
      const nextCheckContextsCursor = headCheckContexts?.pageInfo.hasNextPage
        ? headCheckContexts.pageInfo.endCursor
        : null;
      if (headCommit && headCheckRuns && nextCheckContextsCursor) {
        headCheckRuns.push(
          ...(await fetchRemainingCheckContexts(
            gql,
            owner,
            repo,
            number,
            headCommit.id,
            nextCheckContextsCursor,
          )),
        );
      }
      const threads = pr.reviewThreads.nodes.map(mapReviewThread);
      const nextThreadCursor = pr.reviewThreads.pageInfo.endCursor;
      if (pr.reviewThreads.pageInfo.hasNextPage && nextThreadCursor) {
        threads.push(
          ...(await fetchRemainingReviewThreads(gql, owner, repo, number, nextThreadCursor)),
        );
      }
      return {
        repo: { owner, name: repo },
        number: pr.number,
        title: pr.title,
        url: pr.url,
        author: pr.author ? { login: pr.author.login, typename: pr.author.__typename } : null,
        authorAssociation: pr.authorAssociation,
        isDraft: pr.isDraft,
        mergeable: pr.mergeable,
        createdAt: pr.createdAt,
        updatedAt: pr.updatedAt,
        labels: pr.labels.nodes.map((l) => l.name),
        additions: pr.additions,
        deletions: pr.deletions,
        changedFiles: pr.changedFiles,
        files: pr.files.nodes.map((f) => f.path),
        fileStats: pr.files.nodes.map((f) => ({
          path: f.path,
          additions: f.additions,
          deletions: f.deletions,
          changeType: f.changeType.toLowerCase(),
        })),
        statusCheckRollup: head?.commit.statusCheckRollup?.state ?? null,
        headCheckRuns,
        commits: pr.commits.nodes.map((n) => ({
          sha: n.commit.oid,
          messageHeadline: n.commit.messageHeadline,
          messageBody: n.commit.messageBody,
          committedDate: n.commit.committedDate,
          authorEmail: n.commit.author?.email ?? null,
          authorLogin: n.commit.author?.user?.login ?? null,
          parents: n.commit.parents.totalCount,
        })),
        reviewRequests: pr.reviewRequests.nodes.flatMap<PullRequest['reviewRequests'][number]>(
          (r) => {
            const rr = r.requestedReviewer;
            if (!rr) return [];
            return rr.__typename === 'User'
              ? [{ kind: 'user', login: rr.login }]
              : [{ kind: 'team', login: rr.slug }];
          },
        ),
        reviews: pr.reviews.nodes
          .filter((r) => r.submittedAt !== null)
          .map((r) => ({
            author: r.author?.login ?? null,
            state: r.state,
            // submittedAt is non-null by the filter above.
            submittedAt: r.submittedAt as string,
            authorIsBot: r.author?.__typename === 'Bot',
            url: r.url,
            body: r.body,
            commitSha: r.commit?.oid,
          })),
        comments: pr.comments.nodes.map((c) => {
          const authorIsBot = c.author?.__typename === 'Bot';
          const isOfActionsBot = authorIsBot && c.author?.login === ACTIONS_BOT_LOGIN;
          return {
            author: c.author?.login ?? null,
            createdAt: c.createdAt,
            ...(isPolicyComment(c.body) || isOfActionsBot ? { body: c.body } : {}),
            id: c.id,
            isMinimized: c.isMinimized,
            authorIsBot,
          };
        }),
        labelEvents: pr.timelineItems.nodes.map((event) => ({
          label: event.label.name,
          event: event.__typename === 'LabeledEvent' ? 'labeled' : 'unlabeled',
          at: event.createdAt,
        })),
        linkedIssues,
        body: pr.body ?? '',
        reviewThreads: threads,
      };
    },
  };
}
