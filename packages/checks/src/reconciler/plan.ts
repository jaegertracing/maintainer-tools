// The plan of a pull request: the state that the rules derive for it. It
// holds the labels that the reconciler owns, the text of the comment, and
// whether the pull request is closed.

import {
  authorOwesIssue,
  authorOwesPush,
  commentEditWithheld,
  resolvedCommentWithheld,
} from '../policy.js';
import { LIFECYCLE_COMMENT_MARKER } from '../policy-comments.js';
import { plannedOutputsOf, supportingFacts } from '../rules/evaluate.js';
import type { Verdict } from '../rules/evaluate.js';
import { labelOutputName, OutputName } from '../rules/model.js';
import type { OwnedLabel } from '../rules/model.js';
import { doNotExpirePredicate } from '../predicates/idle.js';
import type { PolicyAges, PullRequest } from '../types.js';

// The text of the comment that tells the author that the state which an
// earlier comment reported no longer holds.
export const RESOLVED_COMMENT_BODY = `${LIFECYCLE_COMMENT_MARKER}\nThis pull request now meets the contribution policies that the earlier comment reported, and nothing blocks it.`;

// The sentence by which a comment says that it closes the pull request.
export const CLOSING_SENTENCE =
  'pull request is closed, because its notice period has passed and the following still holds.';

export interface Plan {
  // The labels of the reconciler that the pull request should carry.
  labels: OwnedLabel[];
  // The text that the comment should have, or null when the rules derive no
  // comment.
  comment: string | null;
  shouldClose: boolean;
  // Whether `author_owes_push` holds: the rollup is red or the branch has a
  // conflict, as the rules count them. A pull request that owes a push is
  // not told that nothing blocks it.
  authorOwesPush: boolean;
  // Whether `resolved_comment_withheld` holds: GitHub has not settled an
  // input of the run, so the comment that nothing blocks the pull request
  // waits, or the author is a dependency bot, which never gets it. Only
  // that comment is withheld: a planned comment is still posted, and the
  // notice is still minimized when the author owes a push.
  isResolvedCommentWithheld: boolean;
  // Whether `comment_edit_withheld` holds.
  isCommentEditWithheld: boolean;
  // Why each output of the plan holds, as the premises of the reasons that
  // held, for the report.
  reasons: Record<string, string[]>;
}

// The sentence that tells the author when the pull request will be closed.
// A pull request whose author owes an issue is told before it is `stale`,
// because otherwise its author first reads of a closing when the notice
// period has started.
function closingNotice(
  pr: PullRequest,
  verdict: Verdict,
  labels: readonly OwnedLabel[],
  ages: PolicyAges,
): string | undefined {
  if (labels.includes('stale')) {
    return `This pull request is closed ${ages.idleCloseDays} days after it was labelled \`stale\`, unless someone comments or pushes before that.`;
  }
  // A pull request with `do-not-expire` is never closed.
  if (verdict.holds(authorOwesIssue) && !doNotExpirePredicate(pr)) {
    return `While it has no approved issue, this pull request is labelled \`stale\` after ${ages.idleNoticeDays} days without a comment or a push, and it is closed ${ages.idleCloseDays} days after that.`;
  }
  return undefined;
}

// A comment that closes the pull request says so first and warns of
// nothing, because the notice period that it would warn of has passed.
function commentBody(
  pr: PullRequest,
  verdict: Verdict,
  labels: readonly OwnedLabel[],
  ages: PolicyAges,
): string {
  const reasons = supportingFacts(verdict, OutputName.Comment).map(
    (fact) => `- ${verdict.details(fact) ?? verdict.summary(fact)!}`,
  );
  // GraphQL returns the login of a bot without `[bot]`, so a mention of it
  // would reach whichever account has that name.
  const mention = pr.author && pr.author.typename !== 'Bot' ? `@${pr.author.login}, this` : 'This';
  const lines = verdict.outputsThatHold.includes(OutputName.Close)
    ? [
        `${mention} ${CLOSING_SENTENCE}`,
        '',
        ...reasons,
        '',
        'It can be reopened once that has changed.',
      ]
    : [
        `${mention} pull request needs attention.`,
        '',
        ...reasons,
        '',
        closingNotice(pr, verdict, labels, ages) ?? '',
      ];
  return [LIFECYCLE_COMMENT_MARKER, ...lines].join('\n').trimEnd();
}

export function commentFactsOf(
  verdict: Verdict,
): Pick<Plan, 'authorOwesPush' | 'isResolvedCommentWithheld' | 'isCommentEditWithheld'> {
  return {
    authorOwesPush: verdict.holds(authorOwesPush),
    isResolvedCommentWithheld: verdict.holds(resolvedCommentWithheld),
    isCommentEditWithheld: verdict.holds(commentEditWithheld),
  };
}

// `ages` are the ages that the verdict was decided with, for the deadlines
// that the comment states.
export function planOf(pr: PullRequest, verdict: Verdict, ages: PolicyAges): Plan {
  const { labels, hasComment, shouldClose } = plannedOutputsOf(verdict);
  const reasons: Record<string, string[]> = {};
  for (const name of [...labels.map(labelOutputName), ...(shouldClose ? [OutputName.Close] : [])]) {
    reasons[name] = verdict.reasons({ kind: 'output', name });
  }
  return {
    labels,
    comment: hasComment ? commentBody(pr, verdict, labels, ages) : null,
    shouldClose,
    ...commentFactsOf(verdict),
    reasons,
  };
}
