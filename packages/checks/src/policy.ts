// The order of the rules of an output is visible in the reports. The triage
// report gives the reasons for hiding, the weekly digest prints its lines,
// and a decision table lists its base facts, in the order of those rules.

import { loadRuleSet } from './rules/evaluate.js';
import { Policy } from './rules/model.js';
import type { BaseFact } from './rules/model.js';
import { CHECK_IDS } from './types.js';
import type { CheckId } from './types.js';
import {
  maintainerSpokeLastPredicate,
  maintainerTookPartPredicate,
} from './predicates/authors_turn.js';
import {
  ciFailingPredicate,
  hasChangelogLabelPredicate,
  labelOnlyFailurePredicate,
  rollupFailingPredicate,
  rollupPendingPredicate,
} from './predicates/ci_failing.js';
import { dcoMissingPredicate } from './predicates/dco_missing.js';
import { descriptionEmptyPredicate, MIN_BODY_LENGTH } from './predicates/description_empty.js';
import { doNotExpirePredicate, quietPredicate } from './predicates/idle.js';
import { mergeableUnknownPredicate, mergeConflictPredicate } from './predicates/merge_conflict.js';
import {
  authorCanWritePredicate,
  authorIsDependencyBotPredicate,
  collaboratorsNotGatheredPredicate,
  linksOpenIssuePredicate,
  noApprovedIssuePredicate,
  noIssueNeededPredicate,
} from './predicates/needs_issue.js';
import {
  missingIssueLabelPredicate,
  noLinkedIssuePredicate,
} from './predicates/no_linked_issue.js';
import { noTestsForCodeChangePredicate } from './predicates/no_tests_for_code_change.js';
import { isDuplicatePredicate } from './predicates/is_duplicate.js';
import { closesIssueAllowingMultiplePrsPredicate } from './predicates/closes_issue_allowing_multiple_prs.js';
import { overQuotaPredicate } from './predicates/over_quota.js';
import { resolvedWithoutReplyPredicate } from './predicates/resolved_without_reply.js';
import { unresolvedFromReviewerPredicate } from './predicates/unresolved_from_reviewer.js';

const policy = new Policy();

// Base facts.

export const dcoMissing = policy.baseFact('dco_missing', dcoMissingPredicate, {
  changedBy: 'author',
  description:
    'A commit of the pull request that is not a merge commit has no `Signed-off-by` line.',
});
const ciFailing = policy.baseFact('ci_failing', ciFailingPredicate, {
  changedBy: 'author',
  description:
    'A required check of the latest commit fails. Where its checks do not say which of them are required, or no pull request of the repository in the run has a required check, any check of that commit fails, or its status rollup fails where the list of its checks is not complete.',
});
const rollupFailing = policy.baseFact('rollup_failing', rollupFailingPredicate, {
  changedBy: 'author',
  description:
    'A check of the latest commit, other than one that only verifies the labels of the pull request, fails in the latest run that counts, or the status rollup of that commit fails where the list of its checks is not complete.',
});
const hasChangelogLabel = policy.baseFact('has_changelog_label', hasChangelogLabelPredicate, {
  changedBy: 'maintainer',
  description: 'The pull request carries a label whose name starts with `changelog:`.',
});
export const labelOnlyFailure = policy.baseFact('label_only_failure', labelOnlyFailurePredicate, {
  changedBy: 'maintainer',
  description:
    'A required check of the latest commit fails, and every required check that fails only verifies the labels of the pull request. Where no check is known to be required, the list of the checks of the commit is complete, a check of the list fails, and every check that fails only verifies the labels of the pull request.',
});
export const mergeConflict = policy.baseFact('merge_conflict', mergeConflictPredicate, {
  changedBy: 'author',
  // A merge into the base branch starts a conflict, and GitHub notifies the
  // author of neither.
  isAnnouncedOnlyByComment: true,
  description: 'The branch of the pull request has a conflict with its base branch.',
});
const overQuota = policy.baseFact('over_quota', overQuotaPredicate, {
  changedBy: 'author',
  description:
    'The author has more open pull requests in the repository than the quota for new contributors allows, and this one is not among the oldest that the quota admits.',
});
const isDuplicate = policy.baseFact('is_duplicate', isDuplicatePredicate, {
  changedBy: 'author',
  description:
    'An older open pull request of the same repository closes an issue of that repository that this one closes, and the issue does not carry the `allow-multiple-prs` label.',
});
const maintainerSpokeLast = policy.baseFact('maintainer_spoke_last', maintainerSpokeLastPredicate, {
  changedBy: 'author',
  description:
    'A maintainer commented or reviewed, other than with an approval, after the last comment, review or commit of the author, and has not approved since.',
});
const maintainerTookPart = policy.baseFact('maintainer_took_part', maintainerTookPartPredicate, {
  changedBy: 'maintainer',
  description: 'A maintainer has commented on the pull request or reviewed it.',
});
const descriptionEmpty = policy.baseFact('description_empty', descriptionEmptyPredicate, {
  changedBy: 'author',
  description: `The description of the pull request holds fewer than ${MIN_BODY_LENGTH} characters besides its headings, empty list items, HTML comments and whitespace.`,
});
const noLinkedIssue = policy.baseFact('no_linked_issue', noLinkedIssuePredicate, {
  changedBy: 'author',
  description:
    'The pull request carries the `missing-issue` label, or it does not carry `no-issue-needed` and its description names no issue with a closing keyword such as `Fixes #123` or a part-of reference such as `Part of #123`.',
});
const noApprovedIssue = policy.baseFact('no_approved_issue', noApprovedIssuePredicate, {
  changedBy: 'author',
  description:
    'The linked issues of the pull request were gathered, and none of them is an open issue of its organization that carries the `help wanted` label.',
});
const noIssueNeeded = policy.baseFact('no_issue_needed', noIssueNeededPredicate, {
  changedBy: 'maintainer',
  description: 'The pull request carries the `no-issue-needed` label.',
});
const authorCanWrite = policy.baseFact('author_can_write', authorCanWritePredicate, {
  changedBy: 'maintainer',
  description:
    'The author is a collaborator of the repository with the write, maintain or admin permission.',
});
const authorIsDependencyBot = policy.baseFact(
  'author_is_dependency_bot',
  authorIsDependencyBotPredicate,
  {
    changedBy: 'maintainer',
    description: 'The author is a dependency bot, which is Dependabot or Renovate.',
  },
);
const collaboratorsNotGathered = policy.baseFact(
  'collaborators_not_gathered',
  collaboratorsNotGatheredPredicate,
  {
    changedBy: 'maintainer',
    description:
      'The permissions of the accounts on the repository were not gathered, so a maintainer cannot be told from an outside contributor.',
  },
);
const linksOpenIssue = policy.baseFact('links_open_issue', linksOpenIssuePredicate, {
  changedBy: 'author',
  description: 'The pull request links an open issue of its organization.',
});
const quiet = policy.baseFact('quiet', quietPredicate, {
  changedBy: 'author',
  description:
    'For the days of the `idleNoticeDays` age, no person has commented on the pull request, reviewed it or pushed to it, and no review thread that waits for the author has a new comment.',
});
const doNotExpire = policy.baseFact('do_not_expire', doNotExpirePredicate, {
  changedBy: 'maintainer',
  description: 'The pull request carries the `do-not-expire` label.',
});
// GitHub has not settled an input of a run while one of these two facts
// holds. Each stops holding without an act of a person, when GitHub has
// computed the mergeable state or the running checks have finished.
const mergeableUnknown = policy.baseFact('mergeable_unknown', mergeableUnknownPredicate, {
  changedBy: 'time',
  description:
    'GitHub has not yet computed whether the branch of the pull request has a conflict with its base branch.',
});
const rollupPending = policy.baseFact('rollup_pending', rollupPendingPredicate, {
  changedBy: 'time',
  description:
    'Checks of the latest commit are running, and no finished check fails other than one that only verifies the labels of the pull request.',
});
const missingIssueLabel = policy.baseFact('missing_issue_label', missingIssueLabelPredicate, {
  changedBy: 'author',
  description: 'The pull request carries the `missing-issue` label.',
});
export const noTestsForCodeChange = policy.baseFact(
  'no_tests_for_code_change',
  noTestsForCodeChangePredicate,
  {
    changedBy: 'author',
    description:
      'The pull request changes source files and no test file, and it carries none of the labels `docs`, `documentation`, `ci`, `trivial` and `chore`.',
  },
);
export const unresolvedFromReviewer = policy.baseFact(
  'unresolved_from_reviewer',
  unresolvedFromReviewerPredicate,
  {
    changedBy: 'author',
    description:
      'A review thread is unresolved and its last comment is not of the author, whoever the reviewer is, GitHub Copilot included.',
  },
);
// No rule reads this fact. The triage report shows it as a row flag, so that
// a maintainer can decide whether to reopen the thread.
export const resolvedWithoutReply = policy.baseFact(
  'resolved_without_reply',
  resolvedWithoutReplyPredicate,
  {
    changedBy: 'author',
    description:
      'The author resolved a review thread without a reply to the last comment of the reviewer in it.',
  },
);
const closesIssueAllowingMultiplePrs = policy.baseFact(
  'closes_issue_allowing_multiple_prs',
  closesIssueAllowingMultiplePrsPredicate,
  {
    changedBy: 'author',
    description:
      'The pull request closes an open issue that carries `allow-multiple-prs`, by a closing keyword or a link in the sidebar.',
  },
);

// Derived facts.

const ciFailingWithoutLabelOnlyFailure = policy
  .derivedFact('ci_failing_without_label_only_failure')
  .when(ciFailing)
  .unless(labelOnlyFailure);

export const needsIssue = policy
  .derivedFact('needs_issue')
  .when(noApprovedIssue)
  .unless(noIssueNeeded)
  .unless(authorCanWrite)
  .unless(authorIsDependencyBot)
  .unless(collaboratorsNotGathered);

const noLinkedIssueWithoutMissingIssueLabel = policy
  .derivedFact('no_linked_issue_without_missing_issue_label')
  .when(noLinkedIssue)
  .unless(missingIssueLabel);

// The outputs of the reconciler of RFC 0003.

const missingIssueLabelOutput = policy
  .label('missing-issue')
  .when(needsIssue)
  .unless(linksOpenIssue);
const unapprovedIssueLabelOutput = policy
  .label('unapproved-issue')
  .when(needsIssue, linksOpenIssue);
policy.exclusive(missingIssueLabelOutput, unapprovedIssueLabelOutput);
policy.label('pr-quota-reached').when(overQuota);
policy.label('duplicate').when(isDuplicate);

const authorOwesReply = policy
  .derivedFact('author_owes_reply')
  .when(maintainerSpokeLast)
  .when(unresolvedFromReviewer)
  .unless(authorIsDependencyBot);

const authorOwesPushThatPassesTurn = policy
  .derivedFact('author_owes_push_that_passes_turn')
  .when(mergeConflict)
  .when(dcoMissing)
  .unless(authorIsDependencyBot);

const authorOwesPush = policy
  .derivedFact('author_owes_push')
  .when(rollupFailing, hasChangelogLabel)
  .when(authorOwesPushThatPassesTurn)
  .unless(authorIsDependencyBot);

// GitHub notifies the author of none of the changes that make the author
// owe an issue on an unchanged head commit.
export const authorOwesIssue = policy
  .derivedFact('author_owes_issue', { isAnnouncedOnlyByComment: true })
  .when(needsIssue)
  .unless(maintainerTookPart)
  .unless(hasChangelogLabel);

export const authorsTurn = policy
  .derivedFact('authors_turn')
  .when(authorOwesReply)
  .when(authorOwesIssue)
  .when(closesIssueAllowingMultiplePrs)
  .when(isDuplicate)
  .when(overQuota)
  .when(authorOwesPushThatPassesTurn)
  .unless(authorIsDependencyBot);
const waitingForAuthorLabelOutput = policy.label('waiting-for-author').when(authorsTurn);
const waitingForAuthorLabel = policy.labelCarried('waiting_for_author_label', {
  of: waitingForAuthorLabelOutput,
});
// A conflict is the one reason of the label that GitHub can leave unsettled.
const waitingForAuthorKeptWhileUnsettled = policy
  .derivedFact('waiting_for_author_kept_while_unsettled')
  .when(waitingForAuthorLabel, mergeableUnknown);
waitingForAuthorLabelOutput.when(waitingForAuthorKeptWhileUnsettled);

// GitHub dates neither a conflict nor the start of the turn of the author,
// so the label dates the day from which the author has owed something.
const waitingForAuthorLabelOld = policy.labelAge('waiting_for_author_label_old', {
  of: [waitingForAuthorLabelOutput],
  age: 'idleNoticeDays',
});

export const idle = policy
  .derivedFact('idle')
  .when(quiet, authorOwesReply, waitingForAuthorLabelOld)
  .when(quiet, authorOwesIssue, waitingForAuthorLabelOld)
  .when(quiet, authorOwesPushThatPassesTurn, waitingForAuthorLabelOld)
  .when(quiet, rollupFailing, hasChangelogLabel)
  .unless(doNotExpire)
  .unless(authorIsDependencyBot);

const staleLabelOutput = policy.label('stale').when(idle);
const staleLabel = policy.labelCarried('stale_label', { of: staleLabelOutput });
const staleKeptWhileUnsettled = policy
  .derivedFact('stale_kept_while_unsettled')
  .when(quiet, staleLabel, mergeableUnknown)
  .when(quiet, staleLabel, rollupPending)
  .unless(doNotExpire);
staleLabelOutput.when(staleKeptWhileUnsettled);

const staleLabelOld = policy.labelAge('stale_label_old', {
  of: [staleLabelOutput],
  age: 'idleCloseDays',
});
const idleExpired = policy.derivedFact('idle_expired').when(idle, staleLabelOld);

export const blocked = policy
  .derivedFact('blocked')
  .when(needsIssue)
  .when(isDuplicate)
  .when(overQuota);

// A run edits its comment to say that everything is resolved when the plan
// has no comment. The plan for the pull request of a dependency bot never
// has a policy comment, whatever blocks the pull request, so its missing
// comment does not show that the problems of an earlier comment are gone.
export const resolvedCommentWithheld = policy
  .derivedFact('resolved_comment_withheld')
  .when(staleKeptWhileUnsettled)
  .when(waitingForAuthorKeptWhileUnsettled)
  .when(rollupPending)
  .when(authorIsDependencyBot);

export const commentEditWithheld = policy
  .derivedFact('comment_edit_withheld')
  .when(mergeableUnknown)
  .when(rollupPending);

// GitHub computes the mergeable state shortly after a run asks for it, and
// it bounds no time for a pending rollup, so only the first withholds a new
// comment.
export const newCommentWithheld = policy.derivedFact('new_comment_withheld').when(mergeableUnknown);

policy.comment
  .when(blocked)
  .when(idle)
  .when(authorsTurn)
  .when(authorOwesPush)
  .unless(authorIsDependencyBot);

policy.close.when(idleExpired).unless(doNotExpire);

policy.triageHidden
  .when(dcoMissing)
  .when(ciFailingWithoutLabelOnlyFailure)
  .when(mergeConflict)
  .when(overQuota)
  .when(descriptionEmpty)
  .when(authorOwesIssue)
  .when(isDuplicate)
  .when(authorsTurn)
  .when(unresolvedFromReviewer);

// `actions/stale` owns the reminder for a stale PR, and the quota workflow
// posts its own comment, so the digest has no line for either.
policy.weeklyDigest
  .when(dcoMissing)
  .when(ciFailingWithoutLabelOnlyFailure)
  .when(mergeConflict)
  .when(descriptionEmpty)
  .when(noLinkedIssueWithoutMissingIssueLabel)
  .when(noTestsForCodeChange)
  .when(unresolvedFromReviewer);

// The policy is not exported, so no other module can declare a fact or a
// rule that this rule set does not contain.
export const ruleSet = loadRuleSet(policy);

export function baseFactsByCheckId(baseFacts: readonly BaseFact[]): Record<CheckId, BaseFact> {
  const baseFactOfCheck = (id: CheckId): BaseFact => {
    const baseFact = baseFacts.find(({ name }) => name === id);
    if (!baseFact) throw new Error(`the check ${id} has no base fact`);
    return baseFact;
  };
  return Object.fromEntries(CHECK_IDS.map((id) => [id, baseFactOfCheck(id)])) as Record<
    CheckId,
    BaseFact
  >;
}

// The base fact of each check, for code that handles every check in a loop.
// A check ID without a base fact throws here when the package loads, which
// stops every consumer.
export const CHECK_FACTS = baseFactsByCheckId(ruleSet.baseFacts);
