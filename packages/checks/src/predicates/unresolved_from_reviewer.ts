import type { BaseFactValue } from '../rules/model.js';
import type { PullRequest } from '../types.js';

type ReviewThread = NonNullable<PullRequest['reviewThreads']>[number];

export function threadsAwaitingAuthor(pr: PullRequest): ReviewThread[] {
  const authorLogin = pr.author?.login;
  if (!authorLogin) return [];
  return (pr.reviewThreads ?? []).filter((t) => {
    if (t.isResolved || t.comments.length === 0) return false;
    const latest = t.comments.reduce((a, b) =>
      Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a,
    );
    return latest.author !== authorLogin;
  });
}

export function unresolvedFromReviewerPredicate(pr: PullRequest): BaseFactValue {
  if (!pr.author?.login) return { holds: false, summary: 'No author to compare against' };

  const offenders = threadsAwaitingAuthor(pr);

  const triggered = offenders.length > 0;
  return {
    holds: triggered,
    summary: triggered
      ? `${offenders.length} review thread(s) waiting for the author`
      : 'No unresolved review threads awaiting an author reply',
    details: triggered
      ? `${offenders.length} review ${offenders.length === 1 ? 'thread waits' : 'threads wait'} for the author: the newest comment in ${offenders.length === 1 ? 'it' : 'each'} is not the author's. Answer each one or resolve it; a thread of a review bot counts too.`
      : undefined,
  };
}
