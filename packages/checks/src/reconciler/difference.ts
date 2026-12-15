// The difference between the plan of a pull request and its state: the
// changes that a run in write mode would make, in the order in which it
// would make them.

import { ruleSet } from '../policy.js';
import { policyCommentsOf } from '../policy-comments.js';
import type { PolicyComment } from '../policy-comments.js';
import { labelOutputName, labelPeriodStart, OWNED_LABELS } from '../rules/model.js';
import type { OwnedLabel } from '../rules/model.js';
import type { PullRequest } from '../types.js';
import { CLOSING_SENTENCE, RESOLVED_COMMENT_BODY } from './plan.js';
import type { Plan } from './plan.js';

export type Change =
  | { kind: 'add label'; label: OwnedLabel }
  | { kind: 'remove label'; label: OwnedLabel }
  | { kind: 'create comment'; body: string }
  | { kind: 'edit comment'; id: string; body: string }
  | { kind: 'minimize comment'; id: string }
  | { kind: 'close' };

// `pr-linked-issue` and `actions/stale` post their comment before they add
// their label: in jaeger and jaeger-ui the comment is up to one second older
// than the label that it explains. A policy comment therefore counts as the
// notice of a label that follows it within a minute. The allowance covers
// the comments of the reconciler too, because the reconciler edits the
// comment of a replaced action into its own without a new creation time.
const MILLISECONDS_NOTICE_MAY_PRECEDE_LABEL = 60 * 1000;

function sameBody(left: string, right: string): boolean {
  const normalized = (body: string): string => body.replaceAll('\r\n', '\n').trim();
  return normalized(left) === normalized(right);
}

// The group of a label is the label and the labels that the rule set declares
// exclusive with it. The reconciler treats the labels of a group as one
// reason, so a swap between them does not notify the author again.
function noticeLabelGroupOf(label: OwnedLabel): OwnedLabel[] {
  const exclusions = ruleSet.exclusions.filter((pair) => pair.includes(labelOutputName(label)));
  return OWNED_LABELS.filter(
    (other) => other === label || exclusions.flat().includes(labelOutputName(other)),
  );
}

// GitHub notifies the author of a new comment and not of an edited one. The
// author was therefore told about a label when a policy comment exists that
// was created after the pull request got the label. A label that this run
// adds has no such comment yet. `hasNoticeAfterLabelOf` says whether such a
// comment exists for the labels of one group.
export function wasToldAboutLabels(
  plannedLabels: readonly OwnedLabel[],
  carriedLabels: readonly string[],
  hasNoticeAfterLabelOf: (group: readonly OwnedLabel[]) => boolean,
): boolean {
  return plannedLabels.every((label) => {
    const group = noticeLabelGroupOf(label);
    return group.some((member) => carriedLabels.includes(member)) && hasNoticeAfterLabelOf(group);
  });
}

function hasPolicyCommentAfterLabelOf(
  pr: PullRequest,
  group: readonly OwnedLabel[],
  policyComments: readonly PolicyComment[],
): boolean {
  const periodStart = labelPeriodStart(pr, group);
  // No event dates the label when the events were not gathered or when
  // more than 100 followed it. Any policy comment then counts as its
  // notice, or the pull request would get a new comment on every run.
  if (periodStart === undefined) return policyComments.length > 0;
  return policyComments.some(
    (comment) =>
      Date.parse(comment.createdAt) + MILLISECONDS_NOTICE_MAY_PRECEDE_LABEL >=
      Date.parse(periodStart),
  );
}

// Of two comments with the same time, the later one in the thread is the
// newer, because GitHub returns the comments in the order of the thread.
function newestComment(comments: readonly PolicyComment[]): PolicyComment | undefined {
  return comments.reduce<PolicyComment | undefined>(
    (newest, comment) =>
      newest === undefined || Date.parse(comment.createdAt) >= Date.parse(newest.createdAt)
        ? comment
        : newest,
    undefined,
  );
}

// The comments that the bot posted on a pull request, as far as
// `commentDecision()` reads them. They are the record of what the author
// was told, minimized or not.
export interface PostedComments {
  hasCommentOfReconciler: boolean;
  toldAuthorAboutPlannedLabels: boolean;
  // The newest comment, minimized or not.
  newestComment?: { body: string; isOfReconciler: boolean; isMinimized: boolean };
  // The body of the newest visible comment. Only a visible one is edited
  // or kept.
  newestVisibleBody?: string;
}

export interface CommentDecision {
  change?: { kind: 'create comment' | 'edit comment'; body: string };
  // The comments of the bot that stay visible. A run minimizes the others.
  keeps: 'all' | 'none' | 'newest' | 'newest visible';
}

// A new comment is the last entry of the thread and notifies the author. An
// edited comment does neither, and on a long thread GitHub may fold it away.
function newCommentInPlaceOfOthers(body: string): CommentDecision {
  return { change: { kind: 'create comment', body }, keeps: 'none' };
}

// What a run does with the comments of the bot. The reconciler decides it
// from the comments of the pull request, and `plan-history` from the
// comments that its replay of the runs before left.
export function commentDecision(
  plan: Pick<
    Plan,
    'labels' | 'comment' | 'shouldClose' | 'isResolvedCommentWithheld' | 'isCommentEditWithheld'
  >,
  posted: PostedComments,
): CommentDecision {
  // A run that stopped after it posted its comment has posted the text
  // already, and the next run only minimizes the comments before it.
  const isPosted = (body: string): boolean =>
    posted.newestComment !== undefined && sameBody(posted.newestComment.body, body);
  if (plan.comment === null) {
    // The run posts the resolved comment. A pull request that has no comment
    // of the reconciler has no earlier comment for it to answer, and the
    // comment of a replaced action is left as it is.
    if (!posted.hasCommentOfReconciler) return { keeps: 'all' };
    if (plan.isResolvedCommentWithheld) return { keeps: 'all' };
    return isPosted(RESOLVED_COMMENT_BODY)
      ? { keeps: 'newest' }
      : newCommentInPlaceOfOthers(RESOLVED_COMMENT_BODY);
  }
  if (plan.shouldClose) {
    // The reason has to stand next to the closing, at the end of the thread.
    // A run that stopped after the comment may have closed another pull
    // request before, and that closing can take a reason away from this
    // one. The comment that closes therefore counts as posted whatever
    // reasons it lists.
    const isClosingPosted =
      posted.newestComment?.isOfReconciler === true &&
      posted.newestComment.body.includes(CLOSING_SENTENCE);
    return isClosingPosted ? { keeps: 'newest' } : newCommentInPlaceOfOthers(plan.comment);
  }
  // A newest comment that is the resolved comment told the author nothing
  // of what the comment of the plan lists.
  if (!posted.toldAuthorAboutPlannedLabels || isPosted(RESOLVED_COMMENT_BODY)) {
    return newCommentInPlaceOfOthers(plan.comment);
  }
  // A plan without a label has no label time to compare a comment with, so
  // only a newest comment that is a visible notice of the reconciler counts
  // as what the author was told.
  const isNewestCommentVisibleNoticeOfReconciler =
    posted.newestComment?.isOfReconciler === true && !posted.newestComment.isMinimized;
  if (plan.labels.length === 0 && !isNewestCommentVisibleNoticeOfReconciler) {
    return newCommentInPlaceOfOthers(plan.comment);
  }
  // The author knows every reason, so a change of the text is no news. A
  // comment that a maintainer posted or that a person minimized told the
  // author, and it stays the notice.
  if (posted.newestVisibleBody === undefined) return { keeps: 'all' };
  return plan.isCommentEditWithheld || sameBody(posted.newestVisibleBody, plan.comment)
    ? { keeps: 'newest visible' }
    : { change: { kind: 'edit comment', body: plan.comment }, keeps: 'newest visible' };
}

function commentChanges(pr: PullRequest, plan: Plan): Change[] {
  const policyComments = policyCommentsOf(pr);
  const commentsOfBot = policyComments.filter((comment) => comment.isOfActionsBot);
  const visibleComments = commentsOfBot.filter((comment) => !comment.isMinimized);
  const newestCommentOfBot = newestComment(commentsOfBot);
  const newestVisibleComment = newestComment(visibleComments);
  const { change, keeps } = commentDecision(plan, {
    hasCommentOfReconciler: commentsOfBot.some((comment) => comment.isOfReconciler),
    toldAuthorAboutPlannedLabels: wasToldAboutLabels(plan.labels, pr.labels, (group) =>
      hasPolicyCommentAfterLabelOf(pr, group, policyComments),
    ),
    newestComment: newestCommentOfBot,
    newestVisibleBody: newestVisibleComment?.body,
  });
  const keptComments: readonly (PolicyComment | undefined)[] = {
    all: visibleComments,
    none: [],
    newest: [newestCommentOfBot],
    'newest visible': [newestVisibleComment],
  }[keeps];
  return [
    ...(change?.kind === 'create comment' ? [{ kind: change.kind, body: change.body }] : []),
    ...(change?.kind === 'edit comment' && newestVisibleComment
      ? [{ kind: change.kind, id: newestVisibleComment.id, body: change.body }]
      : []),
    ...visibleComments
      .filter((comment) => !keptComments.includes(comment))
      .map((comment) => ({ kind: 'minimize comment' as const, id: comment.id })),
  ];
}

// The order is the order in which a run in write mode applies the changes.
// Labels are added before others are removed, so a swap of the flag labels
// keeps the flagged period unbroken. The comment follows the labels, so it
// is newer than the label that it explains. Closing is last, after the
// comment says that the pull request is closed.
export function changesOf(pr: PullRequest, plan: Plan): Change[] {
  return [
    ...OWNED_LABELS.filter(
      (label) => plan.labels.includes(label) && !pr.labels.includes(label),
    ).map((label) => ({ kind: 'add label', label }) as const),
    ...OWNED_LABELS.filter(
      (label) => !plan.labels.includes(label) && pr.labels.includes(label),
    ).map((label) => ({ kind: 'remove label', label }) as const),
    ...commentChanges(pr, plan),
    ...(plan.shouldClose ? [{ kind: 'close' } as const] : []),
  ];
}
