import { hasIssueRef } from '../issue-refs.js';
import type { BaseFactValue } from '../rules/model.js';
import type { PullRequest } from '../types.js';
import { noIssueNeededPredicate } from './needs_issue.js';

// The `missing-issue` label marks a PR that has no open `help wanted` issue
// linked. The body check cannot see the labels of an issue, so the label is
// checked first.
const MISSING_ISSUE_LABEL = 'missing-issue';

export function missingIssueLabelPredicate(pr: PullRequest): boolean {
  return pr.labels.includes(MISSING_ISSUE_LABEL);
}

export function noLinkedIssuePredicate(pr: PullRequest): BaseFactValue {
  if (missingIssueLabelPredicate(pr)) {
    return {
      holds: true,
      summary: 'PR is not linked to an open `help wanted` issue (`missing-issue` label)',
    };
  }
  if (noIssueNeededPredicate(pr)) {
    return {
      holds: false,
      summary: 'Linked-issue check skipped (`no-issue-needed` label)',
    };
  }
  const triggered = !hasIssueRef(pr.body ?? '');
  return {
    holds: triggered,
    summary: triggered
      ? 'PR does not reference an issue with `Fixes #N` or `Part of #N`'
      : 'PR references a linked issue',
    details: triggered
      ? 'Add a line like `Fixes #1234` to the PR description if the PR completes the issue, so that the issue closes on merge, or `Part of #1234` if it delivers one part of it.'
      : undefined,
  };
}
