# RFC 0003: Automating the Lifecycle of Issues and Pull Requests in Jaeger

* **Status**: Draft
* **Created**: 2026-11-21
* **Last Updated**: 2026-12-23

---

## TL;DR

The Jaeger repositories enforce their contribution policies with independent GitHub Actions workflows that meet only through labels, bot comments and the update time of a pull request (PR). Most of the work on a new policy goes into repairing their interactions.

This RFC replaces them with one program, the "reconciler". On every run the reconciler must observe all open PRs, derive from declared rules the labels, the comment and the open state that each PR should have, and change only the difference. The reconciler must store no state: every fact must be a function of what GitHub holds and of the clock. A rule that decides a label, the presence of the comment or the closing must not read a label of the reconciler, except in the two forms that "Rules that read a label of the reconciler" defines, and a check of the rule set must enforce both forms. Two decisions about the comment also read such a label, outside those rules and outside the check, and "A fact outside the rules of the outputs" in "Rules that read a label of the reconciler" states both. A veto must always win over a reason, so two rules cannot contradict each other.

The cost is a shared failure scope: one wrong rule can mislabel or close PRs under every policy at once. The migration runs the reconciler beside the existing workflows without writing, and then switches each repository over in one PR.

---

## Problem

The Jaeger repositories enforce each contribution policy with its own automation: an action, a workflow with its own triggers and concurrency group, and a copy in jaeger-ui. Six such actors change the labels, the comments or the open state of a PR in `jaegertracing/jaeger`. An actor cannot ask another actor what it concluded. It can only read what the other left on the PR: a label, a bot comment, or the `updated_at` time of the PR, which every change by any actor moves.

The linked-issue policy shows the cost. The contributing guidelines [\[1\]](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md#link-each-pull-request-to-an-issue) require that a PR from an outside contributor links an open `help wanted` issue. Delivering that one policy took eleven PRs in three repositories, and most of them repaired an interaction with another workflow:

- The `pr-linked-issue` action added `stale` next to its own label, and a second `actions/stale` step closed the PR [\[2\]](https://github.com/jaegertracing/jaeger/blob/fdde0a9cdf9a4c07908974373063717d1d3204b4/.github/workflows/stale.yml). `stale` therefore meant both "idle for 60 days" and "violates the policy".
- The `pr-duplicates` action treats a PR with `stale` as inactive. The PR that stops the linked-issue action from adding `stale` ([#10257](https://github.com/jaegertracing/jaeger/pull/10257)) therefore changes which PRs get `duplicate`. No test covers this, because each action has tests only for itself.
- A label change on an issue in another repository fires no event in the repository of the PR [\[3\]](https://github.com/jaegertracing/jaeger/blob/fdde0a9cdf9a4c07908974373063717d1d3204b4/.github/actions/pr-linked-issue/README.md).

The actors also disagree on terms: their code holds three definitions of "linked issue" and four of "maintainer".

The copies add to the cost: jaeger-ui carries five workflow files for the same policies, pinned to three different commits of jaeger.

---

## Lifecycle and Policies

### Facets of a pull request

GitHub owns one state machine for a PR: draft, open, closed, merged. On top of it the project asks five questions, and each is a "facet" with mutually exclusive values:

- **Issue link**: exempt, approved, `unapproved-issue` or `missing-issue`.
- **Quota**: within quota or over quota.
- **Duplicate**: sole or primary, or duplicate.
- **Turn**: the maintainers' or the author's.
- **Idle**: active, stale or closed as idle.

The facets are largely independent: in jaeger-ui, 27 of 83 open PRs carry three or more of the policy labels. Every facet is a function of the current state of the PR, the clock and the timeline of the PR, so no facet needs history that GitHub does not hold.

### Definitions

- **Maintainer.** An account to which GitHub reports `admin`, `maintain` or `write` on the repository.
- **Activity.** A comment, a review or a push by a person who is not a bot. A label change is not activity, and neither is a policy comment, whoever posted it. A merge commit that a maintainer adds with "Update branch" is activity of that maintainer and not a push of the author.
- **The author owes a reply** in two cases, neither of which applies to a dependency bot. A maintainer spoke last: a conversation comment or a review that is not an approval, of a maintainer who has not approved since, is newer than the author's latest comment, review and push. Or a review thread of any reviewer, GitHub Copilot included, is unresolved and its last comment is not the author's.
- **An approval** leaves the turn with the maintainers, because the next step is the merge. It also withdraws what the same maintainer asked before it. The request of another maintainer still stands.
- **A maintainer takes part** in the PR of another account with a conversation comment that is not a policy comment, or with a review of any state, an approval included. The account is a maintainer by its permission at the time of the run.
- **The author owes an issue** when the PR needs an issue, no maintainer has taken part in it, and it carries no `changelog:` label. When a maintainer has taken part or the PR carries a `changelog:` label, which only a maintainer can add, a maintainer has seen the PR, and the next step on the issue is a maintainer's.
- **Blocked.** A policy holds for the PR: it needs an issue, is over the quota, is a duplicate, or closes an open issue that carries `allow-multiple-prs`.
- **The author owes a push** in three cases, none of which applies to a dependency bot. The PR has a merge conflict. Or a check of its head commit fails and the PR carries a `changelog:` label; without the label the label check fails, and only a maintainer can add it. Or a commit of the PR that is not a merge commit has no `Signed-off-by` line. This case needs no `changelog:` label, because the sign-off is the author's to add, by a push of amended commits. Every check counts by its latest check run, required or not, except the label check. A check run that was cancelled or skipped, that GitHub marked stale, or whose conclusion is `action_required` does not count, so the check run before it decides. The "rollup" is the one combined status that GitHub reports for all checks of a commit, and GitHub keeps it failing after a failed check passed in a later check run. The rollup therefore decides only for a PR whose list of checks is absent or cut short.
- **The author's turn.** The author owes a reply or an issue, or the PR is a duplicate, is over the quota, has a merge conflict or has a non-merge commit without a sign-off, because no review helps until the author has dealt with it. A PR that closes an open issue carrying `allow-multiple-prs` passes the turn because its merge would close that issue while other pull requests still work on it, and the author can fix it with a part-of reference. A failing rollup does not pass the turn, because it changes with every run of the CI. The turn is never the author's on a PR of a dependency bot, even when the PR is blocked.
- **Quiet.** No person has acted on the PR for `idleNoticeDays`. The newest comment of a review thread that waits for the author counts as activity here, of a bot too.
- **Idle.** The PR is quiet, its author is no dependency bot, it does not carry `do-not-expire`, and one of two conditions holds. The first is that the author owes a reply or an issue, or the PR has a merge conflict or a non-merge commit without a sign-off, and the PR has carried `waiting-for-author` for `idleNoticeDays`. The second is that a check of the head commit fails and the PR carries a `changelog:` label. A draft, an approved PR and a maintainer's own PR are not exempt.
- **Dependency bot.** Renovate or Dependabot. A dependency bot does not react to a label, a comment or a closing, and when its upgrade fails, a maintainer has to step in. This is the reason for each exemption of a dependency bot in the definitions above, in the policies below and in "The comment".
- **Ages.** `idleNoticeDays` is the silence after which a PR can be idle, and it defaults to 14 days. It is both the time for which no person has acted on the PR and the time for which the PR has carried `waiting-for-author`. `idleCloseDays` is the time between the `stale` label and the closing, and it defaults to 7 days. Both are settings.
- **Thresholds.** An age is a whole number of days and at least 1, and the thresholds are inclusive.

### The policies

| Policy | Holds when | Effect |
|---|---|---|
| Linked issue | The PR "needs an issue": none of the issues that it links is open and carries `help wanted`. A PR with `no-issue-needed`, of a maintainer or of a dependency bot needs none | `unapproved-issue` when the PR links an open issue in a `jaegertracing` repository, `missing-issue` when it does not. These are the two "flag labels" |
| Stale | The PR is idle | `stale`. When the PR is still idle and has carried `stale` for `idleCloseDays`, a run must close it |
| Duplicates | An older open PR of the same repository closes an issue that the PR closes, and that issue does not carry `allow-multiple-prs` | `duplicate` |
| Issue allowing several PRs | The PR closes an open issue that carries `allow-multiple-prs`, by a closing keyword or a link in the sidebar | No label of its own. It is a reason of `waiting-for-author` |
| Author quota | The position of the PR among the author's open PRs of the repository, in creation order, exceeds the quota for the author's merged PR count. `ysh-bot` is exempt, as in the upstream quota workflow. | `pr-quota-reached` |
| Waiting for author | It is the author's turn | `waiting-for-author` |
| The comment | The PR is blocked or idle, it is the author's turn, or the author owes a push, and the author is not a dependency bot | One policy comment |
| Changelog label | The PR has no `changelog:` label | None. Only a person can choose the label, so it remains a failing required check |

- **Who writes which label.** The reconciler owns the six labels of the table, `stale` and `duplicate` on a PR only. A run in write mode, which is a run that applies its changes to GitHub ("Plan and apply"), must add and remove these labels so that the PR carries the labels that the rules derive, within the bounds that "Plan and apply" states. As a result, the next such run reverses a hand edit of one of these labels only when the labels of the PR then differ from the labels that the rules derive: it removes a label that a person added and that the rules do not derive, and it adds again a label that a person removed and that the rules derive. Every other hand edit stays, such as a `waiting-for-author` label that a maintainer adds to a PR whose author owes a reply. An input is "unsettled" while GitHub is still computing it: the mergeable state that GitHub reports as unknown, or the status of checks that are still running. While an input of a label is unsettled, "Labels with an unsettled input" in "The smaller decisions" states what a run must do with the label. Only `waiting-for-author` and `stale` have such an input, so an unsettled input makes a hand edit stay only for these two labels, and in two ways. First, a label that a person added stays while a rule of the carried-label form keeps it ("Rules that read a label of the reconciler"). Second, a label that a person removed stays removed. While the mergeable state is unknown, a run reads no conflict, so a conflict is no reason of `waiting-for-author` or of `stale` in that run. While the rollup is pending, a run reads no failed check, so failed checks are no reason of `stale` in that run. The label stays removed unless another reason of it holds. People own `help wanted`, `no-issue-needed`, `do-not-expire` and `allow-multiple-prs`. A person who wants a different outcome therefore uses an input: a comment, a review, or one of those labels.
- **Closing.** The reconciler must never reopen a PR. A run in write mode must close a PR for which the rules derive the closing, within the bounds that "Plan and apply" states. As a result, the next such run closes again a PR that a person reopened, when the rules still derive its closing.
- **`do-not-expire`** has three effects. A PR that carries it is not idle. When a PR carries `do-not-expire` and `stale`, a run must remove `stale`, also while an input is unsettled and the label would otherwise stay ("Labels with an unsettled input" in "The smaller decisions"). And a run must not close a PR that carries `do-not-expire`, whatever reason holds. An idle PR does not carry `do-not-expire`, so no veto stops its closing. As a result, a `stale` label on a PR that is idle means that a run closes the PR when the label is `idleCloseDays` old and the PR is still idle. A `stale` label that a run only keeps for an unsettled input closes no PR ("The carried label" in "Rules that read a label of the reconciler").
- **A PR links an issue in two ways.** It closes the issue, through a closing keyword in the description or through the sidebar, or its description names the issue with `Part of #N`, `Towards #N` or `Updates #N`. The second form is for a PR that delivers one part of an issue: GitHub closes an issue that is linked in either of the first two ways when the PR merges, so such a PR has no other correct link. Both forms satisfy the linked-issue policy, because the policy checks that a maintainer approved the work, not that the issue closes.
- **Duplicates.** Every open PR counts, a flagged or stale one too. Only an issue that a PR closes counts, because several PRs for parts of one issue are legitimate.
- **Without the permissions** of the accounts of a repository, a run cannot tell a maintainer from an outside contributor. A run lacks them when a permission lookup fails for that repository. When a lookup fails, the triage CLI of `maintainer-tools`, which reports the open PRs to the maintainers, must require no issue for any PR of that repository, and the reconciler must end the run.
- **No fact of the policy blocks a merge.** A maintainer can review and merge a PR that carries any of these labels. The reconciler must therefore publish no check run.

**A clock runs only while the project waits for the contributor.** `actions/stale` cannot tell whose turn it is, so it waits 60 days. The reconciler derives whose turn it is and what the author owes. A run must therefore add `stale` only to a PR whose author owes something, and never to a PR that waits only for a maintainer. The silence of an author counts after 14 days, because an author who returns does so within days of the request. This is a judgment and was not measured.

**The silence of the author counts from the day on which the author's turn began.** A PR that waits for a maintainer can be quiet for longer than `idleNoticeDays`, for example a PR that is approved and not merged. When a merge into the base branch gives such a PR a conflict, the turn passes to the author on that day, although nobody has acted on the PR for longer than `idleNoticeDays`. GitHub reports no time at which a conflict began, and the reconciler stores no state. A rule therefore reads the day from the age of the `waiting-for-author` label, which a run adds when the turn passes to the author. Such a rule has the form of the notice ("Rules that read a label of the reconciler"). A PR is idle for a reply, an issue, a conflict or a missing sign-off only when it has carried the label for `idleNoticeDays` and has also been quiet for that long. Three consequences follow:

- A run does not derive `stale` for one of these four reasons before the PR has carried `waiting-for-author` for `idleNoticeDays`. The run that adds the label also lists the problem in the comment, and it posts a new comment for that when the problem is a conflict or an owed issue ("The comment"). When the problem is what first brings `waiting-for-author`, the shortest time from the first notice of the problem to the closing is therefore `idleNoticeDays` + `idleCloseDays`. Three cases are exceptions. A label that the PR carried before the cutover keeps its age ("What the cutover adopts from the old state"). A run can withhold the new comment or the edit of the comment (cases 3 and 5 of "The comment"), so the comment can list the problem later than the label. And a duplicate, a PR over the quota or a PR that closes an issue allowing several PRs carries `waiting-for-author` without being idle for it, so a problem that such a PR gets later finds a label that is already old, and the run that first lists the problem can also derive `stale` ("Limitations").
- For a PR whose `waiting-for-author` was removed and added again, the silence counts from the newest addition, because the turn of the author began again on that day.
- Failed checks under a `changelog:` label do not pass the turn, so they bring no `waiting-for-author`, and no label dates them. For them the silence counts from the last activity of a person ("Limitations").

**One clock closes a PR.** The reconciler must run no separate deadline from a flag label. As a result, a PR without an approved issue follows the same clock as any other PR. The first run after such a PR is opened adds its flag label and `waiting-for-author`. While its author owes the issue, a run adds `stale` after `idleNoticeDays` without activity, and a run closes the PR `idleCloseDays` later. Activity of a person restarts the clock for such a PR as for any other. A duplicate or a PR over the quota waits for another PR, so neither is idle for that reason alone. A PR that closes an issue allowing several PRs is not idle for that reason either, because its author can fix it by changing the reference.

### The comment

GitHub notifies the author of a PR of a new comment, by email and in the notification inbox, and it sends no notification for an edit of a comment. A run cannot read which notifications GitHub sent, so the rule below names the situations in which GitHub sends none. A run must therefore not post a new comment unless one of three conditions holds. The first is that the author has something to act on of a kind for which GitHub sends the author no notification. The second is that the PR has a problem and the reconciler has no comment for the head commit that the run can edit. The third is that the run closes the PR, so that the reason stands next to the closing at the end of the thread. The five cases below decide when a run for which one of the three conditions holds must post the comment. A run must make every other change of the comment by an edit. GitHub sends the author no notification in two situations:

- **A problem that the PR has after a push.** The newest policy comment of `github-actions[bot]` was posted for a commit other than the head commit of the PR, and the PR has a problem. The new comment for such a problem stands below the push in the thread, and the run that posts it must minimize the comment that was posted for the earlier commit.
- **Without a push, the PR gets a conflict or its author comes to owe an issue, or the PR gets `stale`.** GitHub notifies the author of none of the three. A merge into the base branch gives the PR a conflict. The author comes to owe an issue when the linked issue is closed or loses `help wanted`, when a maintainer removes `no-issue-needed` or the `changelog:` label, or when the only maintainer who took part loses write access. A run must not withhold the new comment for a conflict or for an owed issue because the PR is not quiet. Each of the two passes the turn to the author, which can start the `idleNoticeDays`. The label `stale` starts the `idleCloseDays`, and the closing ends them. A PR gets `stale` in the sense of this situation when the plan of a run ("Plan and apply") has both the label and the comment, whether the run adds the label or the PR already carries it.

A reviewer who requests changes and a maintainer who comments also pass the turn to the author. GitHub notifies the author of the review or of the comment. As a result, an owed reply does not meet the first condition, and while none of the three conditions holds, its line reaches the comment only by an edit. A problem that goes away leaves the author nothing new to act on. As a result, it does not meet the first condition either, and while none of the three conditions holds, the comment changes only by an edit. The cases below state when a run must withhold an edit.

The reconciler must keep one visible comment on a PR for which the policy "The comment" of the table above holds, except while a person has minimized that comment (case 4 below) or a run withholds the new comment (case 3 below). Each reason of that policy is something that the author or a maintainer has to act on. As a result, unless a run withholds the new comment (case 3 below), a PR has the comment whenever a run finds such a problem, and the comment explains `waiting-for-author` from the run that adds the label, unless that run withholds the edit of the comment (case 5 below) or a person minimized the comment (case 4 below). The comment must have one line for each fact that leads to it: the issue that the PR needs, the older PR of a duplicate, the closing of an issue that allows several PRs, the quota, the reply that the author owes, the merge conflict, the commit without a sign-off, the failed checks of a PR with a `changelog:` label, and the silence of an idle PR. The visible text of a comment that does not close the PR must end with a sentence about the closing in two cases, and the sentence must give each period as a number of days and not as a date. For an idle PR, the sentence must say that the PR is closed `idleCloseDays` days after it was labelled `stale`, unless someone comments or pushes before that. For a PR that is not idle, whose author owes an issue and that does not carry `do-not-expire`, the sentence must say that the PR is labelled `stale` when nobody has commented or pushed for `idleNoticeDays` days after it got `waiting-for-author`, and that it is closed `idleCloseDays` days after that.

The reconciler stores no state, so the comment itself must record what the author was told. A comment of the reconciler therefore carries hidden markers, which are HTML comments in the text of the comment that GitHub does not display. The "commit marker" records the commit that was the head commit of the PR when a run posted the comment, and it is the way in which a later run knows for which commit a comment was posted. When a run edits a comment that has no commit marker, it must add one that records the head commit of the PR in that run. A later run compares the commit of the marker with the head commit of the PR. When the two differ, the comment was posted for a commit other than the head commit, and this is how a run detects a push that came after the comment. A comment also carries one "announcement marker" for each thing that it announces and that the author learns of only from a new comment. There are two kinds of such things. The policy declares the facts that only the comment announces, which are the merge conflict and the issue that the author owes. The rules give the labels with a notice period, of which `stale` is the only one ("Rules that read a label of the reconciler"). The "plan" of a run is the labels, the comment and the closing that the run derives for the PR ("Plan and apply"). A run must write the announcement marker of such a fact into a comment when the fact leads to the comment, and the announcement marker of `stale` when the plan of the run has the label. A later run reads from the announcement markers of the newest comment whether that comment announced the conflict, the owed issue and `stale`, and it must not compare the time of a comment with the time of a label. The one exception is a comment without the commit marker, which "The announcement of `stale`" in case 3 describes.

The rule above gives five cases. A run must test the cases in the order in which `commentDecision()` in [`reconciler/difference.ts`](../../packages/checks/src/reconciler/difference.ts) tests them, and it must decide by the first that applies. A run must post no new comment outside cases 2 and 3. In these cases, the "newest comment" is the newest policy comment that `github-actions[bot]` posted on the PR, whether it is minimized or not.

1. **No problem is left.** A run is in this case when its plan has no comment. The run must edit the newest comment to the "resolved text", which says that everything that the comment listed is resolved, and it must post nothing. The run must make this edit only to a comment of the reconciler, so the comment of a replaced action stays as it is. A run must not make this edit in three situations: on a PR of a dependency bot, whose plan never has a comment; while the run keeps a label for an unsettled input; and while the rollup is pending ("A fact outside the rules of the outputs" in "Rules that read a label of the reconciler").
2. **The run closes the PR.** The plan of the run has the closing, whose condition the policy "Stale" of "The policies" states. The run must post a new comment, so that the reason stands next to the closing at the end of the thread. The run must post none when the newest comment is a comment of the reconciler that already says that the PR is closed. A run that stopped between the comment and the closing leaves such a comment behind.
3. **The author has something to act on of a kind for which GitHub sends no notification, or the run has no comment for the head commit that it can edit.** The run must post a new comment when one of four conditions holds:
   - **No policy comment of `github-actions[bot]`.** The PR has no such comment, so the run has no comment to edit.
   - **A comment for another commit.** The newest comment was posted for a commit other than the head commit: the commit marker of that comment records another commit than the head commit of the PR. A push to the PR causes this difference. A run must count a comment without a commit marker, such as the comment of a replaced action, as posted for the head commit. The exception is such a comment that a person minimized: a run must count it as posted for another commit. The reason is that a run does not edit a minimized comment to a list of problems (case 4), so the comment would never get a commit marker, and no later run would detect a push.
   - **The announcement of `stale`.** The plan has `stale`, which is the one label with a notice period, and the newest comment does not yet announce `stale`: it carries no announcement marker for the label. `stale` announces the closing, and GitHub sends the author no notification of a label. The new comment carries the announcement marker of `stale`, so the next run is not in this case. When `stale` leaves the plan, the edit of case 1, of case 4 or of case 5 must take that marker out of the comment, so a `stale` label that returns gets a new comment. A comment without the commit marker is the notice of a replaced action, or of a reconciler that wrote no markers, and it carries no announcement marker either. A run must count such a comment as the announcement of `stale` when the PR carries the label and the comment was created after the label event, or at most one minute before it, because `actions/stale` posts its comment up to one second before it adds its label. This is the only comparison of the time of a comment with the time of a label.
   - **The announcement of a conflict or of an owed issue.** The PR has a merge conflict or its author owes an issue, and the newest comment does not yet announce that fact: it carries no announcement marker for the fact. GitHub notifies the author of none of the causes that the second situation above lists. The new comment carries the announcement marker of the fact, so the next run is not in this case. The policy declares for a fact that only the comment announces it, and it declares that for these two facts. The other facts differ: a missing sign-off appears with a push, and GitHub notifies the author of a request of a reviewer or a maintainer.

   GitHub reports the mergeable state of a PR as unknown while it computes that state, for example right after a push. A comment that a run posted in that time would announce no conflict, and the run that sees the conflict would post a second new comment for the same push. While GitHub reports the mergeable state of the PR as unknown, a run in this case must therefore post no comment, and it must change no other comment. The run must still apply the labels of its plan. The first run that reads a mergeable state other than unknown is in this case again, because no run has posted the comment since: the PR still has no comment of the bot, or the commit marker of the newest comment still records a commit other than the head commit, or the newest comment still lacks the announcement marker of the fact or of `stale`. That run must post the comment with every problem of the PR. A run in case 2 must not wait, because a run observes only open PRs, so no later run could post the comment of a closing. A run must not withhold a new comment for a pending rollup either, because GitHub does not bound the time for which checks run.
4. **A person minimized the newest comment.** The run must leave the visible text of the comment as it is, and it must minimize no other comment. It must edit only the announcement markers of the comment: it must remove the marker of each conflict, owed issue or `stale` that the plan no longer has. Without this edit the comment would count as the announcement of such a problem until the next push, and a run would post no new comment when the problem returns (case 3). While the mergeable state is unknown or the rollup is pending, a run must not make this edit. The reason is that the plan of the next run could have the problem again, and that run would then post a new comment for a problem that the comment had already announced.
5. **Every other PR with a problem.** The run must edit the newest comment to the problems of the plan. As a result, between two pushes a line appears in the comment when its problem appears, and it leaves the comment when the problem goes away. The line for a reply that the author owes appears in this way, because GitHub notifies the author of the review or of the comment that asks for the reply. The line for a conflict or for an owed issue appears with a new comment (case 3) and leaves with an edit, and so does the announcement of `stale`. While the mergeable state is unknown or the rollup is pending, a run must not make this edit, because the line for a conflict or for the failed checks would leave the comment in that run and could return in the next.

An edit must keep the commit marker of the comment as it is, and it must add a commit marker for the head commit to a comment that has none. An edit adds no announcement marker for a conflict, for an owed issue or for `stale` to a comment, because a run edits only a comment that already carries the marker of each of them that the plan has. The one exception is the first edit of a comment without the commit marker that counts as the announcement of `stale` by its creation time (case 3): that edit must write the announcement marker of `stale` beside the commit marker, so the next run reads both from the comment and changes nothing. As a result, a run lists a problem again by an edit when a problem other than a conflict or an owed issue returns on the same head commit, and it posts a new comment for a problem that appears after a push that left the PR without a problem. Outside three situations, a run must minimize every visible policy comment of `github-actions[bot]` other than the newest, which is the new comment when the run posts one. The cases above state the three situations: case 1 when the run must not make the edit to the resolved text, which includes a newest comment that is not a comment of the reconciler, case 3 while the run withholds the new comment, and case 4. Outside them, the run must minimize the older comments also when it neither posts nor edits a comment, such as a run that finds the problems of the plan in the newest comment, or a run in case 5 that withholds the edit. As a result, at most one policy comment of `github-actions[bot]` is visible after a run outside the three situations. In the three situations a run must minimize no comment, so it leaves each policy comment of `github-actions[bot]` visible or minimized as it found it.

The design has two costs. A new comment that waits for the mergeable state reaches the author later than the labels of the same plan, usually by one run ("Limitations"). And some problems that appear without a push from the author get their line by an edit, which notifies nobody ("Limitations"). A duplicate, the quota and an issue allowing several PRs are of this kind, and they start no deadline. Two others can start one. Checks that fail under a `changelog:` label can make a quiet PR idle, and an owed reply starts the `idleNoticeDays` in the two cases in which GitHub sends no notification of it.

---

## The Design

The merged code carries the mechanism of this design: "Vocabulary of the rule form" in [`ARCHITECTURE.md`](../../ARCHITECTURE.md) defines each term, and [`packages/checks/src/policy.ts`](../../packages/checks/src/policy.ts) holds every rule.

### Inputs, facts and outputs

- **Inputs** are what the reconciler observes and must never change: the labels that people own, the author's permission, the linked issues, the other open PRs, the timeline, and the current time.
- **Facts** are named booleans, such as `needs_issue` and `idle`. A "base fact" takes its value from a "predicate", a function of the inputs. A "derived fact" is decided by rules from other facts.
- **Outputs** are what the reconciler owns and changes: each of its labels, its comment, and `close`.

A "rule of an output" is a rule that decides the output or a derived fact that the output depends on. "Rules that read a label of the reconciler" states what such a rule reads of the outputs. The quota and the duplicates depend on other PRs, and the set of open PRs is an input.

### Rules: reasons and vetoes

A rule decides one derived fact or one output, its "conclusion", from a short list of facts. A **reason** says that its conclusion holds: `idle_expired ⇒ close`. A **veto** says that it does not: `do_not_expire ⇒ not close`. The evaluator must decide that a conclusion holds when at least one of its reasons holds and none of its vetoes does. A rule must have no priority. As a result of these two requirements, a new policy adds statements and changes none.

In TypeScript, `.when(...)` adds a reason and `.unless(...)` adds a veto. The facts of this example are invented:

```ts
const hidden = policy.derivedFact('hidden').when(draft).when(old, unreviewed).unless(pinned);
```

The evaluator in [`rules/evaluate.ts`](../../packages/checks/src/rules/evaluate.ts) must compute the facts in one forward pass. The types of the builder must refuse an output as a premise, so a rule that reads an output does not compile. The age of a label, which a notice reads, and a carried label are base facts that the builder creates for a label, so a rule that has one of them as a premise compiles.

**Two rules cannot contradict each other.** Outside the notice and the carried label, no rule of an output reads an output, so the plan is a function of the inputs and of the labels that those two forms read. A reason and a veto that both hold are not a conflict, because the veto wins. A run that applies a plan changes no input, as "Inputs, facts and outputs" requires. For this reason a predicate must count activity by its actor, and it must not read `updated_at`. A run that applies a plan does change the labels that the two forms read, and the rule-set check verifies that the next run derives the same labels, comment and closing ("Checks of the rule set").

A veto on a derived fact removes everything that follows from the fact, and a veto on an output only stops the action. `do-not-expire` is both. It is a veto on two derived facts: on `idle`, and on `stale_kept_while_unsettled`, the fact that keeps `stale` through an unsettled input. It is also a veto on the output `close`.

### Rules that read a label of the reconciler

Three decisions need to know what the reconciler did in an earlier run: the silence of the author, which counts from the day on which the turn passed to the author, the closing, whose deadline runs from a warning, and a label that has to stay while GitHub computes an input of it. A rule must read each of the three from a label of the reconciler on the PR, which GitHub holds, so the reconciler still stores no state. A rule of an output of the reconciler must not read an output, with one exception: it reads such a label in one of two forms, the notice and the carried label, and in no other way. Two decisions of the reconciler about the comment read such a label outside those rules, and "A fact outside the rules of the outputs" at the end of this section states both. The reconciler must read a label of the reconciler in four places only: the rules of its outputs, these two decisions, the comparison of the plan with the PR ("Plan and apply"), and the one rule of the weekly digest that reads such a label.

One rule that is not a rule of an output of the reconciler also reads such a label: the rule of the weekly digest leaves out its line about the linked issue on a PR that carries `missing-issue`. It reads the label until step 8 of the migration replaces the digest.

**The notice.** A deadline that runs from a warning depends on when the reconciler applied its own label, so it is no function of the inputs. The "notice" is the form of rule that reads such a time: a reason whose premises are a fact and the age of the label that the fact brings, such as "the PR is idle, and its `stale` label is `idleCloseDays` old". A rule must count the age from the label event in the timeline of the PR, and for a label that was removed and added again it must count from the newest addition.

Two decisions have this form:

- **The closing** reads the age of `stale`, in the reason quoted above.
- **`idle`** reads the age of `waiting-for-author`, in one reason for each thing that the author owes and that passes the turn: a reply, an issue, and a push that resolves a merge conflict or adds a missing sign-off. The reason for such a push is "the PR is quiet, it has a merge conflict or a commit without a sign-off, and its `waiting-for-author` label is `idleNoticeDays` old". The reason of `idle` for failed checks reads no label, because failed checks are no reason of `waiting-for-author`.

The form is safe for three reasons:

- The rule repeats the fact that gives the label its reason, so the deadline cannot expire while the label is unwanted. `idle` has the dependency bot as a veto for the same purpose: a conflict on a PR of a dependency bot is no reason of `waiting-for-author`, and without the veto the rule-set check finds a plan that has `stale` in one run and not in the next.
- The label's own rules read nothing of the deadline.
- The age of a label only grows while the label stays.

The cost is that each of the two labels has two roles. A maintainer who removes `stale` by hand restarts the notice period when the reconciler puts it back, and a maintainer who removes `waiting-for-author` restarts the `idleNoticeDays` of the author.

Only `stale` starts a "notice period", which is the time between a label and the closing that the label announces: the closing depends on the age of `stale`, and no rule of a label reads that age. A rule of `stale` reads the age of `waiting-for-author`, so that age only brings `stale`, and it starts no notice period. A run must not post a new comment for a label unless the label starts a notice period, the plan of the run has the label, and the newest comment does not yet announce it. As a result, `stale` is the only label for which a run posts a new comment, and "The announcement of `stale`" in case 3 of "The comment" states when the run must post it. A run that adds `waiting-for-author` therefore posts a new comment only in the cases in which it would post one without the label. A conflict or an owed issue that the newest comment does not yet announce is one of these cases, and the run reads it from the announcement markers of the comment and from no label ("The comment").

**The carried label.** A run cannot tell whether a label is still wanted while GitHub has not settled an input of that label ("Labels with an unsettled input" in "The smaller decisions"). A run that removed `stale` would restart its notice period. A run that removed `waiting-for-author` would restart the `idleNoticeDays` of the author, and it would let the author see the label leave and return. The "carried label" is a base fact that holds when the PR carries one given label of the reconciler at the time of the run. A reason for that same label has the carried label and the unsettled input as premises, such as "the PR is quiet, it carries `stale`, and its mergeable state is unknown".

The form is safe for three reasons:

- The carried label is a premise of the reason, so the reason keeps a label that the PR has and never adds one.
- The unsettled input is a premise of the reason, so the reason stops holding when GitHub settles that input, and the other reasons of the label then decide alone. Both reasons of `stale_kept_while_unsettled` also have `quiet` as a premise, and the fact has `do-not-expire` as a veto, so a PR that is no longer quiet or that carries that label loses a kept `stale`. A kept label closes no PR. The notice of `stale` holds only while the PR is idle, and no rule of `idle` reads the carried label. The rule-set check does not verify that the fact beside the carried label is an unsettled input. It requires only that the reason has a premise that reads no label, and a reviewer of the rule verifies the rest.
- After a run applies its plan, the PR carries the label exactly when the plan had it. The rule-set check verifies for every carried label that the next run derives the same labels, comment and closing from that state ("Checks of the rule set"). The rule-set check must reject a veto whose premise is a carried label, because such a veto would add the label in one run and remove it in the next.

**A fact outside the rules of the outputs.** One derived fact that no output depends on also depends on a carried label: `resolved_comment_withheld`, which holds in the three situations in which case 1 of "The comment" forbids the edit to the resolved text. Of the three, only the kept label depends on a label of the reconciler, through a rule of the carried-label form. No rule reads this fact. `changesOf()` in [`reconciler/difference.ts`](../../packages/checks/src/reconciler/difference.ts) reads it for a PR whose plan has no comment. The rule-set check does not cover this decision, because the check compares outputs and the fact is not an output. The fact can only withhold: a run must not post a comment, change a label or close a PR because the fact holds. To decide about the comment, `changesOf()` reads a label of the reconciler in one more place, directly on the PR and through no rule. There, `changesOf()` compares the creation time of a comment that has no commit marker with the time at which the PR got a label with a notice period. "The announcement of `stale`" in case 3 of "The comment" states that comparison. The rule-set check does not cover that comparison either.

A second derived fact that no output depends on, `comment_edit_withheld`, reads no label. It holds under the condition under which cases 4 and 5 of "The comment" forbid their edits. The fact must withhold neither a new comment nor the edit to the resolved text. The cost is that an edit for a reason that GitHub has settled also waits for the first run in which GitHub has settled the mergeable state and the rollup ("Limitations").

A third derived fact that no output depends on, `new_comment_withheld`, reads no label. It holds under the condition under which case 3 of "The comment" forbids the new comment. Like the other two facts it can only withhold, and the rule-set check does not cover it. The fact changes no plan, so a plan that is derived again after it was applied is still the same, as the rule-set check requires: the plan of a run that withholds the comment still has the comment, and so has the plan of the next run, which posts it when GitHub has settled the mergeable state.

The cost is that a label can stay through a run in which its reason has gone. A PR that carries `waiting-for-author` keeps it while the mergeable state is unknown, also when the author has replied in the meantime. A `waiting-for-author` or `stale` label that a person added by hand also stays for the runs in which a rule of the carried-label form keeps it. A kept `stale` label also keeps its age, so a PR that is idle again before a run has removed the label is closed by the age of the old label, without a new notice period ("Limitations"). A kept `waiting-for-author` label keeps its age in the same way: when the turn returns to the author before a run has removed the label, the `idleNoticeDays` of the author count from the old label.

### Plan and apply

A run must do four things in this order, and only the last one changes GitHub.

1. **Observe.** The run must query the open PRs with their inputs. When a query fails or the list of open PRs is not complete, the run must end, because a rule must never take a missing answer for a fact that is false. A list inside one PR is the exception: the run reads it up to a bound and does not end when GitHub holds more ("Limitations").
2. **Derive.** The run must evaluate the rules. The result is the plan of the run: the labels that each PR should carry, the text of its comment, and whether it should be closed.
3. **Compare.** The run must subtract what each PR has from the plan.
4. **Apply.** The run must make the changes of that difference. It must send no change to a PR whose plan matches its state, so the `updated_at` of that PR does not move.

Without `--write`, `maintainer-tools reconcile` must stop after step 3 and report the difference: a run in "shadow mode". With `--write` it is a run in write mode, which "Reconciler: plan and difference" in `ARCHITECTURE.md` describes. Three rules bound a run in write mode:

- When GitHub refuses a change, the run must end, and the next run makes the rest.
- A run must send a change once and must never retry it, because a second comment would notify the author again.
- A run must make at most 400 changes. It must not split the changes of one PR at that limit: when the changes of a PR would take the run over the limit, the run must make none of them.

### What is not declarative

- **Creating a comment cannot be repeated safely.** Two runs at the same time would both find the comment missing, and each would notify the author. "The run model" therefore requires one concurrency group per repository.
- **The order of changes within one run is fixed**, so that the next run can finish a run that failed halfway. A run must make the changes of one PR in this order: add labels, remove labels, create or edit the comment, minimize older comments where "The comment" requires it, close. Adding before removing keeps the flagged period unbroken across a swap of the two flag labels. The label precedes the comment that explains it.
- **Closing reaches a person and cannot be taken back.** The facts of a PR can come from the cache of an earlier run. A run in write mode must therefore fetch again every PR that the plans close, and it must derive the plans again. The run must also look up again the permissions of the accounts of that PR, and a changed permission can make the plans close another PR. The run must therefore repeat both steps until every PR that the plans close has been fetched again.

### Checks of the rule set

**Decision tables.** A fact for which no reason holds is false, so a missing rule is silent. A generator must therefore write a table for each output, and the rows of the table together must cover every combination of the base facts that the output depends on. The generator must derive the rows from the decision diagram of the output, which "The rule-set check" below defines, so it finds the rows without evaluating a combination. It must then evaluate one combination for each row, to name the reasons and the vetoes that hold in the row. A test must fail when the tables under [`docs/decision-tables/`](../decision-tables/README.md) differ from the generated ones. As a result, a PR that changes a rule also changes the committed tables, and the reviewer of the rule reads its consequences as a diff.

**The rule-set check.** The check must run as a test and as the first step of `make build`, which must build the bundle of the action only from a rule set that passes. CI must run the tests, build the bundle again and compare it with the committed one, so a PR with a rule set that fails the check does not merge. The rule set is a constant of the source, so the result of the check at build time holds for every run of the bundle. The check therefore does not run when the reconciler loads. The evaluator must still report a dependency cycle when the rule set loads, because it cannot order the derived facts of a rule set that has one. The check must report six kinds of defect:

- a dependency cycle;
- a rule that reads an output;
- two outputs that exclude each other and both hold;
- an output that no person can clear;
- a plan that differs when it is derived again after it was applied;
- a rule that never holds.

It finds the first two by a walk over what each rule reads. For the other four it builds a "reduced ordered binary decision diagram" [\[17\]](https://doi.org/10.1109/TC.1986.1676819) of each rule and of each conclusion. A conclusion holds exactly under the condition that "Rules: reasons and vetoes" states, so it is one Boolean formula of the base facts. The diagram is a canonical form of that formula: two formulas are equal exactly when they have the same diagram, and a formula that holds for no combination of base facts has the diagram of "false". The check therefore answers each question for every combination of base facts without evaluating one:

- Two outputs both hold for some combination when the diagram of "both hold" is not the diagram of "false".
- A rule never holds when the diagram of "all of its premises hold" is the diagram of "false", and a conclusion never holds when its own diagram is.
- No person can clear an output when the diagram of "the output holds for every value of the base facts that the author or a maintainer changes" is not the diagram of "false".
- A plan differs after it was applied when the diagram of an output of the reconciler changes once every carried label is replaced by the diagram of its label and every label age by the diagram of "the age holds and the plan has a label that it measures".

The time of the check follows the number of nodes in the diagrams and not the number of combinations. For some rule sets the number of nodes still doubles with each base fact. The diagrams of the rules and the conclusions of the policy had 249 nodes on 2026-12-17, when the policy had 30 base facts.

The evaluator and the check take the condition under which a conclusion holds from one function, which the evaluator applies to booleans and the check to diagrams. The cost is that the evaluator calls a function for each Boolean operation: 100000 combinations of the base facts of the policy took 812 ms with the condition written for booleans and take 857 ms with the shared function. The check prints each violation from the verdict of the evaluator for one combination that a diagram names.

The check compares the labels, the presence of the comment and the closing of the two plans. It does not cover the two decisions about the comment that read a label outside the rules of the outputs ("Rules that read a label of the reconciler").

### The run model

Each repository must have one workflow, a copy of [`pr-lifecycle.yml`](../../.github/workflows/pr-lifecycle.yml) of `maintainer-tools`. On a PR event, an issue event or a comment, the workflow must only dispatch itself on the default branch. The job that runs the reconciler must run on that dispatch and on a daily schedule, under one concurrency group for the whole repository. GitHub runs a review event of a PR from a fork with a read-only token [\[4\]](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), which cannot dispatch. The workflow must therefore have no trigger for a review, and the next run for any reason sees the review, because every run covers all open PRs.

**The lock loses nothing.** GitHub keeps one running and one pending run in a concurrency group, and a newer pending run replaces an older one. Every run must therefore cover all open PRs and must never read the payload of its event, so the pending run that survives covers every event before it. A replaced run is a dispatched run of the default branch, so it does not show as a cancelled check on a PR.

The daily run covers what no event reports:

- a deadline that expires;
- a label change on an issue in another repository;
- an issue linked through the sidebar.

### API budget and the cache of observed inputs

The workflow token has 1,000 GraphQL points per hour for the repository [\[5\]](https://docs.github.com/en/graphql/overview/rate-limits-and-node-limits-for-the-graphql-api). A run from an empty cache costs 49 points for the 180 open PRs of jaeger, and a run from a full cache costs 3 points. The lock lets one run follow another without pause, so a busy hour can exceed the budget without the cache.

A run must therefore first list the open PRs with one query, the "list query", which returns the update time, the head commit, the rollup, the linked issues and the mergeable state of each PR. It must then fetch the full inputs, with the "full query", only of a PR whose cached row is missing or not current, which `isFresh()` in [`cli/src/scan.ts`](../../cli/src/scan.ts) decides. GitHub does not change a failing rollup when an unfinished check run finishes. A run must therefore never treat as current a cached PR whose rollup is failing while a check run is unfinished, so such a PR costs one full query in every run until its check runs have finished. Each run must upload the cache as a workflow artifact, and the next run must download it ("The cache between runs" in the [README](../../README.md)). A run must start from an empty cache when more than one day has passed since a run last started from an empty one.

The permission of an account is not part of a PR, and the list of the collaborators of a repository does not give it for every account: to the token of a workflow, GitHub lists only the direct collaborators and the members of the organization whose membership is public. A run must therefore ask for the permission of each account with one REST request, which GitHub charges to a second budget of the token, of 1,000 requests per hour for the repository [\[16\]](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). The cache holds each permission that a run got, and a run must not use a cached permission that is more than 24 hours old. As a result, a run from an empty cache makes one such request for each account that the open PRs name, and a run from a cache that holds a fresh permission for every account makes none.

The cache must hold observed inputs only, and it must never be a source of truth:

- The cache must hold nothing that a run cannot get from GitHub again. An entry is an input as GitHub reported it, with the time of that report. As a result, a cache that is lost or empty costs only the requests again, and no decision needs an entry: a run without one asks GitHub.
- The rules must never get from the cache a mergeable state or a rollup that differs from the one that GitHub reports in this run. A run must take the mergeable state of a cached PR from its own list query, and it must serve a cached PR only while the rollup of that PR equals the rollup of the list query. As a result, an answer that GitHub has not settled reaches the rules as it is, with a cache and without one.
- In the fields that the list query returns, a scan over a cache must return the same PRs as a scan without one whenever the list query and the full query agree, and a test compares the two scans.
- A run must not use a cached merged count of an author that is more than 24 hours old. A run with a cache uses a count that is up to 24 hours old, so its quota can differ from the quota of a run without a cache.
- The cache must hold no plan, no output and no record of what the reconciler did.
- The file is untrusted input. The reconciler must take it only from a run of its own workflow that a fork cannot have started.

### Where it lives

The reconciler lives in `jaegertracing/maintainer-tools`, as the [`pr-lifecycle`](../../pr-lifecycle/action.yml) action that each repository must call at a pinned version. The rules live there too and must be the same for every repository. A value that has to differ between repositories must be a setting, as the ages are, and never a rule. The cost is that a policy change reaches a repository only through a release and a version bump.

The triage CLI must read the facts of the same evaluator, because separate definitions of one policy are the defect that this RFC removes.

### The reminder policy

`maintainer-tools` holds one more writer of PR comments, the `pr-weekly-digest` action, which lists what the author of a quiet `waiting-for-author` PR has to fix. No workflow calls it. Step 8 of the migration replaces it with a reminder policy, of which nothing is built.

A PR on which it is the author's turn has the comment that "The comment" requires. The reminder is a new comment in place of that one, which notifies the author again. When it is the author's turn and no person has acted on the PR for a week, which is one more setting, a run must post the reminder. The reminder must also list what the other predicates of `packages/checks` found, such as an empty description, and a second query must fetch what they need.

---

## Binding Decisions

The design rests on the choices below, and a later change must not reverse one of them without the approval of a maintainer.

1. One reconciler must be the only automation that writes the six policy labels on a PR, the policy comment, and the closing of a PR under a policy.
2. The reconciler must store no state: every fact must be a function of what GitHub holds and of the clock.
3. The evaluator must decide that a conclusion holds when at least one of its reasons holds and none of its vetoes does, and a rule must have no priority ("Rules: reasons and vetoes").
4. A rule of an output of the reconciler must read a label of the reconciler only in the two forms that "Rules that read a label of the reconciler" defines. Outside those rules, the reconciler must read such a label only in the places that the same section names. A run must not post a new comment outside the conditions that "The comment" states, and it must make every other change of the comment by an edit.
5. When a query fails or the list of open PRs is not complete, the run must end ("Plan and apply"). An unsettled input must be a fact of its own: a run must neither add nor remove a label because GitHub has not settled an input of that label ("Labels with an unsettled input" in "The smaller decisions").
6. The cache must hold observed inputs only, and the rules must never get from the cache a mergeable state or a rollup that differs from the one that GitHub reports in this run ("API budget and the cache of observed inputs").
7. Every run must cover all open PRs and must read no event payload ("The run model").
8. `make build` must not build a rule set that fails the rule-set check into the action, and CI must not let it merge ("The rule-set check" in "Checks of the rule set").
9. The rules must be the same for every repository, and a value that differs between repositories must be a setting ("Where it lives").
10. The triage CLI and the reconciler must read the facts of one evaluator ("Where it lives").
11. The migration must cut a repository over in one PR, after a period in shadow mode ("Migration Path").

---

## Decisions and Alternatives

### One reconciler over invariants

Six options were compared.

- **A. Status quo**: independent actions with conventions.
- **B. Invariants and one reconciler**, after the Kubernetes controller and Prow's Tide component [\[6\]](https://github.com/kubernetes-sigs/prow).
- **C. A state machine with stored state**, the design of the `rustybot` repository [\[7\]](https://github.com/yurishkuro/rustybot): one label per state, and an engine that fires transitions on events and timeouts.
- **D. A shared predicate library with separate actions**, the plan of record in `maintainer-tools` [\[8\]](https://github.com/jaegertracing/maintainer-tools/blob/main/docs/rfc/0001-maintainer-pr-triage-tooling.md).
- **E. A hosted bot**: Prow, RepoKitteh [\[9\]](https://github.com/envoyproxy/envoy/blob/main/repokitteh.star), `triagebot` [\[10\]](https://github.com/rust-lang/triagebot), or a Probot application.
- **F. A rules product**: Mergify rules [\[11\]](https://docs.mergify.com/), GitHub rulesets, and marketplace actions.

Legend: 🟢 good · 🟨 partial or caveated · ❌ poor.

| Criterion | A. Status quo | B. One reconciler | C. Stored state machine | D. Shared library | E. Hosted bot | F. Rules product |
|---|---|---|---|---|---|---|
| Mechanisms a maintainer must understand | ❌ ¹ | 🟢 | 🟨 | 🟨 | 🟨 | 🟢 |
| Reading, explaining and extending a rule | 🟨 | 🟢 | 🟨 | 🟨 | 🟨 | 🟢 |
| Interaction bugs between policies | ❌ | 🟢 ² | 🟨 ³ | 🟨 | 🟢 | 🟨 |
| Where state lives, and whether it can be rebuilt | 🟨 | 🟢 | ❌ ⁴ | 🟢 | 🟢 | 🟢 |
| Testing the interaction of policies | ❌ | 🟢 | 🟨 | 🟨 | ❌ ⁵ | ❌ ⁵ |
| Violations of the rule set reported before a run | ❌ | 🟢 | 🟨 | ❌ | ❌ | 🟨 |
| Cost of adding a rule | ❌ ¹ | 🟢 | 🟨 | 🟨 | ❌ ⁶ | ❌ ⁶ |
| Covers the policies Jaeger has | 🟢 | 🟢 | 🟨 ³ | 🟢 | ❌ ⁶ | ❌ ⁶ |
| Reuse across repositories | 🟨 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 |
| Operational cost for volunteers | 🟢 | 🟢 | 🟢 | 🟢 | ❌ ⁷ | 🟨 |
| Transparency to contributors | 🟨 | 🟢 | 🟢 | 🟨 | 🟢 | 🟨 |
| Migration cost from today | 🟢 | 🟨 ⁸ | ❌ ⁹ | 🟨 | ❌ | 🟨 |

- ¹ Six actors, each with its own triggers, concurrency rule, comment marker and local script: eleven PRs for one rule.
- ² One plan holds every conclusion before anything changes. People and other bots still edit the same PR.
- ³ Independent facets have to be forced into one label per state or multiplied into combined states.
- ⁴ The state label is authoritative, so a missed event or a hand edit needs a repair path.
- ⁵ The configuration runs only on the vendor's side or on a cluster.
- ⁶ No examined tool has a rule for "links an issue that carries a given label" or for a per-author limit on open PRs. The tools were assessed from their documentation, not by trial.
- ⁷ A cluster or a service that somebody has to keep running.
- ⁸ The policies of about 1,300 lines of JavaScript are written again as rules.
- ⁹ The engine does not exist.

This RFC recommends option B. Three rows decide it:

- *Interaction bugs* and *testing the interaction of policies* are the rows that the problem is about. B is the only option that runs on GitHub Actions and scores well on both, because a policy's conclusion reaches another policy as a value inside one program and not as a label on the PR.
- *Operational cost* removes option E: a volunteer project has nobody to keep a cluster running.

Option D is the closest alternative. It removes the duplicate definitions, and it keeps separate actors that change the same PR, which is the cause of the problem.

The row that B loses is migration cost: a rewrite of logic that already has tests, which runs in shadow mode before the cutover.

### Derived facts, not a stored state machine

The hypothesis behind option C is that the lifecycle is a state machine. Three tests decide it.

- **Is a PR in exactly one state?** No. A PR is in one value of each of five facets, and one flat machine would need a state for every combination.
- **Does the next value depend on history that GitHub does not hold?** No, as "Facets of a pull request" shows.
- **Do transitions carry actions that a comparison of "should be" with "is" cannot express?** The one candidate is the notification of the author, and "The comment" states it as two comparisons: whether the commit marker of the newest comment records the head commit, and whether the newest comment carries an announcement marker for the conflict, the owed issue and the `stale` label of the plan.

A stored state is also a second copy of the truth, and it goes wrong when an event is missed or a person edits a label. The hypothesis is therefore right that one program must own the whole lifecycle, and wrong about the mechanism. A sequence of human decisions does read better as transitions. That is the triage of an issue, which this RFC does not automate.

### A veto wins: prevention, not detection

The alternative to prevention by construction is detection: rules would assert arbitrary actions on an output, tests or an SMT solver would find the conflicts, and priorities between rules would resolve them. Detection would find a contradiction, or an oscillation between runs, only in the cases that it covers, and a priority would be the imperative form coming back.

This RFC recommends prevention, at the cost that the consequences of a rule are read from a generated table. The rule-set check answers its questions with decision diagrams and uses no solver. A solver would earn its place if the diagrams of a rule set grew too large to build. Authorization engines combine statements in the same way: in Cedar a `forbid` policy overrides every `permit` [\[12\]](https://docs.cedarpolicy.com/).

### TypeScript, not a rule language

Five candidates were assessed: rules as TypeScript statements, Rego, Cedar, a Datalog or Prolog library, and CEL. Cedar and CEL judge one item, so they cannot express a rule over a set of PRs. A Datalog or Prolog library costs the most to read.

Rego was tried on the same rules and is not used, for three reasons:

- Its check at load time reported the dependency cycle and none of the other kinds of defect.
- It rejected a combinator that is written once for all facts as recursion, so the reason-and-veto pattern had to be repeated on every fact.
- It evaluated every combination of the base facts of an output more slowly than the TypeScript evaluator.

This RFC recommends TypeScript. A maintainer reads one language, and the rules are not recursive and nothing is searched for, so the design needs no inference engine. The cost is that the project owns the evaluator and the rule-set check.

### The smaller decisions

- **A deadline starts at the label event.** The alternative would take it from the creation time of a bot comment, which the action would find through a hidden marker. The label event needs no marker, and a person can read it in the timeline of the PR.
- **Labels with an unsettled input.** A run must neither add nor remove a label because GitHub has not settled an input of that label. GitHub reports the mergeable state as unknown while it computes it, which after a push to the base branch is the state of many open PRs at once, and it reports the rollup as pending while checks of a commit are running, or as failing when a check run of that commit has failed. While a check run is unfinished and no check fails in its latest check run, the reconciler must read such a failing rollup as pending. GitHub computes the mergeable state shortly after it is asked. The rollup is pending for as long as the checks run, and GitHub does not bound that time. Reading either as "no conflict" or "not failing" would take `stale` and `waiting-for-author` away, and the next run would add them again, `stale` with a new notice period and `waiting-for-author` with a new age. The two unsettled answers must therefore be facts of their own. A rollup that waits for a required check that has not reported, which GitHub reports as expected, is not an unsettled answer. A pending rollup ends when the running checks finish. An expected rollup ends only when the missing check reports, and a required check that never reports leaves it for days. A run must read an expected rollup as not failing, and that has a cost. The run removes `stale` when the failing rollup was the only reason for the label, and it edits the comment to the resolved text. A check that fails afterwards brings `stale` back with a new notice period. While the mergeable state is unknown, a run must keep `waiting-for-author` on a PR that carries it. While the mergeable state is unknown or the rollup is pending, a run must keep `stale` on a quiet PR that carries `stale` and not `do-not-expire`. The rules that keep a label have the form of the carried label ("Rules that read a label of the reconciler"). A run must close no PR for a reason that GitHub has not settled. The labels that the PR carries come from GitHub with the PR, so the decision needs no earlier answer, and the cache stays free of state.
- **A comment records its head commit in a hidden marker.** The alternative would compare the time of the comment with the date of the head commit. The author sets the date of a commit, and a rebase can give a new head commit an old date, so the date would not show that a push came after the comment.
- **A comment records in a hidden marker each conflict or owed issue that leads to it.** The alternative would look for the line of the fact in the text of the comment. That line is the wording of a predicate, and a comment that was posted with an earlier wording would count as silent about the fact. The cost is one more marker in the comment for each such fact.
- **A comment records in a hidden marker that it announces `stale`.** The alternative would count a comment as the announcement of `stale` when it was created after the label event. The reconciler adopts the comment of a replaced action by an edit, which keeps the creation time, and such a comment is up to a second older than the label, so the comparison would need an allowance. With an allowance, a comment that a run posts shortly before the run that adds `stale` would count as the announcement, and when that second run withheld its new comment, the author would never be notified of `stale`. The marker has no such window. The cost is that a `stale` label that returns while the newest comment still carries the marker gets no new comment ("Limitations").
- **The owed issue is declared on a derived fact.** The alternative would declare it on the base facts behind `author_owes_issue`. The author comes to owe an issue also when a veto stops holding, such as `no_issue_needed` or `maintainer_took_part`, and the base fact `no_approved_issue` also holds on a PR whose author owes nothing, because a maintainer took part. No set of base facts therefore says that the author owes the issue, and the derived fact says exactly that.
- **A new comment waits for the mergeable state and not for the rollup.** The alternative would post the comment at once, and a conflict that GitHub reports one run later would get a second new comment for one push. GitHub computes the mergeable state shortly after a run asks for it, so the comment waits until a run reads a mergeable state other than unknown. This usually happens in the next run. The rollup is pending for as long as the checks run, which GitHub does not bound, and a comment that waited for it could reach the author hours after the push. The cost is in "Limitations".
- **A label change is not activity.** It tells the author nothing, and one bulk relabel would restart the idle clock of every open PR.
- **Every run covers all open PRs.** A run that covered only the PR of its event would lose that PR when GitHub replaces the pending run.
- **The cache is an artifact of the previous run.** The alternatives are `actions/cache` and a file on a dedicated branch. The criterion that decides is who else can write what the reconciler restores, because a restored row can lead to a closed PR. An artifact belongs to the run that uploaded it, while every workflow of the default branch can save an `actions/cache` entry, and a branch needs `contents: write`. The cost of the artifact is a lookup of the previous run and one more permission [\[13\]](https://docs.github.com/en/actions/tutorials/store-and-share-data).
- **One action for every lifecycle policy.** This reverses the choice of `ARCHITECTURE.md`, which is one action per tool, for independent release cadence and narrower permissions [\[14\]](https://github.com/jaegertracing/maintainer-tools/blob/main/ARCHITECTURE.md). "Problem" shows what independent actors cost, and they all need the same two write permissions.
- **The reminder is a policy of the reconciler.** The clock of the `pr-weekly-digest` action is `updated_at`, which every write of the reconciler moves. Without any reminder, the author of a quiet PR gets no message between the comment of the run that passes the turn and the `stale` notice.

---

## Migration Path

The migration is one switch-over per repository and not a takeover policy by policy. During an incremental takeover the reconciler would be one more writer among actions that already interfere with each other. The reconciler therefore changes nothing until it replaces all of them at once.

1. ✅ **Move the checks and the triage CLI to the fact layer.** A refactoring to the rule form, verified by identical reports before and after each PR from one saved snapshot. Delivered by [#101](https://github.com/jaegertracing/maintainer-tools/pull/101), [#107](https://github.com/jaegertracing/maintainer-tools/pull/107), [#102](https://github.com/jaegertracing/maintainer-tools/pull/102), [#103](https://github.com/jaegertracing/maintainer-tools/pull/103) and [#106](https://github.com/jaegertracing/maintainer-tools/pull/106).
2. ✅ **The policies that the triage CLI computes itself.** They are rules, and the copies in the CLI are deleted. Delivered by the quota ([#111](https://github.com/jaegertracing/maintainer-tools/pull/111), [#114](https://github.com/jaegertracing/maintainer-tools/pull/114)), the issue link ([#115](https://github.com/jaegertracing/maintainer-tools/pull/115)), duplicates ([#116](https://github.com/jaegertracing/maintainer-tools/pull/116)), the turn ([#123](https://github.com/jaegertracing/maintainer-tools/pull/123)) and the issue column of the report ([#126](https://github.com/jaegertracing/maintainer-tools/pull/126)), with the PRs that gather their inputs between them.
3. ✅ **The reconciler in shadow mode**, and the deletion of the `pr-nudge` action. Delivered by [#128](https://github.com/jaegertracing/maintainer-tools/pull/128), [#129](https://github.com/jaegertracing/maintainer-tools/pull/129), [#130](https://github.com/jaegertracing/maintainer-tools/pull/130), [#131](https://github.com/jaegertracing/maintainer-tools/pull/131), [#132](https://github.com/jaegertracing/maintainer-tools/pull/132), [#133](https://github.com/jaegertracing/maintainer-tools/pull/133) and [#134](https://github.com/jaegertracing/maintainer-tools/pull/134).
4. ✅ **The write path**, which is `reconcile --write`. Delivered by [#136](https://github.com/jaegertracing/maintainer-tools/pull/136) and [#137](https://github.com/jaegertracing/maintainer-tools/pull/137).
5. ✅ **The workflow and the action.** `maintainer-tools` itself runs the workflow, in shadow mode. Delivered by [#138](https://github.com/jaegertracing/maintainer-tools/pull/138), [#139](https://github.com/jaegertracing/maintainer-tools/pull/139) and [#142](https://github.com/jaegertracing/maintainer-tools/pull/142).
6. **Shadow mode in Actions, in jaeger and jaeger-ui.** It shows the event load, the API cost with the cache and without it, and the deadlines as they pass. Every difference is a defect in the rules, which is fixed, a defect of the existing actions, or an intended change of behaviour.
7. **Cut over each repository in one PR.** When every remaining difference is an intended change, and the runs stay within the API budget on the busiest observed hour, one PR removes the old workflows and actions, restricts `actions/stale` to issues, and switches the reconciler to write mode. jaeger-ui goes first, because it has fewer open PRs. Replacing `actions/stale` for PRs supersedes the decision of the `maintainer-tools` RFC to keep `stale.yml` as it is [\[8\]](https://github.com/jaegertracing/maintainer-tools/blob/main/docs/rfc/0001-maintainer-pr-triage-tooling.md).
8. **The reminder policy.** It replaces the `pr-weekly-digest` action and the `nudge` command of the CLI, and it goes through shadow mode before it writes.
9. **Issues, and the other repositories.** No label records whether an issue waits for its reporter, and the reconciler derives that as it derives the turn of a PR. An issue on which a maintainer commented last, and on which nobody has acted for 14 days since, gets `waiting-for-author` and `stale`, and is closed `idleCloseDays` later. An issue that no maintainer has answered is never closed by a timer, and neither is one with `help wanted` or `do-not-expire`. This step removes `actions/stale`. The `issue-manager.yml` of `rustybot` is the reference for the issue workflow [\[15\]](https://github.com/yurishkuro/rustybot/blob/main/issue-manager.yml), and `rustybot` is archived. `jaeger-idl` and `documentation` adopt the policies by adding the workflow files.

### The backtest

A read-only backtest ran the reconciler in shadow mode against the 263 open PRs of jaeger and jaeger-ui. Every change that it planned is an intended difference or the correction of a label that the existing actions left wrong. None showed a defect of the rules, and no closing was due.

### Intended differences

These differences are accepted at the cutover.

| Difference | Cause |
|---|---|
| A flag label and a first notice on a PR that was never flagged | The existing action flags on events only |
| A notice on a PR that carries `waiting-for-author`, or whose checks fail under a `changelog:` label, and that no policy blocks | The existing workflow adds `waiting-for-author` without a comment, and no action comments on a conflict, a missing sign-off or failed checks before the PR is `stale` |
| `stale` on a PR whose author owes a reply and that only label changes and bots kept fresh | Label changes and bots move `updated_at`, the clock of `actions/stale` |
| `stale` removed from a PR that is not idle, such as one that waits for a maintainer | The reconciler applies `stale` only to an idle PR |
| `stale` removed from a PR whose author owes a reply, an issue, a conflict or a sign-off, and that has not carried `waiting-for-author` for `idleNoticeDays` | The silence of the author counts from the `waiting-for-author` label, which `actions/stale` does not read |
| A PR whose author owes an issue is closed through `stale`, and activity of a person postpones the closing | The `pr-linked-issue` action counts a fixed deadline from its own comment |
| A PR without an approved issue is not closed for the issue once a maintainer took part in it or gave it a `changelog:` label | The `pr-linked-issue` action adds `stale` to every PR that it flags |
| One comment in place of up to three | The newest comment of the old actions is rewritten and the older ones are minimized, except in the situations that "The comment" states |
| `waiting-for-author` returns where a maintainer removed it by hand, and `duplicate` goes where a person applied it | A run in write mode makes the PR carry the labels that the rules derive ("Who writes which label" in "The policies") |
| A second notice where `stale` was removed and applied again | The notice period restarted |
| A new comment after each push to a PR that still has a problem | A problem that the PR has after a push gets a new comment ("The comment") |
| A deadline that expires on a different day | The deadline counts from the label event, not from idle time or from the comment |
| `duplicate` on a PR where it or the older PR on the same issue carries `stale` | `pr-duplicates` treats a PR with `stale` as inactive |

### What the cutover adopts from the old state

- **Labels and their ages.** The reconciler uses the label names of today, so the first run in write mode adds and removes what the plan requires, and nothing is repaired beforehand. A label that an old action applied has its event in the timeline, and the notice periods continue from those events. A PR that carries `waiting-for-author` from the workflow that the reconciler replaces keeps the age of that label. Every other PR on which it is the author's turn gets the label in the first run in write mode, so it is not `stale` for a reply, an issue, a conflict or a sign-off before `idleNoticeDays` have passed since that run.
- **Existing bot comments.** The reconciler rewrites the newest policy comment of `github-actions[bot]` in place and minimizes the older ones, except in the situations that "The comment" states. It reads that comment as posted for the head commit, unless a person minimized it ("The comment"). No comment of a replaced action carries an announcement marker for a conflict or an owed issue, so a PR that has a conflict or whose author owes an issue gets a new comment in the first run in write mode. This holds also for a PR on which the `pr-linked-issue` action told the author about the issue, so the author of such a PR is notified of the issue a second time. No such comment carries the announcement marker of `stale` either. On a PR that carries `stale`, a run decides from the creation time of the newest policy comment of `github-actions[bot]` whether that comment counts as the announcement of the label ("The announcement of `stale`" in case 3 of "The comment"). When it does, the first run writes the announcement marker of `stale` into that comment with its edit. When it does not, the PR gets a new comment for `stale`. [`policy-comments.ts`](../../packages/checks/src/policy-comments.ts) recognizes the old comments.
- **The first run in write mode.** The shadow report of the day lists what that run does. It is read before the cutover for the PRs that the run would close and for the number of comments that it would create.

### Rollback

Reverting the cutover PR is the rollback: the old workflows return and the reconciler returns to shadow mode. The revert restores the code and not the state. Labels and comments stay as the reconciler left them, and a PR that the reconciler closed stays closed.

---

## Limitations

- **Shadow mode cannot show everything.** The old actions still write to the PRs that it observes. No label is applied, so the notice period of a PR that the old actions never labelled `stale` does not start. Write mode has run only in tests.
- **A run in shadow mode plans `stale` for failed checks only.** The other reasons of `idle` read the age of `waiting-for-author`, and a run in shadow mode does not apply that label. The exception is a PR that carries a `waiting-for-author` label that another workflow added at least `idleNoticeDays` ago. The `plan-history` command replays the ages of the planned labels over the reports of many runs, and it shows the `stale` labels and the closings that the single reports lack. It refuses a report that lacks a base fact that its rules read, so it replays only the reports of runs whose rules had every base fact of the rules of the CLI ("The plan of each run" in the [README](../../README.md)).
- **Failed checks have no day on which the author began to owe them.** They do not pass the turn, so no label dates them, and the silence of the author counts from the last activity of a person. A PR that was quiet for `idleNoticeDays` and whose checks fail today under a `changelog:` label, for example in a check run that a maintainer started again, gets `stale` in the same run, and the first comment that lists the failed checks also announces the closing.
- **The age of `waiting-for-author` dates the label, not the problem.** A duplicate, a PR over the quota or a PR that closes an issue allowing several PRs carries `waiting-for-author`, and none is idle for that reason. When such a PR has been quiet and has carried the label for `idleNoticeDays`, and a merge into the base branch gives it a conflict today, the run that first sees the conflict posts the new comment that announces it and adds `stale` in the same run. The author then has `idleCloseDays` from the first notice of the conflict to the closing. The same holds for a reply, an issue or a sign-off that the author of such a PR comes to owe. The rule stays as it is, because a duplicate or a PR over the quota is one that its author should not have opened. A PR that closes an issue allowing several PRs is a different case, because its author can fix it by changing the reference. In both cases the comment has listed that problem since the run that added the label.
- **Two causes of an owed reply notify nobody.** The author comes to owe a reply without a push and without a notification of GitHub, in two ways. A reviewer marks a resolved review thread as unresolved and adds no comment. Or an account that commented or reviewed earlier gets write access, so its comment becomes that of a maintainer who spoke last. The run adds `waiting-for-author` and edits the comment, and the `idleNoticeDays` count from the label, so the `stale` notice can be the first notification of such an author, `idleCloseDays` before the closing. The reconciler has no behavior for these two, because the comment of a reviewer or a maintainer, of which GitHub notifies the author, is by far the usual cause of an owed reply.
- **A new comment waits for a run that sees the mergeable state.** A run that withholds the new comment under case 3 of "The comment" still applies the labels of its plan. The author therefore gets `missing-issue`, `waiting-for-author` or `stale` before the comment that explains the label, and the notice period of `stale` runs from the label. The comment waits until a run sees the mergeable state settled, which is usually the next run, and each merge into the base branch makes the state unknown again. The next run is started by the next event of the repository or by the daily schedule, so on a repository without other activity the comment can follow the label by up to a day. The first run for a new PR is usually such a run, because GitHub computes the mergeable state of a PR after it is opened.
- **The cutover is one large change per repository.** The first run in write mode posts a new comment on every PR that has a problem and no policy comment of `github-actions[bot]`, on every PR that has a problem and whose newest such comment a person minimized, on every PR that has a conflict or whose author owes an issue, and on every PR whose plan has `stale`, unless its newest policy comment of `github-actions[bot]` counts as the announcement of the label by its creation time ("The announcement of `stale`" in case 3 of "The comment"). It edits the newest comment of a replaced action on every other PR that has a problem, and it closes the PRs whose deadline has passed.
- **One program is one blast radius.** A wrong rule can mislabel or close PRs under every policy in one run. The guards are the shadow period and the rule of "Observe" in "Plan and apply" that ends a run when a query fails or the list of open PRs is not complete.
- **A notice period runs from the label, not from the comment.** A run that applies a label and fails before it creates the comment costs the author the time until the next run.
- **A `stale` label that returns while the newest comment still announces it gets no new comment.** The comment keeps the announcement marker of `stale` until a run edits the comment. When a person removes `stale` by hand and the PR is idle in the next run, that run adds the label again and the notice period starts again, and the comment is not edited in between. The same holds when `stale` leaves the plan and returns while every run in between withholds the edit of the comment, or the edit of the markers of a comment that a person minimized (case 4 of "The comment"). In both cases the author was told of `stale` once, and the PR is closed `idleCloseDays` after the newer label, which is later than the author expects from that comment.
- **Activity restarts the notice period only when a run sees it.** A run that follows activity on a `stale` PR removes the label, and the period starts again with the next label. If no run succeeds between the activity and the day on which the PR is idle again, which takes an outage of `idleNoticeDays`, the old label stays and the PR is closed by its age. The workflow runs on every comment and push and once a day.
- **A kept `stale` label keeps its age.** A run keeps `stale` under "Labels with an unsettled input" in "The smaller decisions", also when the reason for the label has gone, for example because a maintainer approved the linked issue. The label stays until a person removes it or that decision no longer keeps it, as in a run that reads a mergeable state other than unknown and a rollup that is not pending. If the reason has gone, that run removes the label, and the period starts again with the next label. If the PR is idle in that run, for example because the rollup settled as failing, the run keeps the label, and the PR is closed when the label is `idleCloseDays` old. If the PR is idle again before a run has removed the label, the old label stays and the PR is closed by its age, without a new notice period.
- **An edit of the comment waits for a run that sees both answers settled.** A run withholds the edit of the comment under cases 4 and 5 of "The comment", which wait for the mergeable state and the rollup, and the rollup is pending for a time that GitHub does not bound. For that time the comment can state a reason that has gone. For example, the author links an issue that no maintainer approved, so `missing-issue` becomes `unapproved-issue`. The author pushed nothing, so the run posts no new comment, and the comment still says that no issue is linked.
- **A cancelled check run or a failed label check can still make the author owe a push.** Where the list of the checks of a commit is absent or cut short, the status rollup of GitHub decides, whatever conclusion made it fail, so a cancelled run or a failed label check can still count there.
- **A check whose only check run was cancelled counts as settled.** Such a check is neither failing nor unfinished, so the reconciler edits the comment of a PR that carried a notice to the resolved text, although the check never passed on the head commit.
- **A push is dated by the committed date of its commits**, so a force push to an older commit is not seen as activity. A merge from the base branch that the author pushes passes the turn to the maintainers.
- **A maintainer who took part counts only while the account has write access.** When the only maintainer who took part in a PR loses that access, the author owes the issue again, and the PR can get `stale`.
- **A maintainer who took part counts only within the last 50 comments and the last 50 reviews of a PR.** A run reads no more of a PR than those. When every comment and every review of a maintainer is older than them, the author owes the issue again, and the PR can get `stale`.
- **The comment does not list every fact that holds against a PR.** It lists the facts that make the PR blocked or idle, that pass the turn to the author, or that make the author owe a push. An empty description, a code change without a test, and failed checks on a PR without a `changelog:` label are none of these, so the comment never lists them, also on a PR that has the comment for another reason. An empty description reaches the maintainer through the triage report and not the author.
- **A line that an edit adds notifies nobody.** A run posts a new comment only in cases 2 and 3 of "The comment". A problem that appears in a run that is in neither case reaches the comment only by the edit of case 5, also when the run adds `waiting-for-author` for it. Examples of such a problem are a duplicate, the quota, and checks that fail under a `changelog:` label. A duplicate and a PR over the quota are not idle for that reason, so no deadline starts with them. Checks that fail under a `changelog:` label make the author owe a push, which can make a quiet PR idle. When they fail on a PR that is not quiet, their line comes by an edit. If nobody then acts on the PR for `idleNoticeDays`, the PR becomes quiet and idle, and the run adds `stale`. The new comment for `stale` is then the first notification of such an author, `idleCloseDays` before the closing.
- **The comment follows the checks of a PR with a `changelog:` label.** Checks that fail lead to the comment, and checks that pass after it lead to the resolved text, so the comment of a PR whose checks fail and pass in turn on one head commit is edited each time. A run makes neither edit while the rollup is pending.
- **A comment that a person minimized hides a later problem of its head commit.** While the PR has a problem, a run leaves the visible text of such a comment as it is and edits only its announcement markers (case 4 of "The comment"). When no problem is left, case 1 applies to such a comment too. A run still posts a new comment in cases 2 and 3 of "The comment". Because of the edit of the markers, case 3 includes a conflict, an owed issue or `stale` that left the plan and returned. Until a run is in one of these two cases, nothing tells the author of another problem that appears on that head commit.
- **The rule-set check proves properties of the rule set, not of the predicates.** It cannot catch a predicate that computes the wrong boolean, a rule that is missing, or an interaction among several PRs, which only scenario tests cover.
- **The triage CLI does not check the rule set when it starts.** The triage CLI runs from the source tree and not from a bundle, so it evaluates a rule set that was edited there and fails the rule-set check. `make test`, `make build` and CI report the failure. A dependency cycle is the exception, because `policy.ts` throws on a cycle when it loads.
- **The observer reads bounded lists** of closing references, reviews, comments, commits and label events, and it evaluates a PR beyond those bounds on part of its facts. A run does not detect that such a list was cut, so it does not end, unlike a run whose list of open PRs is not complete. Write mode therefore requires an observer that follows each list to its end.
- **A run with a cache can read an input that has changed.** The freshness rule misses a label that an issue form applies when the issue is created, and it can miss other changes. The merged count of an author is cached for 24 hours, so the count misses a PR of that author that merged within that time. The permission of an account is cached for 24 hours too, so a run sees a grant or a revocation of a permission up to 24 hours late. A cache is used for one day, which bounds the age of such an input to a day.
- **A run with a cache can miss a new check run.** A run fetches a cached PR again when its update time, its head commit, its rollup or its linked issues change. GitHub keeps the rollup failing after a failed check run, also when a later check run of the same check passed. While the rollup is failing for that reason, a new check run changes none of the four. A run fetches such a PR again while a check run of its cached list is unfinished, so it sees the result of a check run that had started when the PR was cached. It misses a check run that started later: a PR whose failed check has passed since still owes a push, and a PR whose check has failed since does not. A commit status that has not reported does not count as unfinished: it is pending or expected, the cached list does not tell the two apart, and neither has a time bound. Under a rollup that is failing only for a superseded check run, a run therefore reads a PR with such a status as settled, removes `stale` and edits the comment to the resolved text. A cache is used for one day, which bounds the age of the checks to a day, and a run in write mode fetches a PR again before it closes it.
- **The API cost is measured for single runs only**, with a maintainer's token. The points of "API budget and the cache of observed inputs" leave out the permission lookups, whose cost no run with the token of a workflow has shown: a run from an empty cache makes one REST request for each account that the open PRs name.
- **A notice on a PR of a dependency bot stays visible.** A run makes no change to the comments on a PR of a dependency bot (case 1 of "The comment"), so a notice that the reconciler posted on it earlier stays visible, even a `stale` notice that announces a closing that will not happen.
- **The quota is counted for each repository.** Whether it should cover the organization is a question for a follow-up.

---

## Open Questions

- **A notice of a replaced action that a collaborator's account posted.** A maintainer can post a linked-issue notice by running the local script of that action under a personal token, and open PRs of jaeger-ui carry such notices. The reconciler edits and minimizes only the comments of `github-actions[bot]`, so it posts its own comment on such a PR, and the notice stays visible beside that comment with its old text. Minimizing it would leave one visible notice, and it would make the reconciler change a comment of a person, which it does nowhere else.

---

## References

1. [Jaeger contributing guidelines: Link each pull request to an issue](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md#link-each-pull-request-to-an-issue)
2. [jaeger `.github/workflows/stale.yml` at `fdde0a9`](https://github.com/jaegertracing/jaeger/blob/fdde0a9cdf9a4c07908974373063717d1d3204b4/.github/workflows/stale.yml)
3. [jaeger `pr-linked-issue` action README at `fdde0a9`](https://github.com/jaegertracing/jaeger/blob/fdde0a9cdf9a4c07908974373063717d1d3204b4/.github/actions/pr-linked-issue/README.md)
4. [GitHub Actions: Events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)
5. [GitHub: Rate limits and node limits for the GraphQL API](https://docs.github.com/en/graphql/overview/rate-limits-and-node-limits-for-the-graphql-api)
6. [kubernetes-sigs/prow](https://github.com/kubernetes-sigs/prow)
7. [yurishkuro/rustybot](https://github.com/yurishkuro/rustybot)
8. [maintainer-tools RFC: Maintainer PR Triage and Nudge Tooling](https://github.com/jaegertracing/maintainer-tools/blob/main/docs/rfc/0001-maintainer-pr-triage-tooling.md)
9. [envoyproxy/envoy `repokitteh.star`](https://github.com/envoyproxy/envoy/blob/main/repokitteh.star)
10. [rust-lang/triagebot](https://github.com/rust-lang/triagebot)
11. [Mergify documentation](https://docs.mergify.com/)
12. [Cedar policy language documentation](https://docs.cedarpolicy.com/)
13. [GitHub Actions: Store and share data with workflow artifacts](https://docs.github.com/en/actions/tutorials/store-and-share-data)
14. [maintainer-tools ARCHITECTURE.md](https://github.com/jaegertracing/maintainer-tools/blob/main/ARCHITECTURE.md)
15. [rustybot `issue-manager.yml`](https://github.com/yurishkuro/rustybot/blob/main/issue-manager.yml)
16. [GitHub: Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
17. [R. E. Bryant, "Graph-Based Algorithms for Boolean Function Manipulation", IEEE Transactions on Computers, 1986](https://doi.org/10.1109/TC.1986.1676819)
