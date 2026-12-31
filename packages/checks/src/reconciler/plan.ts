// The plan of a pull request: the state that the rules derive for it. It
// holds the labels that the reconciler owns, the text of the comment, and
// whether the pull request is closed.

import {
  authorOwesIssue,
  commentEditWithheld,
  idle,
  newCommentWithheld,
  resolvedCommentWithheld,
  ruleSet as policyRuleSet,
} from '../policy.js';
import { announcementMarker, LIFECYCLE_COMMENT_MARKER } from '../policy-comments.js';
import {
  factsLeadingTo,
  labelsWithNoticePeriodOf,
  plannedOutputsOf,
  supportingFacts,
} from '../rules/evaluate.js';
import type { RuleSet, Verdict } from '../rules/evaluate.js';
import { labelOutputName, OutputName } from '../rules/model.js';
import type { OwnedLabel } from '../rules/model.js';
import { doNotExpirePredicate } from '../predicates/idle.js';
import { countText } from '../text.js';
import type { PolicyAges, PullRequest } from '../types.js';

const APPEAL_PARAGRAPH =
  'This comment is from the automated PR lifecycle check of this repository, which applies the [contributing guidelines](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md). If you think it is wrong, reply here or ask in the `#jaeger` channel on [Slack](https://www.jaegertracing.io/get-in-touch/).';

// The text that a comment gets when every problem that it listed is gone.
export const RESOLVED_COMMENT_TEXT = `${LIFECYCLE_COMMENT_MARKER}\nEverything that this comment listed is resolved.\n\n${APPEAL_PARAGRAPH}`;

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
  // Whether `resolved_comment_withheld` holds: GitHub has not settled an
  // input of the run, so the edit to `RESOLVED_COMMENT_TEXT` waits, or the
  // author is a dependency bot, whose comment never gets that text. Only
  // that edit is withheld: a planned comment is still posted.
  isResolvedCommentWithheld: boolean;
  // Whether `comment_edit_withheld` holds.
  isCommentEditWithheld: boolean;
  // Whether `new_comment_withheld` holds.
  isNewCommentWithheld: boolean;
  // The names of what the author learns of only from a new comment: each
  // fact that leads to the comment and that only the comment announces, and
  // the output of each planned label with a notice period.
  namesAnnouncedOnlyByComment: string[];
  // Why each output of the plan holds, as the premises of the reasons that
  // held, for the report.
  reasons: Record<string, string[]>;
}

// The sentence that tells the author when the pull request will be closed.
// A pull request whose author owes an issue is told before it is `stale`,
// because otherwise its author first reads of a closing when the notice
// period has started.
function closingNotice(pr: PullRequest, verdict: Verdict, ages: PolicyAges): string | undefined {
  if (verdict.holds(idle)) {
    return `This pull request is closed ${countText(ages.idleCloseDays, 'day')} after it was labelled \`stale\`, unless someone comments or pushes before that.`;
  }
  // A pull request with `do-not-expire` is never closed.
  if (verdict.holds(authorOwesIssue) && !doNotExpirePredicate(pr)) {
    return `If nobody comments, reviews or pushes for ${countText(ages.idleNoticeDays, 'day')} after this pull request got \`waiting-for-author\`, it is labelled \`stale\`, and it is closed ${countText(ages.idleCloseDays, 'day')} after that. A maintainer can waive the issue requirement with the \`no-issue-needed\` label.`;
  }
  return undefined;
}

function closingNoticeLines(pr: PullRequest, verdict: Verdict, ages: PolicyAges): string[] {
  const notice = closingNotice(pr, verdict, ages);
  return notice === undefined ? [] : ['', notice];
}

// A comment that closes the pull request says so first and warns of
// nothing, because the notice period that it would warn of has passed.
function commentBody(
  pr: PullRequest,
  verdict: Verdict,
  ages: PolicyAges,
  namesAnnouncedOnlyByComment: readonly string[],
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
        '',
        APPEAL_PARAGRAPH,
      ]
    : [
        `${mention} pull request needs attention.`,
        '',
        ...reasons,
        ...closingNoticeLines(pr, verdict, ages),
        '',
        APPEAL_PARAGRAPH,
      ];
  return [
    [LIFECYCLE_COMMENT_MARKER, ...lines].join('\n'),
    ...namesAnnouncedOnlyByComment.map(announcementMarker),
  ].join('\n');
}

export type CommentFacts = Pick<
  Plan,
  | 'isResolvedCommentWithheld'
  | 'isCommentEditWithheld'
  | 'isNewCommentWithheld'
  | 'namesAnnouncedOnlyByComment'
>;

// `ruleSet` is the rule set that decided `verdict`.
export function commentFactsOf(verdict: Verdict, ruleSet: RuleSet): CommentFacts {
  const { labels, hasComment } = plannedOutputsOf(verdict);
  const labelsWithNoticePeriod = labelsWithNoticePeriodOf(ruleSet);
  return {
    isResolvedCommentWithheld: verdict.holds(resolvedCommentWithheld),
    isCommentEditWithheld: verdict.holds(commentEditWithheld),
    isNewCommentWithheld: verdict.holds(newCommentWithheld),
    namesAnnouncedOnlyByComment: hasComment
      ? [
          ...factsLeadingTo(verdict, OutputName.Comment).filter((name) =>
            ruleSet.namesOfFactsAnnouncedOnlyByComment.includes(name),
          ),
          ...labels.filter((label) => labelsWithNoticePeriod.has(label)).map(labelOutputName),
        ]
      : [],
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
  const commentFacts = commentFactsOf(verdict, policyRuleSet);
  return {
    labels,
    comment: hasComment
      ? commentBody(pr, verdict, ages, commentFacts.namesAnnouncedOnlyByComment)
      : null,
    shouldClose,
    ...commentFacts,
    reasons,
  };
}
