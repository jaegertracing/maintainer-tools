# Facts and rules of the policy

Generated from [`packages/checks/src/policy.ts`](../../packages/checks/src/policy.ts) by `pnpm run decision-tables`. This file lists every base fact of the policy in the order in which the policy declares the facts. It lists every rule once, with the rules of one derived fact or output together.

## Base facts

A predicate reads the pull request and decides whether a base fact holds. The last column says who can change the value of the fact: the author, a maintainer, or time.

| Base fact | Holds when | Changed by |
| --- | --- | --- |
| `dco_missing` | A commit of the pull request that is not a merge commit has no `Signed-off-by` line. | author |
| `ci_failing` | A required check of the latest commit fails. Where its checks do not say which of them are required, or no pull request of the repository in the run has a required check, any check of that commit fails, or its status rollup fails where the list of its checks is not complete. | author |
| `rollup_failing` | A check of the latest commit, other than one that only verifies the labels of the pull request, fails in the latest run that counts, or the status rollup of that commit fails where the list of its checks is not complete. | author |
| `has_changelog_label` | The pull request carries a label whose name starts with `changelog:`. | maintainer |
| `label_only_failure` | A required check of the latest commit fails, and every required check that fails only verifies the labels of the pull request. Where no check is known to be required, the list of the checks of the commit is complete, a check of the list fails, and every check that fails only verifies the labels of the pull request. | maintainer |
| `merge_conflict` | The branch of the pull request has a conflict with its base branch. | author |
| `over_quota` | The author has more open pull requests in the repository than the quota for new contributors allows, and this one is not among the oldest that the quota admits. | author |
| `is_duplicate` | An older open pull request of the same repository closes an issue of that repository that this one closes, and the issue does not carry the `allow-multiple-prs` label. | author |
| `maintainer_spoke_last` | A maintainer commented or reviewed, other than with an approval, after the last comment, review or commit of the author, and has not approved since. | author |
| `maintainer_took_part` | A maintainer has commented on the pull request or reviewed it. | maintainer |
| `description_empty` | The description of the pull request holds fewer than 20 characters besides its headings, empty list items, HTML comments and whitespace. | author |
| `no_linked_issue` | The pull request carries the `missing-issue` label, or it does not carry `no-issue-needed` and its description names no issue with a closing keyword such as `Fixes #123` or a part-of reference such as `Part of #123`. | author |
| `no_approved_issue` | The linked issues of the pull request were gathered, and none of them is an open issue of its organization that carries the `help wanted` label. | author |
| `no_issue_needed` | The pull request carries the `no-issue-needed` label. | maintainer |
| `author_can_write` | The author is a collaborator of the repository with the write, maintain or admin permission. | maintainer |
| `author_is_dependency_bot` | The author is a dependency bot, which is Dependabot or Renovate. | maintainer |
| `collaborators_not_gathered` | The permissions of the accounts on the repository were not gathered, so a maintainer cannot be told from an outside contributor. | maintainer |
| `links_open_issue` | The pull request links an open issue of its organization. | author |
| `quiet` | For the days of the `idleNoticeDays` age, no person has commented on the pull request, reviewed it or pushed to it, and no review thread that waits for the author has a new comment. | author |
| `do_not_expire` | The pull request carries the `do-not-expire` label. | maintainer |
| `mergeable_unknown` | GitHub has not yet computed whether the branch of the pull request has a conflict with its base branch. | time |
| `rollup_pending` | Checks of the latest commit are running, and no finished check fails other than one that only verifies the labels of the pull request. | time |
| `missing_issue_label` | The pull request carries the `missing-issue` label. | author |
| `no_tests_for_code_change` | The pull request changes source files and no test file, and it carries none of the labels `docs`, `documentation`, `ci`, `trivial` and `chore`. | author |
| `unresolved_from_reviewer` | A review thread is unresolved and its last comment is not of the author, whoever the reviewer is, GitHub Copilot included. | author |
| `resolved_without_reply` | The author resolved a review thread without a reply to the last comment of the reviewer in it. | author |
| `closes_issue_allowing_multiple_prs` | The pull request closes an open issue that carries `allow-multiple-prs`, by a closing keyword or a link in the sidebar. | author |
| `waiting_for_author_label` | The pull request carries the `waiting-for-author` label. | maintainer |
| `waiting_for_author_label_old` | The pull request has carried `waiting-for-author` without a break for at least the days of the `idleNoticeDays` age. | time |
| `stale_label` | The pull request carries the `stale` label. | maintainer |
| `stale_label_old` | The pull request has carried `stale` without a break for at least the days of the `idleCloseDays` age. | time |

## Rules of the derived facts

A derived fact holds when one of its reasons, written `… ⇒ fact`, holds and none of its vetoes, written `… ⇒ not fact`, does. A rule written `a ∧ b ⇒ fact` holds when both `a` and `b` hold.

- `ci_failing ⇒ ci_failing_without_label_only_failure`
- `label_only_failure ⇒ not ci_failing_without_label_only_failure`
- `no_approved_issue ⇒ needs_issue`
- `no_issue_needed ⇒ not needs_issue`
- `author_can_write ⇒ not needs_issue`
- `author_is_dependency_bot ⇒ not needs_issue`
- `collaborators_not_gathered ⇒ not needs_issue`
- `no_linked_issue ⇒ no_linked_issue_without_missing_issue_label`
- `missing_issue_label ⇒ not no_linked_issue_without_missing_issue_label`
- `maintainer_spoke_last ⇒ author_owes_reply`
- `unresolved_from_reviewer ⇒ author_owes_reply`
- `author_is_dependency_bot ⇒ not author_owes_reply`
- `merge_conflict ⇒ author_owes_push_that_passes_turn`
- `dco_missing ⇒ author_owes_push_that_passes_turn`
- `author_is_dependency_bot ⇒ not author_owes_push_that_passes_turn`
- `rollup_failing ∧ has_changelog_label ⇒ author_owes_push`
- `author_owes_push_that_passes_turn ⇒ author_owes_push`
- `author_is_dependency_bot ⇒ not author_owes_push`
- `needs_issue ⇒ author_owes_issue`
- `maintainer_took_part ⇒ not author_owes_issue`
- `has_changelog_label ⇒ not author_owes_issue`
- `author_owes_reply ⇒ authors_turn`
- `author_owes_issue ⇒ authors_turn`
- `closes_issue_allowing_multiple_prs ⇒ authors_turn`
- `is_duplicate ⇒ authors_turn`
- `over_quota ⇒ authors_turn`
- `author_owes_push_that_passes_turn ⇒ authors_turn`
- `author_is_dependency_bot ⇒ not authors_turn`
- `waiting_for_author_label ∧ mergeable_unknown ⇒ waiting_for_author_kept_while_unsettled`
- `quiet ∧ author_owes_reply ∧ waiting_for_author_label_old ⇒ idle`
- `quiet ∧ author_owes_issue ∧ waiting_for_author_label_old ⇒ idle`
- `quiet ∧ author_owes_push_that_passes_turn ∧ waiting_for_author_label_old ⇒ idle`
- `quiet ∧ rollup_failing ∧ has_changelog_label ⇒ idle`
- `do_not_expire ⇒ not idle`
- `author_is_dependency_bot ⇒ not idle`
- `quiet ∧ stale_label ∧ mergeable_unknown ⇒ stale_kept_while_unsettled`
- `quiet ∧ stale_label ∧ rollup_pending ⇒ stale_kept_while_unsettled`
- `do_not_expire ⇒ not stale_kept_while_unsettled`
- `idle ∧ stale_label_old ⇒ idle_expired`
- `needs_issue ⇒ blocked`
- `is_duplicate ⇒ blocked`
- `over_quota ⇒ blocked`
- `stale_kept_while_unsettled ⇒ resolved_comment_withheld`
- `waiting_for_author_kept_while_unsettled ⇒ resolved_comment_withheld`
- `rollup_pending ⇒ resolved_comment_withheld`
- `author_is_dependency_bot ⇒ resolved_comment_withheld`
- `mergeable_unknown ⇒ comment_edit_withheld`
- `rollup_pending ⇒ comment_edit_withheld`
- `mergeable_unknown ⇒ new_comment_withheld`

GitHub does not notify the author when one of the following facts starts to hold while the head commit of the pull request stays. Only the comment of the reconciler announces such a fact, so a run posts a new comment for one that its newest comment does not name: `merge_conflict`, `author_owes_issue`.

## Rules of the outputs

An output is a decision that one tool acts on, and its rules decide it as the rules of a derived fact do. The [decision table](README.md) of an output shows the result of its rules for each combination of base facts.

- `needs_issue ⇒ label:missing-issue`
- `links_open_issue ⇒ not label:missing-issue`
- `needs_issue ∧ links_open_issue ⇒ label:unapproved-issue`
- `over_quota ⇒ label:pr-quota-reached`
- `is_duplicate ⇒ label:duplicate`
- `authors_turn ⇒ label:waiting-for-author`
- `waiting_for_author_kept_while_unsettled ⇒ label:waiting-for-author`
- `idle ⇒ label:stale`
- `stale_kept_while_unsettled ⇒ label:stale`
- `blocked ⇒ comment`
- `idle ⇒ comment`
- `authors_turn ⇒ comment`
- `author_owes_push ⇒ comment`
- `author_is_dependency_bot ⇒ not comment`
- `idle_expired ⇒ close`
- `do_not_expire ⇒ not close`
- `dco_missing ⇒ triage_hidden`
- `ci_failing_without_label_only_failure ⇒ triage_hidden`
- `merge_conflict ⇒ triage_hidden`
- `over_quota ⇒ triage_hidden`
- `description_empty ⇒ triage_hidden`
- `author_owes_issue ⇒ triage_hidden`
- `is_duplicate ⇒ triage_hidden`
- `authors_turn ⇒ triage_hidden`
- `unresolved_from_reviewer ⇒ triage_hidden`
- `dco_missing ⇒ weekly_digest`
- `ci_failing_without_label_only_failure ⇒ weekly_digest`
- `merge_conflict ⇒ weekly_digest`
- `description_empty ⇒ weekly_digest`
- `no_linked_issue_without_missing_issue_label ⇒ weekly_digest`
- `no_tests_for_code_change ⇒ weekly_digest`
- `unresolved_from_reviewer ⇒ weekly_digest`
