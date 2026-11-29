import type { BaseFactValue } from '../rules/model.js';
import type { PullRequest } from '../types.js';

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
