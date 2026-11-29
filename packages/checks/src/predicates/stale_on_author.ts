import type { BaseFactValue } from '../rules/model.js';
import { agesOf } from '../types.js';
import type { PredicateContext, PullRequest } from '../types.js';

// `stale_on_author` is a flag of the triage report and hides nothing: it
// holds when the PR carries the `stale` label or its last update is older
// than `staleOnAuthorDays` of the config, whoever has to act next.

export function staleOnAuthorPredicate(pr: PullRequest, context: PredicateContext): BaseFactValue {
  const staleDays = agesOf(context).staleOnAuthorDays;
  const now = context.now;
  const updated = new Date(pr.updatedAt);
  const ageDays = (now.getTime() - updated.getTime()) / (1000 * 60 * 60 * 24);

  const hasStaleLabel = pr.labels.includes('stale');
  const triggered = hasStaleLabel || ageDays > staleDays;

  return {
    holds: triggered,
    summary: hasStaleLabel
      ? 'PR carries the `stale` label'
      : triggered
        ? `No update for ${Math.floor(ageDays)} days (threshold: ${staleDays})`
        : `Last update ${Math.floor(ageDays)} days ago`,
  };
}
