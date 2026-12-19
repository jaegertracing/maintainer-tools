// The difference between the plan of a pull request and its state: the
// changes that a run in write mode would make, in the order in which it
// would make them.

import { announcementMarker, commitMarker, policyCommentsOf } from '../policy-comments.js';
import type { PolicyComment } from '../policy-comments.js';
import { labelOutputName, labelPeriodStart, OWNED_LABELS } from '../rules/model.js';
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
// than the label that it explains.
const MILLISECONDS_NOTICE_MAY_PRECEDE_LABEL = 60 * 1000;

function sameBody(left: string, right: string): boolean {
  const normalized = (body: string): string => body.replaceAll('\r\n', '\n').trim();
  return normalized(left) === normalized(right);
}

// A comment without the commit marker is the notice of a replaced action,
// which wrote no announcement marker, so it also counts as naming a label of
// the plan when it was created after the label event, or at most
// `MILLISECONDS_NOTICE_MAY_PRECEDE_LABEL` before it.
function namesAnnouncedBy(
  pr: PullRequest,
  comment: PolicyComment,
  plan: Pick<Plan, 'namesAnnouncedOnlyByComment'>,
): string[] {
  if (comment.commitSha !== undefined) return comment.announcedNames;
  const createdAt = Date.parse(comment.createdAt);
  return [
    ...comment.announcedNames,
    ...OWNED_LABELS.filter((label) => {
      const periodStart = labelPeriodStart(pr, [label]);
      return (
        plan.namesAnnouncedOnlyByComment.includes(labelOutputName(label)) &&
        periodStart !== undefined &&
        createdAt + MILLISECONDS_NOTICE_MAY_PRECEDE_LABEL >= Date.parse(periodStart)
      );
    }).map(labelOutputName),
  ];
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

// The newest policy comment of the bot, minimized or not, as far as
// `commentDecision()` reads it. It is the record of what the author was
// told.
type NewestComment = Pick<
  PolicyComment,
  'body' | 'isOfReconciler' | 'isMinimized' | 'commitSha' | 'announcedNames'
>;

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

function textWithoutCommitMarker({ body, commitSha }: NewestComment): string {
  return commitSha === undefined ? body : body.replace(commitMarker(commitSha), '');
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
  const { commitSha } = newestCommentOfBot;
  const postedText = textWithoutCommitMarker(newestCommentOfBot);
  const getsCommitMarker = commitSha === undefined && headSha !== null;
  if (sameBody(postedText, text) && !getsCommitMarker) return { keeps: 'newest' };
  return {
    change: { kind: 'edit comment', text, commitSha: commitSha ?? headSha ?? undefined },
    keeps: 'newest',
  };
}

// A run does not edit a minimized comment to a list of problems, so a name
// that left the plan would stay in its markers, and a conflict, an owed
// issue or `stale` that returns on the same head commit would get no new
// comment. This edit takes the marker lines of those names out and leaves
// the visible text.
function editOfMarkersOfMinimizedComment(
  newestCommentOfBot: NewestComment,
  namesAnnouncedOnlyByComment: readonly string[],
): CommentDecision {
  const markersOfNamesThatLeftPlan = newestCommentOfBot.announcedNames
    .filter((name) => !namesAnnouncedOnlyByComment.includes(name))
    .map(announcementMarker);
  const postedText = textWithoutCommitMarker(newestCommentOfBot);
  const text = postedText
    .split('\n')
    .filter((line) => !markersOfNamesThatLeftPlan.includes(line.trim()))
    .join('\n')
    .trimEnd();
  // A marker that a person moved into a line with other text stays in the
  // comment, and without this check every run would send the same edit.
  if (sameBody(postedText, text)) return { keeps: 'all' };
  return {
    change: { kind: 'edit comment', text, commitSha: newestCommentOfBot.commitSha },
    keeps: 'all',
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
    | 'comment'
    | 'shouldClose'
    | 'isResolvedCommentWithheld'
    | 'isCommentEditWithheld'
    | 'isNewCommentWithheld'
    | 'namesAnnouncedOnlyByComment'
  >,
  headSha: string | null,
  newestCommentOfBot: NewestComment | undefined,
): CommentDecision {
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
    !plan.namesAnnouncedOnlyByComment.every((name) =>
      newestCommentOfBot.announcedNames.includes(name),
    )
  ) {
    // A comment that is posted before GitHub has computed the mergeable
    // state names no conflict, and the run that sees the conflict would
    // post a second new comment for it.
    if (plan.isNewCommentWithheld) return { keeps: 'all' };
    return newCommentInPlaceOfOthers(plan.comment, headSha);
  }
  if (newestCommentOfBot.isMinimized) {
    // A name that leaves the comment while GitHub has not settled an input
    // could return in the next run, which would then post a new comment.
    if (plan.isCommentEditWithheld) return { keeps: 'all' };
    return editOfMarkersOfMinimizedComment(newestCommentOfBot, plan.namesAnnouncedOnlyByComment);
  }
  if (plan.isCommentEditWithheld) return { keeps: 'newest' };
  return editOfNewestComment(newestCommentOfBot, plan.comment, headSha);
}

function commentChanges(pr: PullRequest, plan: Plan): Change[] {
  const commentsOfBot = policyCommentsOf(pr).filter((comment) => comment.isOfActionsBot);
  const visibleComments = commentsOfBot.filter((comment) => !comment.isMinimized);
  const newestCommentOfBot = newestComment(commentsOfBot);
  const { change, keeps } = commentDecision(
    plan,
    headShaOf(pr),
    newestCommentOfBot && {
      ...newestCommentOfBot,
      announcedNames: namesAnnouncedBy(pr, newestCommentOfBot, plan),
    },
  );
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
// keeps the flagged period unbroken. The comment follows the labels that
// it explains. Closing is last, after the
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
