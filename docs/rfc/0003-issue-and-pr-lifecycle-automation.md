# RFC 0003: Automating the Lifecycle of Issues and Pull Requests in Jaeger

* **Status**: Draft
* **Created**: 2026-11-21
* **Last Updated**: 2026-11-28

---

## TL;DR

The Jaeger repositories enforce their contribution policies with independent GitHub Actions workflows that meet only through labels, bot comments and the update time of a pull request (PR). Most of the work on a new policy goes into repairing their interactions.

This RFC replaces them with one program, the "reconciler". On every run it observes all open PRs, derives from declared rules the labels, the comment and the open state that each PR should have, and changes only the difference. It stores no state, because every rule is a function of what GitHub holds and of the clock. No rule reads what the reconciler writes, and a veto always wins over a reason, so two rules cannot contradict each other.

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

- **Maintainer.** A person whom the repository lists as a collaborator with `admin`, `maintain` or `write`.
- **Activity.** A comment, a review or a push by a person who is not a bot. A label change is not activity, and neither is a policy comment, whoever posted it. A merge commit that a maintainer adds with "Update branch" is activity of that maintainer and not a push of the author.
- **The author owes a reply** in two cases. A maintainer spoke last: a conversation comment or a review that is not an approval, of a maintainer who has not approved since, is newer than the author's latest comment, review and push. Or a review thread of any reviewer, GitHub Copilot included, is unresolved and its last comment is not the author's.
- **An approval** leaves the turn with the maintainers, because the next step is the merge. It also withdraws what the same maintainer asked before it. The request of another maintainer still stands.
- **Blocked.** A policy holds that only the author can satisfy: the PR needs an issue, is over the quota, or is a duplicate.
- **The author owes a push** in two cases, neither of which applies to a dependency bot. The PR has a merge conflict. Or the rollup of the checks of its head commit is failing and the PR carries a `changelog:` label; without the label the label check fails, and only a maintainer can add it. The reconciler reads the rollup and not the single checks, so every failing check counts.
- **The author's turn.** The author owes a reply, the PR is blocked, or the PR has a merge conflict, because no review helps until the author has dealt with it. A failing rollup does not pass the turn, because it changes with every run of the CI.
- **Idle.** No person has acted on the PR for `idleNoticeDays`, the next step is its author's because the author owes a reply or a push or the PR needs an issue, and the PR does not carry `do-not-expire`. A draft, an approved PR and a maintainer's own PR are not exempt. The newest comment of a review thread that waits for the author counts as activity here, of a bot too.
- **Ages.** `idleNoticeDays` is the silence after which a PR can be idle, and it defaults to 14 days. `idleCloseDays` is the time between the `stale` label and the closing, and it defaults to 7 days. Both are settings.
- **Thresholds.** An age is a whole number of days and at least 1, and the thresholds are inclusive.

### The policies

| Policy | Holds when | Effect |
|---|---|---|
| Linked issue | The PR "needs an issue": none of the issues that it links is open and carries `help wanted`. A PR with `no-issue-needed`, of a maintainer or of a dependency bot needs none | `unapproved-issue` when the PR links an open issue in a `jaegertracing` repository, `missing-issue` when it does not. These are the two "flag labels" |
| Stale | The PR is idle | `stale`. The PR is closed when it is still idle and has carried `stale` for `idleCloseDays` |
| Duplicates | An older open PR of the same repository closes an issue that the PR closes, and that issue does not carry `allow-multiple-prs` | `duplicate` |
| Author quota | The position of the PR among the author's open PRs of the repository, in creation order, exceeds the quota for the author's merged PR count | `pr-quota-reached` |
| Waiting for author | It is the author's turn | `waiting-for-author` |
| The comment | The PR is blocked or idle | One policy comment |
| Changelog label | The PR has no `changelog:` label | None. Only a person can choose the label, so it remains a failing required check |

- **Who writes which label.** The reconciler owns the six labels of the table, `stale` and `duplicate` on a PR only, and it overwrites a hand edit of any of them on its next run. People own `help wanted`, `no-issue-needed`, `do-not-expire` and `allow-multiple-prs`. A person who wants a different outcome uses an input: a comment, a review, or one of those labels.
- **Closing.** The reconciler never reopens a PR. A person reopens it, and if the rules still want it closed, the next run closes it.
- **`do-not-expire`** has two effects. A PR that carries it is not idle, so `stale` always means that the PR will be closed. And no reason closes it.
- **A PR links an issue in two ways.** It closes the issue, through a closing keyword in the description or through the sidebar, or its description names the issue with `Part of #N`, `Towards #N` or `Updates #N`. The second form is for a PR that delivers one part of an issue: GitHub closes an issue that is linked in either of the first two ways when the PR merges, so such a PR has no other correct link. Both forms satisfy the linked-issue policy, because the policy checks that a maintainer approved the work, not that the issue closes.
- **Duplicates.** Every open PR counts, a flagged or stale one too. Only an issue that a PR closes counts, because several PRs for parts of one issue are legitimate.
- **Without the list of collaborators** a run knows no maintainer. The triage CLI of `maintainer-tools`, which reports the open PRs to the maintainers, then requires no issue for any PR of that repository. The reconciler ends the run.
- **No fact of the policy blocks a merge.** A maintainer may review and merge a PR that carries any of these labels. The reconciler therefore publishes no check run.

**A clock runs only while the project waits for the contributor.** `actions/stale` cannot tell whose turn it is, so it waits 60 days. The reconciler knows the turn: a PR that waits for a maintainer never gets `stale`. The silence of an author counts after 14 days, because an author who returns does so within days of the request. This is a judgment and was not measured.

**One clock closes a PR.** A PR without an approved issue gets its flag label when it is opened, `stale` after `idleNoticeDays` without activity, and is closed `idleCloseDays` later. No separate deadline runs from the flag label, and activity of a person restarts the clock for such a PR as for any other. A duplicate or a PR over the quota waits for another PR, so neither is idle for that reason alone.

### The comment

The reconciler keeps one visible comment on a PR that is blocked or idle. The comment has one line for each fact that leads to it, and it ends with the date of each closing that it announces. GitHub notifies the author of a new comment and not of an edit. The reconciler therefore posts a new comment in three cases:

- The author was not told about a reason: no policy comment is newer than the label of that reason.
- The PR is closed.
- Nothing blocks the PR any more, and an earlier comment of the reconciler said otherwise.

In every other case the reconciler edits its comment in place. A comment that a person minimized still counts as what the author was told.

---

## The Design

The merged code carries the mechanism of this design: "Vocabulary of the rule form" in [`ARCHITECTURE.md`](../../ARCHITECTURE.md) defines each term, and [`packages/checks/src/policy.ts`](../../packages/checks/src/policy.ts) holds every rule.

### Inputs, facts and outputs

- **Inputs** are what the reconciler observes and never changes: the labels that people own, the author's permission, the linked issues, the other open PRs, the timeline, and the current time.
- **Facts** are named booleans, such as `needs_issue` and `idle`. A "base fact" takes its value from a "predicate", a function of the inputs. A "derived fact" is decided by rules from other facts.
- **Outputs** are what the reconciler owns and changes: each of its labels, its comment, and `close`.

A rule never reads an output. The quota and the duplicates depend on other PRs, and the set of open PRs is an input.

### Rules: reasons and vetoes

A rule decides one derived fact or one output, its "conclusion", from a short list of facts. A **reason** says that its conclusion holds: `idle_expired ⇒ close`. A **veto** says that it does not: `do_not_expire ⇒ not close`. A conclusion holds when at least one of its reasons holds and none of its vetoes does. A new policy adds statements and changes none, and no rule has a priority.

In TypeScript, `.when(...)` adds a reason and `.unless(...)` adds a veto:

```ts
export const needsIssue = policy
  .derivedFact('needs_issue')
  .when(noApprovedIssue)
  .unless(noIssueNeeded)
  .unless(authorCanWrite)
  .unless(authorIsDependencyBot)
  .unless(collaboratorsNotGathered);

const missingIssueLabelOutput = policy.label('missing-issue').when(needsIssue).unless(linksOpenIssue);
const unapprovedIssueLabelOutput = policy.label('unapproved-issue').when(needsIssue, linksOpenIssue);
```

The evaluator in [`rules/evaluate.ts`](../../packages/checks/src/rules/evaluate.ts) computes the facts in one forward pass. The types of the builder refuse an output as a premise, so a rule that reads an output does not compile.

**Two rules cannot contradict each other.** No rule reads an output, so the plan is a function of the inputs. A reason and a veto that both hold are not a conflict, because the veto wins. Applying a plan changes no input, so the next run derives the same plan. This is why activity is counted by actor and `updated_at` is not used.

A veto on a derived fact removes everything that follows from the fact, and a veto on an output only stops the action. `do-not-expire` is both: a veto on `idle` and a veto on `close`.

### Notice periods

A deadline that runs from a warning depends on when the reconciler applied its own label, so it is no function of the inputs. The design permits one form of rule that reads such a time, the "notice": a reason that names a fact beside the age of that fact's label, such as "the PR is idle, and its `stale` label is `idleCloseDays` old". The age counts from the label event in the timeline of the PR.

The form is safe for three reasons:

- The rule repeats the fact that gives the label its reason, so the deadline cannot expire while the label is unwanted.
- The label's own rules read nothing of the deadline.
- The age of a label only grows while the label stays.

The cost is that the label has two roles: a maintainer who removes it by hand restarts the notice period when the reconciler puts it back.

### Plan and apply

The reconciler does four things in one run, and only the last one changes GitHub.

1. **Observe.** It queries the open PRs with their inputs. A query that fails or returns a truncated list ends the run, because an absent fact must never be read as a false one.
2. **Derive.** It evaluates the rules. The result is the "plan": the labels that each PR should carry, the text of its comment, and whether it should be closed.
3. **Compare.** It subtracts what each PR has from the plan.
4. **Apply.** It makes the changes of that difference. A PR whose plan matches its state receives no change, so its `updated_at` does not move.

`maintainer-tools reconcile` stops after step 3 and reports the difference: a run in "shadow mode". With `--write` it is a run in write mode, which "Reconciler: plan and difference" in `ARCHITECTURE.md` describes. Three rules bound such a run:

- A change that GitHub refuses ends the run, and the next run makes the rest.
- A change is sent once and never retried, because a second comment would notify the author again.
- A run makes at most 400 changes, and the changes of one PR are made in one run or in none.

### What is not declarative

- **Creating a comment cannot be repeated safely.** Two runs at the same time would both find the comment missing, and each would notify the author. The reconciler therefore runs under one concurrency group per repository.
- **The order of changes within one run is fixed**, so that the next run can finish a run that failed halfway: add labels, remove labels, create or edit the comment, minimize older comments, close. Adding before removing keeps the flagged period unbroken across a swap of the two flag labels. The label precedes the comment so that the comment is newer than the label.
- **Closing reaches a person and cannot be taken back.** A run in write mode therefore fetches again every PR that the plan closes, because its facts may come from the cache of an earlier run, and derives the plans once more.

### Checks of the rule set

**Decision tables.** A fact for which no reason holds is false, so a missing rule is silent. A generator therefore writes, for each output, one row for each combination of the base facts that the output depends on. The tables are committed under [`docs/decision-tables/`](../decision-tables/README.md), and the reviewer of a new rule reads its consequences as a diff. A table is also the one place that shows all the rules of an output.

**The startup check.** The reconciler checks its rule set when it loads, and a rule set that fails the check does not run. The check reports six kinds of defect:

- a dependency cycle;
- a rule that reads an output;
- two outputs that exclude each other and both hold;
- an output that no person can clear;
- a plan that differs when it is derived again after it was applied;
- a rule that never holds.

It finds them by a walk over what each rule reads and by the enumeration of the decision tables, which is a complete decision procedure at this size.

### The run model

Each repository has one workflow, a copy of [`lifecycle-reconciler.yml`](../../.github/workflows/lifecycle-reconciler.yml) of `maintainer-tools`. A PR event, an issue event or a comment only dispatches the workflow on the default branch. The job that runs the reconciler runs on that dispatch and on a daily schedule, under one concurrency group for the whole repository. The workflow has no trigger for a review: GitHub runs a review event of a PR from a fork with a read-only token [\[4\]](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), which cannot dispatch, and the next run for any reason sees the review, because every run covers all open PRs.

**The lock loses nothing.** GitHub keeps one running and one pending run in a concurrency group, and a newer pending run replaces an older one. Every run covers all open PRs and never reads the payload of the event, so the pending run that survives covers every event before it. A replaced run is a dispatched run of the default branch, so it does not show as a cancelled check on a PR.

The daily run covers what no event reports:

- a deadline that expires;
- a label change on an issue in another repository;
- an issue linked through the sidebar.

### API budget and the cache of observed inputs

The workflow token has 1,000 GraphQL points per hour for the repository [\[5\]](https://docs.github.com/en/graphql/overview/rate-limits-and-node-limits-for-the-graphql-api). A run from an empty cache costs 49 points for the 180 open PRs of jaeger, and a run from a full cache costs 3 points. The lock lets one run follow another without pause, so a busy hour can exceed the budget without the cache.

A run therefore fetches the full inputs only of a PR whose cached row is missing or not current, which `isFresh()` in [`cli/src/scan.ts`](../../cli/src/scan.ts) decides. Each run uploads the cache as a workflow artifact and the next run downloads it ("The cache between runs" in the [README](../../README.md)). A cache is used for one day, which bounds any gap of that freshness rule to a day.

The cache holds observed inputs and is never a source of truth:

- The reconciler derives the same plan from an empty cache as from a full one, and tests compare the two.
- The cache holds no plan, no output and no record of what the reconciler did.
- The file is untrusted input. The reconciler takes it only from a run of its own workflow that a fork cannot have started.

### Where it lives

The reconciler lives in `jaegertracing/maintainer-tools`, as the [`lifecycle-reconciler`](../../lifecycle-reconciler/action.yml) action that each repository calls at a pinned version. The rules live there too and are the same for every repository. A value that has to differ between repositories is a setting, as the ages are, and never a rule. The cost is that a policy change reaches a repository only through a release and a version bump.

The triage CLI reads the facts of the same evaluator, because separate definitions of one policy are the defect that this RFC removes.

### The reminder policy

`maintainer-tools` holds one more writer of PR comments, the `pr-weekly-digest` action, which lists what the author of a quiet `waiting-for-author` PR has to fix. No workflow calls it. Step 8 of the migration replaces it with a reminder policy, of which nothing is built.

The reminder is one more reason for the comment. It is due when it is the author's turn and no person has acted for a week, which is one more setting. The comment then prints what the predicates of `packages/checks` found, and a second query fetches what they need.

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
| Violations of the rule set reported at startup | ❌ | 🟢 | 🟨 | ❌ | ❌ | 🟨 |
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
- **Do transitions carry actions that a comparison of "should be" with "is" cannot express?** The one candidate is the notification of a newly flagged PR, and "The comment" states it as a comparison of two times.

A stored state is also a second copy of the truth, and it goes wrong when an event is missed or a person edits a label. The hypothesis is therefore right that one program must own the whole lifecycle, and wrong about the mechanism. A sequence of human decisions does read better as transitions. That is the triage of an issue, which this RFC does not automate.

### A veto wins: prevention, not detection

The alternative to prevention by construction is detection: rules assert arbitrary actions on an output, tests or an SMT solver find the conflicts, and priorities between rules resolve them. Detection finds a contradiction, or an oscillation between runs, only in the cases that it covers, and a priority is the imperative form coming back.

This RFC recommends prevention, at the cost that the consequences of a rule are read from a generated table. A solver would earn its place if one output depended on more base facts than enumeration can cover, at roughly 25. The widest output depends on eight. Authorization engines combine statements in the same way: in Cedar a `forbid` policy overrides every `permit` [\[12\]](https://docs.cedarpolicy.com/).

### TypeScript, not a rule language

Five candidates were assessed: rules as TypeScript statements, Rego, Cedar, a Datalog or Prolog library, and CEL. Cedar and CEL judge one item, so they cannot express a rule over a set of PRs. A Datalog or Prolog library costs the most to read.

Rego was tried on the same rules and is not used, for three reasons:

- Its check at load time reported the dependency cycle and none of the other kinds of defect.
- It rejected a combinator that is written once for all facts as recursion, so the reason-and-veto pattern had to be repeated on every fact.
- It evaluated the enumeration more slowly than the TypeScript evaluator.

This RFC recommends TypeScript. A maintainer reads one language, and the rules are not recursive and nothing is searched for, so the design needs no inference engine. The cost is that the project owns the evaluator and the startup check.

### The smaller decisions

- **A deadline starts at the label event.** The alternative takes it from the creation time of a bot comment that the action finds through a hidden marker. The label event needs no marker, and a person can read it in the timeline of the PR.
- **A run neither adds nor removes a label while GitHub has not settled an input of it.** GitHub reports the mergeable state as unknown while it computes it, which after a push to the base branch is the state of many open PRs at once, and it reports the rollup as pending while the checks of a commit run again. Reading either as "no conflict" or "not failing" would take `stale` and `waiting-for-author` away, and the next run would add them again with a new notice period. The two unsettled answers are therefore facts of their own. While the mergeable state is unknown, a PR that carries `waiting-for-author` keeps it, and a quiet PR that carries `stale` keeps it; a quiet PR that carries `stale` also keeps it while the rollup is pending. A run does not post the comment that nothing blocks the PR while a label is kept this way, and it closes no PR for a reason that GitHub has not settled. The labels that the PR carries come from GitHub with the PR, so the decision needs no earlier answer, and the cache stays free of state.
- **A label change is not activity.** It tells the author nothing, and one bulk relabel would restart the idle clock of every open PR.
- **Every run covers all open PRs.** A run that covered only the PR of its event would lose that PR when GitHub replaces the pending run.
- **The cache is an artifact of the previous run.** The alternatives are `actions/cache` and a file on a dedicated branch. The criterion that decides is who else can write what the reconciler restores, because a restored row can lead to a closed PR. An artifact belongs to the run that uploaded it, while every workflow of the default branch can save an `actions/cache` entry, and a branch needs `contents: write`. The cost of the artifact is a lookup of the previous run and one more permission [\[13\]](https://docs.github.com/en/actions/tutorials/store-and-share-data).
- **One action for every lifecycle policy.** This reverses the choice of `ARCHITECTURE.md`, which is one action per tool, for independent release cadence and narrower permissions [\[14\]](https://github.com/jaegertracing/maintainer-tools/blob/main/ARCHITECTURE.md). "Problem" shows what independent actors cost, and they all need the same two write permissions.
- **The reminder is a policy of the reconciler.** The clock of the `pr-weekly-digest` action is `updated_at`, which every write of the reconciler moves. Without any reminder, the first message to the author of a quiet PR is the `stale` notice.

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
| `stale` on a PR whose author owes a reply and that only label changes and bots kept fresh | Label changes and bots move `updated_at`, the clock of `actions/stale` |
| `stale` removed from a PR that is not idle, such as one that waits for a maintainer | `stale` means idle only |
| A PR without an approved issue is closed through `stale`, and activity of a person postpones the closing | The `pr-linked-issue` action counts a fixed deadline from its own comment |
| One comment in place of up to three | The newest comment of the old actions is rewritten, and the older ones are minimized |
| `waiting-for-author` returns where a maintainer removed it by hand, and `duplicate` goes where a person applied it | The reconciler is the only writer of its labels |
| A second notice where a label was removed and applied again | The period of the label restarted |
| A deadline that expires on a different day | The deadline counts from the label event, not from idle time or from the comment |
| `duplicate` on a PR where it or the older PR on the same issue carries `stale` | `pr-duplicates` treats a PR with `stale` as inactive |

### What the cutover adopts from the old state

- **Labels and their ages.** The reconciler uses the label names of today, so the first run in write mode adds and removes what the plan requires, and nothing is repaired beforehand. A label that an old action applied has its event in the timeline, and the notice periods continue from those events.
- **Existing bot comments.** The reconciler rewrites the newest policy comment of `github-actions[bot]` in place and minimizes the older ones. An old comment that follows the label, or that precedes it by less than a minute, counts as the notification. [`policy-comments.ts`](../../packages/checks/src/policy-comments.ts) recognizes the old comments.
- **The first run in write mode.** The shadow report of the day lists what that run does. It is read before the cutover for the PRs that the run would close and for the number of comments that it would create.

### Rollback

Reverting the cutover PR is the rollback: the old workflows return and the reconciler returns to shadow mode. The revert restores the code and not the state. Labels and comments stay as the reconciler left them, and a PR that the reconciler closed stays closed.

---

## Limitations

- **Shadow mode cannot show everything.** The old actions still write to the PRs that it observes. No label is applied, so the notice period of a PR that the old actions never labelled `stale` does not start. Write mode has run only in tests.
- **The cutover is one large change per repository.** The first run in write mode notifies the author of every PR that was never flagged and closes the PRs whose deadline has passed.
- **One program is one blast radius.** A wrong rule can mislabel or close PRs under every policy in one run. The guards are the shadow period and the rule that incomplete facts end the run.
- **A notice period runs from the label, not from the comment.** A run that applies a label and fails before it creates the comment costs the author the time until the next run.
- **Activity restarts the notice period only when a run sees it.** A run that follows activity on a `stale` PR removes the label, and the period starts again with the next label. If no run succeeds between the activity and the day on which the PR is idle again, which takes an outage of `idleNoticeDays`, the old label stays and the PR is closed by its age. The workflow runs on every comment and push and once a day.
- **A push is dated by the committed date of its commits**, so a force push to an older commit is not seen as activity. A merge from the base branch that the author pushes passes the turn to the maintainers.
- **The comment does not list every fact that holds against a PR.** An empty description on a PR that is neither blocked nor idle reaches the maintainer through the triage report and not the author.
- **The startup check proves properties of the rule set, not of the predicates.** It cannot catch a predicate that computes the wrong boolean, a rule that is missing, or an interaction among several PRs, which only scenario tests cover.
- **The observer reads bounded lists** of closing references, reviews and commits, and it evaluates a PR beyond those bounds on part of its facts. Write mode therefore requires an observer that follows each list to its end.
- **The freshness rule of the cache misses two known changes and can miss others**: a label that an issue form applies when the issue is created, and the merged count of an author whose PR was opened and merged between two runs.
- **The API cost is measured for single runs only**, with a maintainer's token. Those runs did not show whether the token of a workflow may list the collaborators of a repository.
- **The quota is counted for each repository.** Whether it should cover the organization is a question for a follow-up.

---

## Open Questions

- **A notice of a replaced action that a collaborator's account posted.** A maintainer can post a linked-issue notice by running the local script of that action under a personal token, and open PRs of jaeger-ui carry such notices. The reconciler counts one as having told the author, and it edits and minimizes only the comments of `github-actions[bot]`. The notice therefore stays visible with its old text. Minimizing it would leave one visible notice, and it would make the reconciler change a comment of a person, which it does nowhere else.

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
