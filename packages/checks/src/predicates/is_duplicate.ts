import type { BaseFactValue } from '../rules/model.js';
import type { LinkedIssue, PredicateContext, PullRequest } from '../types.js';

const ALLOW_MULTIPLE_PRS_LABEL = 'allow-multiple-prs';

// GitHub compares the owner and the name of a repository without case.
function repositoryKey(owner: string, name: string): string {
  return `${owner}/${name}`.toLowerCase();
}

function repositoryKeyOf(pr: PullRequest): string {
  return repositoryKey(pr.repo.owner, pr.repo.name);
}

function issueKey(issue: LinkedIssue): string {
  return `${repositoryKey(issue.owner, issue.repo)}#${issue.number}`;
}

function isOlder(left: PullRequest, right: PullRequest): boolean {
  const leftCreatedAt = Date.parse(left.createdAt);
  const rightCreatedAt = Date.parse(right.createdAt);
  return (
    leftCreatedAt < rightCreatedAt ||
    (leftCreatedAt === rightCreatedAt && left.number < right.number)
  );
}

function closingIssuesOf(pr: PullRequest): LinkedIssue[] {
  return (pr.linkedIssues ?? []).filter((issue) => !issue.isFromPartOfReference);
}

export function pullRequestsOfSameIssue(
  pr: PullRequest,
  pullRequests: readonly PullRequest[],
): PullRequest[] {
  const issueKeys = new Set(
    closingIssuesOf(pr)
      .filter(
        (issue) =>
          repositoryKey(issue.owner, issue.repo) === repositoryKeyOf(pr) &&
          !issue.labels.includes(ALLOW_MULTIPLE_PRS_LABEL),
      )
      .map(issueKey),
  );
  if (issueKeys.size === 0) return [];
  return pullRequests.filter(
    (other) =>
      repositoryKeyOf(other) === repositoryKeyOf(pr) &&
      other.number !== pr.number &&
      closingIssuesOf(other).some((issue) => issueKeys.has(issueKey(issue))),
  );
}

export function isDuplicatePredicate(
  pr: PullRequest,
  { openPullRequests }: PredicateContext,
): BaseFactValue {
  const olderPullRequests = pullRequestsOfSameIssue(
    pr,
    openPullRequests?.pullRequests ?? [],
  ).filter((other) => isOlder(other, pr));
  const holds = olderPullRequests.length > 0;
  const hasOneOlderPullRequest = olderPullRequests.length === 1;
  const numbersOfOlderPullRequests = olderPullRequests
    .map((other) => `#${other.number}`)
    .join(', ');
  return {
    holds,
    summary: holds
      ? `${hasOneOlderPullRequest ? 'An older open PR' : 'Older open PRs'} (${numbersOfOlderPullRequests}) ${hasOneOlderPullRequest ? 'closes' : 'close'} the same issue`
      : 'No older open PR closes the same issue',
    details: holds
      ? `${hasOneOlderPullRequest ? 'An older open pull request' : 'Older open pull requests'} (${numbersOfOlderPullRequests}) ${hasOneOlderPullRequest ? 'closes' : 'close'} the same issue, and one pull request per issue is reviewed. A maintainer can label the issue \`${ALLOW_MULTIPLE_PRS_LABEL}\`.`
      : undefined,
  };
}
