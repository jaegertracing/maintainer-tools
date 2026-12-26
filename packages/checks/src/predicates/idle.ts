import { isPolicyComment } from '../policy-comments.js';
import type { BaseFactValue } from '../rules/model.js';
import { countText } from '../text.js';
import { agesOf } from '../types.js';
import type { PredicateContext, PullRequest } from '../types.js';
import { threadsAwaitingAuthor } from './unresolved_from_reviewer.js';

const DO_NOT_EXPIRE_LABEL = 'do-not-expire';
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

// A comment or a review of a bot and a policy comment are the voice of the
// automation, so they do not count. A push is dated by its commits,
// whoever authored them, because GraphQL returns no time of a push.
export function lastActivityByPersonAt(pr: PullRequest): number {
  const times = [
    pr.createdAt,
    ...pr.comments
      .filter(
        (comment) =>
          !comment.authorIsBot && (comment.body === undefined || !isPolicyComment(comment.body)),
      )
      .map((comment) => comment.createdAt),
    ...pr.reviews.filter((review) => !review.authorIsBot).map((review) => review.submittedAt),
    ...pr.commits.map((commit) => commit.committedDate),
  ];
  return Math.max(...times.map((time) => Date.parse(time)));
}

// Without the comments of the review threads that wait for the author, a
// review of a bot on a pull request that was quiet before it would make the
// pull request idle on the same day.
function silenceStartedAt(pr: PullRequest): number {
  const threadCommentTimes = threadsAwaitingAuthor(pr).flatMap((thread) =>
    thread.comments.map((comment) => Date.parse(comment.createdAt)),
  );
  return Math.max(lastActivityByPersonAt(pr), ...threadCommentTimes);
}

export function quietPredicate(pr: PullRequest, context: PredicateContext): BaseFactValue {
  const { idleNoticeDays } = agesOf(context);
  const quietDays = Math.floor(
    (context.now.getTime() - silenceStartedAt(pr)) / MILLISECONDS_PER_DAY,
  );
  const holds = quietDays >= idleNoticeDays;
  return {
    holds,
    summary: holds
      ? `No person has acted on the PR for ${countText(quietDays, 'day')} (threshold: ${idleNoticeDays})`
      : `A person acted on the PR ${countText(quietDays, 'day')} ago`,
    details: holds
      ? `No person has commented on this pull request or pushed to it for ${countText(idleNoticeDays, 'day')}.`
      : undefined,
  };
}

export function doNotExpirePredicate(pr: PullRequest): boolean {
  return pr.labels.includes(DO_NOT_EXPIRE_LABEL);
}
