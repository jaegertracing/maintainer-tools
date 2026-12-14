import type { BaseFactValue } from '../rules/model.js';
import type { PullRequest } from '../types.js';

export function resolvedWithoutReplyPredicate(pr: PullRequest): BaseFactValue {
  const threads = pr.reviewThreads ?? [];
  const authorLogin = pr.author?.login;
  if (!authorLogin) return { holds: false, summary: 'No author' };

  let offenderCount = 0;
  for (const t of threads) {
    if (!t.isResolved) continue;
    if (t.resolvedBy !== authorLogin) continue;
    const reviewerComments = t.comments.filter((c) => c.author && c.author !== authorLogin);
    if (reviewerComments.length === 0) continue;
    const latestReviewer = Math.max(...reviewerComments.map((c) => Date.parse(c.createdAt)));
    const replied = t.comments.some(
      (c) => c.author === authorLogin && Date.parse(c.createdAt) > latestReviewer,
    );
    if (!replied) offenderCount++;
  }

  const triggered = offenderCount > 0;
  // The count is conceptually part of the result but a `BaseFactValue` has
  // no structured-data slot. Consumers that need the count (the triage row flag
  // `[RESOLVED-W/O-REPLY: N]`) recompute it directly from
  // `pr.reviewThreads` — same data, same cost, no extra API.
  return {
    holds: triggered,
    summary: triggered
      ? `Author resolved ${offenderCount} review thread(s) without replying to the reviewer`
      : 'No author-resolved-without-reply threads',
  };
}
