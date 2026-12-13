// The predicates of the turn policy. It is the turn of the author when a
// maintainer spoke after the author last acted. A maintainer speaks with a
// comment or with a review that is not an approval. An approval supersedes
// what the same maintainer said before it. The author acts with a comment, a
// review or a commit.

import { canWriteToRepositoryOf } from '../collaborators.js';
import { sameLogin } from '../logins.js';
import { isPolicyComment } from '../policy-comments.js';
import type { BaseFactValue } from '../rules/model.js';
import type { PredicateContext, PullRequest } from '../types.js';

function latestTime(times: string[]): number | undefined {
  return times.length === 0 ? undefined : Math.max(...times.map((time) => Date.parse(time)));
}

// The commits that count as the author acting. A merge commit that GitHub
// attributes to another account is the "Update branch" of a maintainer, and
// it answers nothing for the author. Every other commit counts, because an
// author also commits under a second account or under an unknown email.
export function commitsOfAuthor(pr: PullRequest): PullRequest['commits'] {
  const author = pr.author?.login;
  return pr.commits.filter(
    (commit) =>
      commit.parents < 2 ||
      commit.authorLogin == null ||
      (author !== undefined && sameLogin(commit.authorLogin, author)),
  );
}

function conversationOf(pr: PullRequest, context: PredicateContext) {
  const author = pr.author?.login;
  const isAuthor = (login: string | null): boolean =>
    login !== null && author !== undefined && sameLogin(login, author);
  const isMaintainer = (login: string | null): boolean =>
    login !== null && !isAuthor(login) && canWriteToRepositoryOf(pr, login, context);
  // A policy comment tells the author about a policy and answers nobody, so
  // it is the activity of neither side, whoever posted it.
  const commentsOfPeople = pr.comments.filter(
    (comment) => comment.body === undefined || !isPolicyComment(comment.body),
  );
  return {
    isAuthor,
    commentsOfPeople,
    commentsOfMaintainers: commentsOfPeople.filter((comment) => isMaintainer(comment.author)),
    reviewsOfMaintainers: pr.reviews.filter((review) => isMaintainer(review.author)),
  };
}

export function maintainerTookPartPredicate(pr: PullRequest, context: PredicateContext): boolean {
  const { commentsOfMaintainers, reviewsOfMaintainers } = conversationOf(pr, context);
  return commentsOfMaintainers.length > 0 || reviewsOfMaintainers.length > 0;
}

export function maintainerSpokeLastPredicate(
  pr: PullRequest,
  context: PredicateContext,
): BaseFactValue {
  const { isAuthor, commentsOfPeople, commentsOfMaintainers, reviewsOfMaintainers } =
    conversationOf(pr, context);

  // An approval asks nothing of the author.
  const approvals = pr.reviews.filter((review) => review.state === 'APPROVED');
  const isSupersededByApproval = (login: string | null, time: string): boolean =>
    approvals.some(
      (approval) =>
        approval.author !== null &&
        login !== null &&
        sameLogin(approval.author, login) &&
        Date.parse(approval.submittedAt) > Date.parse(time),
    );

  const lastMaintainerActivityAt = latestTime([
    ...commentsOfMaintainers
      .filter((comment) => !isSupersededByApproval(comment.author, comment.createdAt))
      .map((comment) => comment.createdAt),
    ...reviewsOfMaintainers
      .filter(
        (review) =>
          (review.state === 'CHANGES_REQUESTED' || review.state === 'COMMENTED') &&
          !isSupersededByApproval(review.author, review.submittedAt),
      )
      .map((review) => review.submittedAt),
  ]);
  const lastAuthorActivityAt = latestTime([
    ...commentsOfPeople
      .filter((comment) => isAuthor(comment.author))
      .map((comment) => comment.createdAt),
    // GitHub records a reply of the author in a review thread as a review.
    ...pr.reviews.filter((review) => isAuthor(review.author)).map((review) => review.submittedAt),
    // GraphQL returns no time of a push, so a push is dated by its commits.
    ...commitsOfAuthor(pr).map((commit) => commit.committedDate),
  ]);

  const holds =
    lastMaintainerActivityAt !== undefined &&
    (lastAuthorActivityAt === undefined || lastMaintainerActivityAt > lastAuthorActivityAt);
  return {
    holds,
    summary: holds
      ? 'A maintainer commented or reviewed, other than with an approval, after the last comment, review or commit of the author, and has not approved since'
      : 'No comment or review of a maintainer, other than an approval, is newer than the last activity of the author and the last approval of that maintainer',
    details: holds
      ? 'A maintainer commented on this pull request or reviewed it, and its author has not answered since.'
      : undefined,
  };
}
