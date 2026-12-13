import type { BaseFactValue } from '../rules/model.js';
import type { PullRequest } from '../types.js';

// GitHub reports UNKNOWN while it computes the mergeable state, which says
// neither that the branch has a conflict nor that it has none.
export function mergeableUnknownPredicate(pr: PullRequest): boolean {
  return pr.mergeable === 'UNKNOWN';
}

export function mergeConflictPredicate(pr: PullRequest): BaseFactValue {
  const triggered = pr.mergeable === 'CONFLICTING';
  return {
    holds: triggered,
    summary: triggered
      ? 'Branch has merge conflicts with the base branch'
      : 'No merge conflicts detected',
    details: triggered
      ? 'This pull request has a conflict with the base branch. Rebase the branch or merge the base branch into it.'
      : undefined,
  };
}
