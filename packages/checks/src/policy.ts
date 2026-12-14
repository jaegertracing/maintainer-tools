// The policy of the checks: every base fact, every derived fact and every
// rule. The module of a check exports only its predicate, so this file is
// the one place that says which facts of the checks hide a PR from the
// triage report and which the weekly digest lists.
//
// The order of the rules of an output is visible in the reports. The triage
// report gives the reasons for hiding, the weekly digest prints its lines,
// and a decision table lists its base facts, in the order of those rules.

import { loadRuleSet } from './rules/evaluate.js';
import { Policy } from './rules/model.js';
import type { BaseFact } from './rules/model.js';
import { assertRuleSetIsValid } from './rules/startup-check.js';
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
    'A required check of the latest commit fails. Where its checks do not say which of them are required, or no pull request of the repository in the run has a required check, the status rollup of that commit fails.',
});
// Only the reconciler reads `rollup_failing`. The triage report and the
// weekly digest read `ci_failing`, which needs the single checks.
const rollupFailing = policy.baseFact('rollup_failing', rollupFailingPredicate, {
  changedBy: 'author',
  description:
    'A check of the latest commit fails in its newest run, or the status rollup of that commit fails where the list of its checks is not complete.',
});
const hasChangelogLabel = policy.baseFact('has_changelog_label', hasChangelogLabelPredicate, {
  changedBy: 'maintainer',
  description: 'The pull request carries a label whose name starts with `changelog:`.',
});
// The triage report flags a PR for which `label_only_failure` holds as
// NEEDS-LABEL.
export const labelOnlyFailure = policy.baseFact('label_only_failure', labelOnlyFailurePredicate, {
  changedBy: 'maintainer',
  description:
    'A required check of the latest commit fails, and every required check that fails only verifies the labels of the pull request. Where the status rollup decides `ci_failing`, that rollup fails, the list of the checks of the commit is complete, a check of the list fails, and every check that fails only verifies the labels of the pull request.',
});
export const mergeConflict = policy.baseFact('merge_conflict', mergeConflictPredicate, {
  changedBy: 'author',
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
// The digest reads `no_linked_issue`, which
// looks for a closing keyword or a part-of reference in the PR description.
// The triage report reads `needs_issue`, which looks at the linked issues.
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
// A dependency bot does not react to a label, a comment or a closing, and
// when its upgrade fails, a maintainer has to step in. Every rule that passes
// the next step to the author, and the comment, therefore has this fact as a
// veto.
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
  description: 'Checks of the latest commit are running, and no finished check fails.',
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

// Derived facts.

// A maintainer can apply the missing label, so a failure of the label gates
// alone leaves the PR reviewable. Any other CI failure waits for the author.
const ciFailingWithoutLabelOnlyFailure = policy
  .derivedFact('ci_failing_without_label_only_failure')
  .when(ciFailing)
  .unless(labelOnlyFailure);

// A pull request from an outside contributor is not reviewed until it links
// an open `help wanted` issue of the organization. A maintainer exempts one
// pull request with the `no-issue-needed` label.
export const needsIssue = policy
  .derivedFact('needs_issue')
  .when(noApprovedIssue)
  .unless(noIssueNeeded)
  .unless(authorCanWrite)
  .unless(authorIsDependencyBot)
  .unless(collaboratorsNotGathered);

// The `missing-issue` label already tells the author what to fix, so a
// digest line would repeat it.
const noLinkedIssueWithoutMissingIssueLabel = policy
  .derivedFact('no_linked_issue_without_missing_issue_label')
  .when(noLinkedIssue)
  .unless(missingIssueLabel);

// The outputs of the reconciler of RFC 0003. Each policy keeps one label on
// the pull requests that it holds for.

// `needs_issue` has two labels: `unapproved-issue` when the pull request
// links an open issue that no maintainer has approved, and `missing-issue`
// when it links none.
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

// The author owes a reply when a maintainer spoke last, and also when a
// review thread of any reviewer, Copilot included, has no answer of the
// author.
const authorOwesReply = policy
  .derivedFact('author_owes_reply')
  .when(maintainerSpokeLast)
  .when(unresolvedFromReviewer)
  .unless(authorIsDependencyBot);

// A failing rollup does not count on a pull request without a `changelog:`
// label, because the label gate fails without the label and only a
// maintainer can add it.
export const authorOwesPush = policy
  .derivedFact('author_owes_push')
  .when(rollupFailing, hasChangelogLabel)
  .when(mergeConflict)
  .unless(authorIsDependencyBot);

export const authorOwesIssue = policy
  .derivedFact('author_owes_issue')
  .when(needsIssue)
  .unless(maintainerTookPart)
  .unless(hasChangelogLabel);

// Silence makes a pull request idle only while the next step is one that
// its author can take: to answer, to link an approved issue, or to push. A
// pull request that waits for a maintainer is therefore never closed for
// the silence of the maintainers. Being a duplicate or over the quota does
// not make a pull request idle, because such a pull request waits for
// another.
export const idle = policy
  .derivedFact('idle')
  .when(quiet, authorOwesReply)
  .when(quiet, authorOwesIssue)
  .when(quiet, authorOwesPush)
  .unless(doNotExpire);

// While GitHub computes the mergeable state or the checks run, a run cannot
// tell whether the author still owes a push. Without these rules such a run
// would take `stale` away, and the days before the closing would start
// again with the next run. The rules only keep a label that the pull
// request carries, and an act of a person or `do-not-expire` still takes
// `stale` away.
const staleLabelOutput = policy.label('stale').when(idle);
const staleLabel = policy.labelCarried('stale_label', { of: staleLabelOutput });
const staleKeptWhileUnsettled = policy
  .derivedFact('stale_kept_while_unsettled')
  .when(quiet, staleLabel, mergeableUnknown)
  .when(quiet, staleLabel, rollupPending)
  .unless(doNotExpire);
staleLabelOutput.when(staleKeptWhileUnsettled);

// The deadline is a notice form: the fact that put the label on the pull
// request still holds, and the label is old enough.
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

// The triage report flags a pull request on which it is the author's turn
// as AUTHORS-TURN. A failing rollup does not make it the author's turn,
// because a new run of the CI can change it without the author, and the
// label would come and go.
export const authorsTurn = policy
  .derivedFact('authors_turn')
  .when(authorOwesReply)
  .when(authorOwesIssue)
  .when(isDuplicate)
  .when(overQuota)
  .when(mergeConflict)
  .unless(authorIsDependencyBot);
const waitingForAuthorLabelOutput = policy.label('waiting-for-author').when(authorsTurn);
const waitingForAuthorLabel = policy.labelCarried('waiting_for_author_label', {
  of: waitingForAuthorLabelOutput,
});
// A conflict is the one reason of the label that GitHub can leave unsettled.
// The rule has no veto, so the label also stays when its author has replied
// in the meantime, until GitHub reports the mergeable state.
const waitingForAuthorKeptWhileUnsettled = policy
  .derivedFact('waiting_for_author_kept_while_unsettled')
  .when(waitingForAuthorLabel, mergeableUnknown);
waitingForAuthorLabelOutput.when(waitingForAuthorKeptWhileUnsettled);

// The "resolved comment" tells the author that nothing blocks the pull
// request. A run that keeps a label or sees a pending rollup cannot tell
// whether the author still owes a push, and a rollup that settles as red
// would bring `stale` back after the author was told so. The plan for the
// pull request of a dependency bot never has a policy comment, whatever
// blocks the pull request, so its missing comment does not show that
// nothing blocks it.
export const resolvedCommentWithheld = policy
  .derivedFact('resolved_comment_withheld')
  .when(staleKeptWhileUnsettled)
  .when(waitingForAuthorKeptWhileUnsettled)
  .when(rollupPending)
  .when(authorIsDependencyBot);

// The notice has a line for the conflict and a line for the failed checks.
// Each line leaves the planned text while GitHub has not settled its input
// and can be back in the next run, so an edit would make the notice alternate.
export const commentEditWithheld = policy
  .derivedFact('comment_edit_withheld')
  .when(mergeableUnknown)
  .when(rollupPending);

// The comment tells the author why the pull request is blocked. An idle
// pull request is closed after a notice, so the notice has to exist.
policy.comment.when(blocked).when(idle).unless(authorIsDependencyBot);

policy.close.when(idleExpired).unless(doNotExpire);

// The triage report hides a PR that a maintainer cannot act on until the
// author does something.
policy.triageHidden
  .when(dcoMissing)
  .when(ciFailingWithoutLabelOnlyFailure)
  // RFC 0001 lists `merge_conflict` as not hidden. It is hidden because a
  // maintainer can do nothing until the author rebases.
  .when(mergeConflict)
  .when(overQuota)
  .when(descriptionEmpty)
  .when(authorOwesIssue)
  // Only the primary pull request of an issue is reviewed.
  .when(isDuplicate)
  .when(authorsTurn)
  .when(unresolvedFromReviewer);

// The weekly digest lists what the author has to fix. `actions/stale` owns
// the reminder for a stale PR, and the quota workflow posts its own comment,
// so the digest has no line for either.
policy.weeklyDigest
  .when(dcoMissing)
  .when(ciFailingWithoutLabelOnlyFailure)
  .when(mergeConflict)
  .when(descriptionEmpty)
  .when(noLinkedIssueWithoutMissingIssueLabel)
  .when(noTestsForCodeChange)
  .when(unresolvedFromReviewer);

// The policy is not exported, so no other module can declare a fact or a
// rule that this rule set does not contain. A rule set with a violation
// stops every consumer when it loads, before the consumer queries GitHub.
export const ruleSet = loadRuleSet(policy);
assertRuleSetIsValid(ruleSet);

// The base fact of a check has the ID of the check as its name.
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
// Code that reads one check passes the constant of its fact to
// `verdict.holds()`. A check ID without a base fact throws here when the
// package loads, which stops every consumer.
export const CHECK_FACTS = baseFactsByCheckId(ruleSet.baseFacts);
