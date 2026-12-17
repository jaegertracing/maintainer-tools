// The difference between the plan of a pull request and its state: the
// changes that a run in write mode would make, in the order in which it
// would make them.

import { ruleSet } from '../policy.js';
import { commitMarker, policyCommentsOf } from '../policy-comments.js';
import type { PolicyComment } from '../policy-comments.js';
import { labelPeriodStart, labelsOfLabelAge, OWNED_LABELS } from '../rules/model.js';
import type { OwnedLabel } from '../rules/model.js';
import { headShaOf } from '../types.js';
import type { PullRequest } from '../types.js';
import { CLOSING_SENTENCE, RESOLVED_COMMENT_TEXT } from './plan.js';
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

// The labels that start a notice period: the labels whose age a label age
// of the rule set measures.
const LABELS_WITH_NOTICE_PERIOD: ReadonlySet<OwnedLabel> = new Set(
  ruleSet.baseFacts.flatMap(labelsOfLabelAge),
);

function sameBody(left: string, right: string): boolean {
  const normalized = (body: string): string => body.replaceAll('\r\n', '\n').trim();
  return normalized(left) === normalized(right);
}

// GitHub notifies the author of a new comment and not of an edited one, so
// the author was told about a label when a policy comment was created after
// the pull request got the label. `hasNoticeAfterLabel` says whether such a
// comment exists for a label.
export function wasToldAboutLabelsWithNoticePeriod(
  plannedLabels: readonly OwnedLabel[],
  labelsWithNoticePeriod: ReadonlySet<OwnedLabel>,
  carriedLabels: readonly string[],
  hasNoticeAfterLabel: (label: OwnedLabel) => boolean,
): boolean {
  return plannedLabels
    .filter((label) => labelsWithNoticePeriod.has(label))
    .every((label) => carriedLabels.includes(label) && hasNoticeAfterLabel(label));
}

function hasPolicyCommentAfterLabel(
  pr: PullRequest,
  label: OwnedLabel,
  policyComments: readonly PolicyComment[],
): boolean {
  const periodStart = labelPeriodStart(pr, [label]);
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
  // Whether a policy comment is newer than each planned label that has a
  // label age. Such a label starts a notice period, and a run that adds it
  // has no such comment yet.
  toldAuthorAboutLabelsWithNoticePeriod: boolean;
  // The newest policy comment of the bot, minimized or not.
  newestComment?: Pick<PolicyComment, 'body' | 'isOfReconciler' | 'isMinimized' | 'commitSha'>;
}

type NewestComment = NonNullable<PostedComments['newestComment']>;

export interface CommentDecision {
  // An edit changes the newest comment of the bot. `text` has no commit
  // marker, and `commitSha` is the commit that the comment names after the
  // change.
  change?: {
    kind: 'create comment' | 'edit comment';
    text: string;
    commitSha: string | undefined;
  };
  // The comments of the bot that stay visible. A run minimizes the others.
  keeps: 'all' | 'none' | 'newest';
}

function bodyWithCommitMarker({ text, commitSha }: NonNullable<CommentDecision['change']>): string {
  return commitSha === undefined ? text : `${text}\n${commitMarker(commitSha)}`;
}

// A new comment is the last entry of the thread and notifies the author. An
// edited comment does neither, and on a long thread GitHub may fold it away.
function newCommentInPlaceOfOthers(text: string, headSha: string | null): CommentDecision {
  return {
    change: { kind: 'create comment', text, commitSha: headSha ?? undefined },
    keeps: 'none',
  };
}

// An edit keeps the commit that the comment names, so a problem that
// appears after a push that left the pull request without a problem gets a
// new comment. A run that stopped after it posted or edited the comment
// finds the text posted, and it only minimizes the comments before that
// comment.
function editOfNewestComment(
  newestCommentOfBot: NewestComment,
  text: string,
  headSha: string | null,
): CommentDecision {
  const { body, commitSha } = newestCommentOfBot;
  const postedText = commitSha === undefined ? body : body.replace(commitMarker(commitSha), '');
  const getsCommitMarker = commitSha === undefined && headSha !== null;
  if (sameBody(postedText, text) && !getsCommitMarker) return { keeps: 'newest' };
  return {
    change: { kind: 'edit comment', text, commitSha: commitSha ?? headSha ?? undefined },
    keeps: 'newest',
  };
}

// A comment that names no commit, such as the comment of a replaced action,
// counts as posted for the head commit, so that the first run edits it and
// posts no second comment. A minimized one does not count: a run does not
// edit a minimized comment to a list of problems, so it would never name a
// commit, and no later push would bring a new comment.
function isPostedForHeadCommit(comment: NewestComment, headSha: string | null): boolean {
  if (comment.commitSha === undefined) return !comment.isMinimized;
  return headSha === null || comment.commitSha === headSha;
}

// What a run does with the comments of the bot. The reconciler and
// `plan-history` share this decision, so that the replay predicts the
// comment changes of a run in write mode. "The comment" in RFC 0003 lists
// the cases in the order in which the function decides them.
export function commentDecision(
  plan: Pick<
    Plan,
    'comment' | 'shouldClose' | 'isResolvedCommentWithheld' | 'isCommentEditWithheld'
  >,
  headSha: string | null,
  posted: PostedComments,
): CommentDecision {
  const newestCommentOfBot = posted.newestComment;
  if (plan.comment === null) {
    if (newestCommentOfBot?.isOfReconciler !== true || plan.isResolvedCommentWithheld) {
      return { keeps: 'all' };
    }
    return editOfNewestComment(newestCommentOfBot, RESOLVED_COMMENT_TEXT, headSha);
  }
  if (plan.shouldClose) {
    // The reason has to stand next to the closing, at the end of the thread.
    // A run that stopped after the comment may have closed another pull
    // request before, and that closing can take a reason away from this
    // one. The comment that closes therefore counts as posted whatever
    // reasons it lists.
    const isClosingPosted =
      newestCommentOfBot?.isOfReconciler === true &&
      newestCommentOfBot.body.includes(CLOSING_SENTENCE);
    return isClosingPosted ? { keeps: 'newest' } : newCommentInPlaceOfOthers(plan.comment, headSha);
  }
  if (
    newestCommentOfBot === undefined ||
    !isPostedForHeadCommit(newestCommentOfBot, headSha) ||
    !posted.toldAuthorAboutLabelsWithNoticePeriod
  ) {
    return newCommentInPlaceOfOthers(plan.comment, headSha);
  }
  if (newestCommentOfBot.isMinimized) return { keeps: 'all' };
  if (plan.isCommentEditWithheld) return { keeps: 'newest' };
  return editOfNewestComment(newestCommentOfBot, plan.comment, headSha);
}

function commentChanges(pr: PullRequest, plan: Plan): Change[] {
  const policyComments = policyCommentsOf(pr);
  const commentsOfBot = policyComments.filter((comment) => comment.isOfActionsBot);
  const visibleComments = commentsOfBot.filter((comment) => !comment.isMinimized);
  const newestCommentOfBot = newestComment(commentsOfBot);
  const { change, keeps } = commentDecision(plan, headShaOf(pr), {
    toldAuthorAboutLabelsWithNoticePeriod: wasToldAboutLabelsWithNoticePeriod(
      plan.labels,
      LABELS_WITH_NOTICE_PERIOD,
      pr.labels,
      (label) => hasPolicyCommentAfterLabel(pr, label, policyComments),
    ),
    newestComment: newestCommentOfBot,
  });
  const keptComments: readonly (PolicyComment | undefined)[] = {
    all: visibleComments,
    none: [],
    newest: [newestCommentOfBot],
  }[keeps];
  return [
    ...(change?.kind === 'create comment'
      ? [{ kind: change.kind, body: bodyWithCommitMarker(change) }]
      : []),
    ...(change?.kind === 'edit comment' && newestCommentOfBot
      ? [{ kind: change.kind, id: newestCommentOfBot.id, body: bodyWithCommitMarker(change) }]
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
