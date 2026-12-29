import type { LinkedIssue, PullRequest } from './types.js';

export const ALLOW_MULTIPLE_PRS_LABEL = 'allow-multiple-prs';

export function closingIssuesOf(pr: PullRequest): LinkedIssue[] {
  return (pr.linkedIssues ?? []).filter((issue) => !issue.isFromPartOfReference);
}
