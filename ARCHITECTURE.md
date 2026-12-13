# Architecture

A code-level companion to the design doc in
[`docs/rfc/0001-maintainer-pr-triage-tooling.md`](docs/rfc/0001-maintainer-pr-triage-tooling.md).
The RFC is the _why_; this document is the _how_ — where things live, how
data flows, and which extension points exist.

## One library, many consumers

Everything in this repo orbits a single shared TypeScript module:

```
packages/checks/                  shared predicate library
├── src/types.ts                  PullRequest shape and the check IDs
├── src/predicates/*.ts           one predicate per check
├── src/policy.ts                 every fact and every rule of the checks
├── src/rules/*.ts                the rule form: policy, evaluator, startup check
├── src/graphql.ts                Octokit GraphQL data layer
└── src/cache.ts                  SQLite cache via node:sqlite (CLI use, see below)
```

Two kinds of consumer sit on top of it:

1. **GitHub Actions** — `pr-weekly-digest/`, later `pr-quota/`.
   Each is a self-contained subfolder with its own `action.yml` and a
   committed `dist/index.js` produced by `@vercel/ncc`. Triggered by repo
   events; writes back via the GitHub API (labels, comments).
2. **Local CLI** — `cli/`, exposed as `maintainer-tools triage`. Runs on a
   maintainer's laptop; reads the same library, scans configured repos via
   the SQLite cache, classifies each open PR into one of ten attention
   buckets, and writes a self-contained HTML triage report. Never touches
   the GitHub write API.

Both consumers share **one** TypeScript definition of every check predicate
("DCO missing", "merge conflict", "CI failing", …). That's the central
property of the architecture: a contributor-facing nudge and a
maintainer-facing triage bucket are computed from the same code path, so
they can't drift.

## Vocabulary of the rule form

The rule form in `src/rules/` states as data which facts of a pull request
lead to which output. This section defines each of its terms, and the code
and the comments in `src/rules/` use the terms with these meanings only. The
type that carries a term is named after it, and the comment on the type
repeats the definition.

- **Base fact** (`BaseFact`): a named boolean of one pull request whose value
  comes from a predicate.
- **Predicate** (`Predicate`): the function that reads a pull request and
  returns the value of one base fact. The predicates are the only code in a
  policy.
- **Derived fact** (`DerivedFact`): a named boolean of one pull request that
  rules decide from other facts. "Fact" alone means a base fact or a derived
  fact.
- **Output** (`Output`): a decision that the rules make about a pull request
  and that one tool acts on. When the output `triage_hidden` holds for a pull
  request, the triage CLI lists it in the Hidden bucket of the report. When
  `weekly_digest` holds, the `pr-weekly-digest` action has something to list
  in the comment that reminds the author of a quiet pull request. Rules
  decide an output, and no rule reads one. An output is not a fact, so a fact
  and an output may have the same name. The reconciler of RFC 0003 acts on
  the other outputs: `label:<name>` for each label that it owns, `comment`
  and `close`.
- **Label age**: a base fact that holds when a pull request has carried one
  of the labels of the reconciler, without a break, for a number of days.
  It is how a rule reads the age of a label that the reconciler applied.
  The fact keeps the number of days as `labelAgeDays`, a function of the
  ages of the run.
- **Notice form**: the only form of rule that may read a label age: a
  reason that has a fact beside the age that reads no label of the
  reconciler. `idle_expired` holds when
  `idle` holds and the `stale` label is old enough, so the deadline ends
  when the fact that put the label there stops holding.
- **Carried label**: a base fact that holds when a pull request carries one
  given label of the reconciler at the time of the run. `policy.labelCarried()`
  creates it for the output of the label. Only a reason for that label may
  read it, with a fact beside it that reads no label of the reconciler:
  `stale_kept_while_unsettled` holds
  when the PR is quiet, carries `stale`, and its mergeable state is unknown.
  Such a reason keeps a label while GitHub has not settled an input of it,
  and it never adds one.
- **Exclusive outputs**: two outputs that the policy declares never to hold
  for one pull request, such as `label:missing-issue` and
  `label:unapproved-issue`.
- **Rule** (`Rule`): one `.when()` or `.unless()` call, recorded as data. It
  names a list of facts, which are its **premises**, and one derived fact or
  output, which is its **conclusion** (`Conclusion`). `hidden.when(draft)`
  records the rule "if `draft` holds, `hidden` holds". No single rule decides
  its conclusion: the evaluator reads all the rules of one conclusion.
- **Reason** and **veto**: the two kinds of rule. A reason makes its
  conclusion hold, and a veto stops its conclusion from holding, whatever
  reasons hold. `.when(a, b)` declares a reason with the premises `a` and
  `b`, and `.unless(a)` declares a veto.
  Only a derived fact and an output have these two methods, and the function
  that records a rule is private to the policy, which passes it only to
  them. A rule therefore cannot decide a base fact or have a conclusion that
  the policy does not declare. The two methods accept facts only, so a rule
  cannot read an output.
- **Holds**: a base fact holds when its predicate returns true. A rule holds
  when all of its premises hold. A derived fact or an output holds when at
  least one of its reasons holds and none of its vetoes does.
- **Change source** (`ChangeSource`): who can change the value of a base
  fact: the author, a maintainer, or time.
- **Policy** (`Policy`): the container of the base facts, the derived facts,
  the outputs and the rules.
- **Rule set** (`RuleSet`): a policy that `loadRuleSet()` has loaded for
  evaluation.
- **Verdict** (`Verdict`): the result of a rule set for one pull request. It
  names the facts that hold (`factsThatHold`) and the outputs that hold
  (`outputsThatHold`), and it lists the rules that hold (`rulesThatHold`).
  `holds(fact)` returns whether one fact holds. It takes the fact object and
  not its name, so that a misspelled name does not compile.
  `reasons(conclusion)` and `vetoes(conclusion)` return the premise texts of
  the reasons and of the vetoes that held for the conclusion.
- **Supporting fact** (`supportingFacts()`): a base fact that makes an output
  hold, directly or through derived facts, by reasons that held.
  `supportingFacts()` returns the supporting facts that have a summary.
- **Violation** (`RuleSetViolation`): a defect that makes a rule set
  unusable. The kinds are a dependency cycle, a rule that reads an output,
  two exclusive outputs that both hold, an output that no person can clear,
  a plan that does not converge, and a rule that never holds. The startup
  check rejects a rule set that has one by throwing an
  `InvalidRuleSetError`, which lists the violations.
- **Rule that reads an output**: a rule that names a label age or a carried
  label outside the form of that fact. The startup check reports a veto
  that names one, and a reason that names one when every premise of the
  reason reads a label of the reconciler. It also reports a carried label
  on which an output other than its own label depends.
- **Plan that does not converge**: the outputs of the reconciler change
  when their own labels are applied. A run can stop after it changed the
  labels and before it closed the pull request, and the next run must
  derive the same plan. For every combination of base facts the startup
  check derives the plan. It then asks `planGivenLabels()` what the rules
  plan once the labels of that plan are on the pull request, and it rejects
  a combination for which the two plans differ. `planGivenLabels()`
  evaluates the rule set after it has set two kinds of base facts. A
  carried label is true when its label is among the labels that the caller
  passes as `carriedLabels`, and false otherwise. A label age takes the
  value that the caller returns for it. The check returns the value that
  the label age has in the combination when the first plan has a label
  whose age the fact measures, and false when the plan has none, because a
  label that is not on the pull request has no age. The JSON report of the
  `reconcile` command carries the base facts of every pull request, so that
  a program which compares the reports of shadow runs asks the same
  function what a run in write mode would have planned. A veto on
  `label:stale` that names a derived fact which holds once the PR carries
  `stale` is rejected here, because one run would add the label and the
  next would remove it. A veto that names the carried label itself is
  rejected before that, as a rule that reads an output. The check
  enumerates only the outputs that depend on a label
  age or on a carried label, and the labels that those facts read, because
  no other output can differ between the two plans.
- **Output that no person can clear**: an output that a person cannot stop
  from holding. The output holds for some values of the base facts that time
  changes, and with those values it holds whatever values the other base
  facts take. It is a violation. The startup check therefore rejects
  `triageHidden.when(monthOld, quiet)` when time is the change source of both
  facts, because once both hold, nothing that a person does stops the output
  from holding.

Base fact, derived fact, rule and output are concepts of Datalog, which calls
them extensional fact, intensional fact, rule and output relation. A policy
is a Datalog program without recursion. The other terms, predicate included,
are terms of this package.

## Predicate model

The checks are written in the rule form, with the terms of the section above.
The module of a check in `src/predicates/` exports the predicate of the check.
One file, `src/policy.ts`, declares every fact and every rule, so
that file alone says which facts of the checks hide a PR and which the digest
lists. It declares
the base fact that has the ID of each check, and then the rules of each
output:

```typescript
const mergeConflict = policy.baseFact('merge_conflict', mergeConflictPredicate, {
  changedBy: 'author',
});

policy.triageHidden.when(dcoMissing).when(mergeConflict);
```

The order of the rules of an output is visible in the reports. The triage
report gives the reasons for hiding, the digest prints its lines, and a
decision table lists its base facts, in the order of those rules.

- `policy.baseFact(name, predicate, { changedBy })` declares a base fact. The
  predicate is a pure function of the PR and the predicate context, which
  holds the injected clock and, when the consumer gathers them, the open PRs
  of the run. It returns
  the boolean, or an object with the boolean, the `summary` line that every
  surface prints verbatim, and the `details` paragraph that tells the
  author how to make the fact stop holding (`BaseFactValue`). `changedBy` is the change source of
  the fact.
- `policy.derivedFact(name)` declares a derived fact, which takes its rules
  from `.when()` and `.unless()`.
- `policy.triageHidden` is the Hidden bucket of the triage report, and
  `policy.weeklyDigest` is the digest comment. An output takes `.when()` and
  `.unless()` like a derived fact, and it cannot be passed to them.

- `policy.label(name)`, `policy.comment` and `policy.close` are the outputs
  of the reconciler. `policy.labelAge(name, { of, days })` declares a label
  age of the label outputs in `of`, where `days` reads the number of days
  from the setting `ages` of the run (see
  [Configuration](README.md#configuration) in the README), and
  `policy.exclusive(left, right)` declares two outputs exclusive.

Every statement records data and evaluates nothing. `policy.ts` loads the
policy as a rule set and exports the rule set and not the policy, so no other
module can add a fact or a rule. It checks the rule set
once when the package loads (`src/rules/startup-check.ts`): a violation
stops every consumer before it queries GitHub. `policy.ts` also stops every consumer when
a check ID in `CHECK_IDS` is not the name of a base fact. The decision tables in
[`docs/decision-tables/`](docs/decision-tables/README.md) are for a person, and no tool reads them. The test
`src/decision-tables.test.ts` generates them from the same rule set and fails
when a committed file differs, so a change of the rules shows as a diff of
the tables. `pnpm run decision-tables` in `packages/checks` runs that test in
the mode that writes the files.

`ruleSet.evaluate(pr, { now })` evaluates the rules for one PR and returns a
`Verdict`, which every consumer reads directly:

| Member                | Meaning                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| `factsThatHold`       | The names of the facts that hold                                        |
| `outputsThatHold`     | The names of the outputs that hold                                      |
| `rulesThatHold`       | The rules that hold                                                     |
| `holds(fact)`         | Whether one fact holds, asked with the fact object                      |
| `reasons(conclusion)` | The premise texts of the reasons that held for the conclusion           |
| `vetoes(conclusion)`  | The premise texts of the vetoes that held for the conclusion            |
| `summary(factName)`   | The `summary` of a base fact whose predicate returned one, or undefined |
| `details(factName)`   | The same for the `details`                                              |

A consumer passes the fact object to `holds()`
(`verdict.holds(mergeConflict)`) and prints the summary of the
fact. Code that handles every check in a loop takes the fact from
`CHECK_FACTS`, which holds the base fact of each check by check ID. To say why an output holds,
`supportingFacts(verdict, output)` returns the base facts that
make the output hold, directly or through a derived fact, and have a
summary: the triage report names them as the reasons of the Hidden bucket,
and the digest prints one line for each.

Three properties keep the checks trustworthy:

1. **Pure.** No I/O, no `new Date()` without an injected `now`, no logging.
   Side effects belong in the action subfolder that consumes the result.
2. **Idempotent inputs.** A predicate takes the _current_ state of a PR
   (not the event that just fired). Re-running on the same `PullRequest`
   always returns the same result. See "State-based, not event-reactive" in
   the RFC for why this matters.
3. **Surface-declarative.** A rule doesn't _do_ anything — it _declares_
   what should happen. The consumer interprets the declaration and decides
   whether to actually emit, given its own dry-run state, permission scope,
   and rate-limit budget.

The full set of checks: `dco_missing`, `ci_failing`, `merge_conflict`,
`over_quota`, `description_empty`, `no_linked_issue`,
`no_tests_for_code_change`, `unresolved_from_reviewer`,
`resolved_without_reply`. The triage report also reads the derived fact
`needs_issue`, which the predicates in `predicates/needs_issue.ts` and the
rules in `policy.ts` decide; it has no check ID, because only the base fact
of a check has one. The triage report also reads the base fact `is_duplicate` and the derived fact
`authors_turn`, which are not checks, because no action publishes them. To add a check, export its
predicate from a new file in `src/predicates/`, declare its base fact and its
rules in `src/policy.ts` with the ID of the check as the name of the fact, and add
its ID to `CHECK_IDS` in `types.ts`.

## Data flow

```
┌──────────────────┐
│ GitHub event /   │
│ CLI invocation   │
└────────┬─────────┘
         │
         ▼
┌──────────────────┐    ┌─────────────────┐
│ graphql.ts       │ ←→ │ cache.ts        │
│ fetchPullRequest │    │ (CLI only)      │
└────────┬─────────┘    └─────────────────┘
         │ PullRequest
         ▼
┌──────────────────┐
│ ruleSet.evaluate │   ← packages/checks/src/policy.ts
└────────┬─────────┘
         │ Verdict
         ▼
┌──────────────────┐
│ Consumer-specific│   ← pr-weekly-digest/src/index.ts (comment)
│ side effects     │     CLI (HTML report)
└──────────────────┘
```

`fetchPullRequest` runs **one** GraphQL query per PR that pulls every
field any current or planned predicate might need (commits, mergeable
state, status rollup, labels, author). A new predicate that needs a new
field updates this query and the `PullRequest` type — keeping the
fan-out cost constant regardless of how many predicates exist. A
connection that the predicates need in full is read to its last page: a PR
with more than 100 review threads, or with more than 100 check contexts on
its head commit, costs one more request for each further page of 100.

Each check context carries whether the rules of the base branch require it
for the PR. `ci_failing` holds when a required check fails, and
`label_only_failure` holds when every failing required check is a label
gate, so a failing optional job does not hide a PR. The triage report and
the weekly digest read these two facts.

The reconciler reads a different fact, `rollup_failing`, which holds when
the status rollup of the head commit is `FAILURE` or `ERROR`. It reads no
single check, so it also holds for a failing optional job. It is a fact of
its own because the list query returns the rollup state: a PR that the scan
serves from the cache has its current value, while the single checks of
that PR can be old (see "The cache"). The reconciler cannot tell a
failure of the label gate from another, so it ignores a failing rollup on a
PR without a `changelog:` label. The fact `has_changelog_label` reads the
labels of the PR for that.

A check that ran more than once on the head commit counts by its latest
run:

- Check runs of one name are one check, and the run that started last
  decides. Two runs that started at the same time are ordered by the number
  that GitHub gives a check run.
- Same-named jobs of two workflows count as one check. A renamed workflow
  leaves the failed run of its old name on the commit, and keeping the two
  apart would keep such a PR failing.
- A check run and a commit status of one name are two checks, because
  GitHub requires both.
- A run without a start time is kept beside the other runs of its name, so
  its failure counts. Two statuses of one name and one time are both kept.

GitHub shows the rules of a branch to an administrator only, so a
repository counts as having required checks when a context of one of the
PRs in `openPullRequests` is marked required. In such a repository a PR on
which no required check has reported is not failing, because its required
checks have not run. Both facts read the status rollup, which covers every
check, in two cases: neither the PR itself nor a PR of its repository in
`openPullRequests` has a required context, or the contexts of the PR carry
no `isRequired` because a snapshot file was saved without it. A consumer
that evaluates a PR without `openPullRequests`, as `pr-weekly-digest` does,
therefore reads the rollup only for a PR that has no required context of
its own. The rules belong to the base branch, and a PR does not carry its
base branch, so a PR against a branch without rules is treated like one
against a branch that has them.

## The cache

`packages/checks/src/cache.ts` is a **persistent** SQLite cache that lives
on a maintainer's laptop, not per-run scratch space and not anything the
actions touch. The key is `(owner, repo, number)`; the freshness column is
`updated_at` (ISO 8601 from GitHub).

Workflow when the CLI runs:

1. Cheap "list PRs for repo" query returns `{ number, updated_at }` pairs.
2. For each pair, look up the cached row.
3. If cached `updated_at` matches → return cached `PullRequest` blob.
4. Otherwise → fire the expensive per-PR query and overwrite the cache.

The list query also returns the head SHA, the state of the status rollup
and the linked issues of each PR, and step 3 compares them too. A cached PR
whose rollup is `SUCCESS`, or whose head commit has no rollup, is served
for as long as the four match, because a check that fails or starts
changes the rollup state.

Under any other rollup state a check can conclude, fail or run again while
the state stays the same, and `ci_failing` and `label_only_failure` read
the single checks. A consumer that reads them sets `needsCurrentChecks` of
the scan, and a cached PR with such a rollup is then served for 30 minutes
only. The cost is one request for each of those PRs in every run that
starts more than 30 minutes after the previous one: a daily
`maintainer-tools triage` run fetches again every PR whose rollup is not
green, and only the PRs with a green rollup or without CI cost nothing
while they do not move.

The `triage` command turns the option on. The `reconcile` command turns it
off, because no rule of the reconciler reads the single checks and the
action runs on every event. That has two costs. A PR that `reconcile`
serves from the cache can carry checks that are older than 30 minutes,
while its rollup state is the current one, and a snapshot that
`reconcile --save-snapshot` writes carries those checks, so
`triage --snapshot` of such a file can decide `ci_failing` from checks of
any age. The fetch that the bound forces also refreshes every other field
of the PR that the list query does not return, and a PR whose rollup is
not green keeps the cached value of those fields for as long as
`reconcile` serves it.

The list query also returns the mergeable state of each PR, which step 3
does not compare. The state changes when the base branch advances, for
every open PR at once and without a change of `updated_at`, so a comparison
would fetch every PR again after each merge. A cached PR is served with the
state of the list query instead.

The linked issues of step 3 are the closing issue references, which the
list query returns, followed by the issues that the description names in a
part-of reference, such as `Part of #123`. A part-of reference is text, so
the list query also returns the description of every open PR, and
`listOpenPRs()` fetches the issues of the references by number, 50 in a
request. It fetches each distinct reference once, so a repository costs
`ceil(U / 50)` requests more. `U` counts the distinct references to an
issue of the organization that the PR of the reference does not close, at
most 20 a description. A description with only `Part of other/repo#2`, or
with `Part of #1` beside `Fixes #1`, costs no request.
`fetchPullRequest()` makes one more request when the description of its PR
has a reference that counts.
Nothing saves the requests of `listOpenPRs()`: they recur on every run,
also when the scan serves every PR from the cache. Both functions attach
the issues to the linked issues of the PR, so step 3 compares them as it
compares a closing issue reference, and the scan fetches the PR again when
a maintainer labels such an issue.

The cache holds no state of a PR that GitHub does not also report. An
entry is a copy of an answer of GitHub, and the scan serves it only while
the list query shows the same values for the fields of step 3. Whenever the
list query and the full query agree, a scan over a full cache and a scan
over an empty one return the same values of those fields and of the
mergeable state. The two scans can differ in three things: the single
checks under an unchanged rollup and the other fields that the list query
does not return, both as described above, and every field whose value
changes between the list query and the full query, the mergeable state and
the rollup included. For example, the list query reports a rollup of
`FAILURE`, the checks start again, and the full query reports `PENDING`.
The scan over a full cache, whose entry matches the list query, serves that
entry with `FAILURE`, and the scan over an empty one fetches the PR and
returns `PENDING`. An answer that GitHub has not settled is passed on as it
is: a mergeable state of `UNKNOWN` while GitHub computes it, and a rollup
of `PENDING` while checks run. The scan does not replace either with an
earlier answer.

### Who uses what

| Consumer                      | Where it runs                      | Uses the cache? |
| ----------------------------- | ---------------------------------- | --------------- |
| `pr-quota` action (P6)        | GitHub-hosted runner, per PR event | No              |
| `pr-weekly-digest` action     | GitHub-hosted runner, daily cron   | No              |
| `maintainer-tools triage` CLI | Maintainer's laptop, on demand     | Yes             |
| `pr-lifecycle` action         | GitHub-hosted runner, every event  | Yes             |

Two reasons the first two do not use it. (a) Ephemeral filesystem: GitHub-hosted
runners are wiped after every job, so a SQLite file would never survive to
the next invocation without `actions/cache`. (b) Wrong access pattern: each
action fires on one PR and exits — cache hit rate is approximately zero. The
cache's value comes from amortizing "fetch 250 PRs across 5 repos" down to
"fetch the 3 that moved overnight," which is a CLI scenario.

The `pr-lifecycle` action has the access pattern of the CLI: every
run covers all open PRs of the repository, and few of them changed since
the previous run. It keeps the SQLite file between runs as a workflow
artifact. Each run uploads the file, and the next run downloads it from the
previous run of the same workflow. An artifact is used and not
`actions/cache` because any workflow of the default branch can save a cache
entry, while an artifact belongs to the run that uploaded it.

The cache is backed by Node's built-in `node:sqlite` module (added in
22.5.0, stable in recent releases). No native compilation, no install
scripts, no platform-specific binaries. Repo engines requirement is
`>=22.5.0` for that reason. `pr-weekly-digest` declares the `node20`
runtime, which lacks the module. To keep the cache out of its ncc bundle,
the cache is exposed via a **subpath** import
(`@jaegertracing/maintainer-tools-checks/cache`) rather than from the
main barrel. `pr-lifecycle` is a composite action that sets up
Node.js 24 and runs its bundle with it.

## Actions: layout and bundling

Each top-level `<tool>/` folder is one GitHub Action:

```
pr-weekly-digest/
├── action.yml          declares inputs, the `node20` runtime, and `dist/index.js`
├── src/index.ts        thin glue: parse inputs, list the PRs, evaluate the rules, publish the comment
├── dist/index.js       COMMITTED — @vercel/ncc bundle of src + deps
└── tsconfig.json
```

The `dist/index.js` file is committed. That's how GitHub JS actions ship:
the workflow `uses: jaegertracing/maintainer-tools/pr-weekly-digest@<sha>` clones
the action subfolder at that ref and runs `dist/index.js` directly — no
`make install`, no build step on the consumer side. The `lint-build` CI
job rebuilds and fails on `git diff --quiet pr-weekly-digest/dist`, which is what
guarantees the committed bundle matches its source.

An action subfolder is intentionally a _thin_ layer:

- Parse `with:` inputs via `@actions/core`.
- Resolve the PR reference from the event payload (`pull_request`,
  `issue_comment` on a PR, …).
- Call `fetchPullRequest` from the shared library.
- Call `ruleSet.evaluate(pr, { now })` from the shared library.
- Read the facts of the verdict and dispatch to the appropriate surface
  (label, comment).

The bulk of the work — fetching, predicate evaluation, summary text —
lives in `packages/checks`. The action is just plumbing.

### The `pr-lifecycle` action

The action is the `reconcile` command of `cli/` with the repository of the
workflow as its only repo. It writes the config of that command from its
inputs, so the action and the CLI share the gathering, the cache, the plan
and the write path. Its committed bundle therefore holds the code of the
CLI and of `packages/checks`. The action is composite and not a JavaScript
action because the steps that restore and save the cache call the `gh` CLI
and `actions/upload-artifact`. One more step uploads the JSON report of the
run as an artifact, so that the plans of many runs can be compared.

The workflow that a repository copies to use the action is the one that
this repository runs.

### Why per-tool subfolders, not one mega-action

Two reasons. (a) Independent release cadence: `pr-weekly-digest` and
`pr-quota` can hit v1.x at different times. (b) Independent
permission scope in consuming workflows: `pr-quota` needs label-write
and comment-write; `pr-weekly-digest` only needs comment-write. Granting
the union of permissions to one mega-action would be a regression on
least-privilege.

## State-based, not event-reactive

The two scripts being migrated (`waiting-for-author.js`,
`pr-quota-manager.js`) react to "what just happened" — they fire on
`synchronize` or `issue_comment: created` and decide based on the event.
That model is fragile against out-of-order events and missed webhooks.

The replacement is **state-based**: an action triggered by _any_
relevant event re-evaluates the PR's current state from scratch via
`fetchPullRequest`, runs the predicates, and writes the result. The
event payload is used only to pick _which_ PR to look at. Missed events
self-heal on the next trigger; double-fires are idempotent.

## Surfaces

Two output surfaces. No fact is published as a check run, because no fact
of a lifecycle policy blocks a merge (RFC 0003).

1. **Labels** — state. `waiting-for-author`, `awaiting-maintainer-input`,
   `pr-quota-reached`. Searchable, filterable. Currently read-only; the
   reconciler of RFC 0003 writes them once it has a write path.
2. **Comments** — rare. Weekly digest, slash-command acks, `over_quota`'s
   one-shot explanation. Every bot comment ends with an HTML-comment
   footer the bot uses to find and **edit in place** rather than reposting.

The mapping from a fact to a surface is fixed by the rules, not the
consumer. `packages/checks/src/policy.ts` declares `policy.weeklyDigest.when(fact)` for a check
that appears in the digest; no check calls into the digest writer.

### Comment publisher decision table

The publisher (`packages/checks/src/comments/publisher.ts`) looks up
prior bot comments on the PR by `(kind, scope)` and decides what to do
based on the body's SHA. For a `weekly_digest` comment with
`scope=week=YYYY-Www`:

| prior? | same week? | same sha? | action                                                 |
| ------ | ---------- | --------- | ------------------------------------------------------ |
| no     | —          | —         | **POST** (first time this PR)                          |
| yes    | yes        | yes       | **SKIP** (re-run, body unchanged)                      |
| yes    | yes        | no        | **PATCH** (edit in place; body changed)                |
| yes    | no (older) | —         | **POST** new + optionally minimize older as `OUTDATED` |

For one-shot kinds (`quota_blocked`, `slash_ack`) the caller passes a
scope that doesn't roll over, so the bottom row doesn't occur — the
publisher just does POST / PATCH / SKIP.

## Caching, retries, and rate limits (status)

- Cache: **implemented**, CLI-only.
- Per-PR retries on transient GraphQL failures: **not yet** — relying on
  Octokit's defaults. Likely needed before P5 cutover.
- Secondary-rate-limit handling: **not yet**. Will batch using `node-octokit`
  throttling plugin once we have a multi-PR consumer (CLI).

## Triage CLI: gathering and deciding

A triage run is two layers with one data structure between them:

```
GitHub, cache, clock ──▶ gatherSnapshot() ──▶ TriageSnapshot ──▶ classifySnapshot() ──▶ renderers
                         cli/src/snapshot.ts                      cli/src/triage-policy.ts
```

- **Gathering** is the only layer that talks to GitHub, uses the SQLite
  cache or reads the clock. `gatherSnapshot()` returns a `TriageSnapshot`:
  the open PRs as fetched, the merged-PR counts of the authors that can
  exceed a quota, the permission of each collaborator, the viewer, and the
  time of the run.
  A PR carries the issues that GitHub closes when it is merged and the
  issues of its part-of references, as `linkedIssues`, each with its
  state, labels, title and author. A PR also
  carries the text of each comment that
  `packages/checks/src/policy-comments.ts` recognizes as a policy comment
  or that the bot of GitHub Actions posted, and the GitHub account of the
  author of each commit. For the reconciler of RFC 0003 a PR also carries
  `labelEvents`, the times at which a label was added or removed, and the
  node ID and the minimized state of each comment.
  The lifecycle policies of RFC 0003 read the linked issues and the
  collaborators, and the turn policy leaves a policy comment out of the
  activity on a PR. The issue column and the `ISSUE-COLLISION`,
  `SELF-FILED` and `ISSUE-CLOSED` flags of the triage report read the
  linked issues too.
- **Deciding** is `classifySnapshot()`, a function of the snapshot and the
  config. It classifies every PR. It
  passes the open PRs of the snapshot and the merged-PR counts to the rules
  as `openPullRequests` of the predicate context, because the quota of an
  author and the duplicates of an issue are properties of the set and not of
  one PR.

`cli/src/quota.ts` gathers the merged-PR counts with `fetchMergedCounts()`,
and the `over_quota` check decides the quota from them in
`packages/checks/src/quota.ts`. A consumer that does not gather the open PRs
as a set, such as the weekly digest, evaluates a PR without
`openPullRequests`, so for it `over_quota` and `is_duplicate` never hold, and `authors_turn` holds only for an unanswered review thread and for a conflict. The `over_quota` check does not
read the `pr-quota-reached` label, because the label is the output of a
separate evaluation of the quota policy by the pr-quota-manager workflow.

### Comparing two versions of the classifier

`triage --save-snapshot <file>` writes the snapshot, and
`triage --snapshot <file>` skips the gathering and decides from the file. A
change that must not alter the report is therefore checked against real data:
one run saves its snapshot, and each version of the code classifies that file
and writes the JSON report:

```bash
make triage ARGS="--save-snapshot /tmp/snapshot.json"
make triage ARGS="--snapshot /tmp/snapshot.json --format json --output /tmp/before.json"
# switch to the changed code
make triage ARGS="--snapshot /tmp/snapshot.json --format json --output /tmp/after.json"
diff /tmp/before.json /tmp/after.json
```

The JSON report holds, for each repository, the number of every PR with what
was decided for it: its bucket, its reasons, its flags, its facets, its
Copilot verdict and the result of each predicate. The fetched PR is not in
the report, because it is in the snapshot. Repositories, PRs and object keys
are sorted, and the report carries no time of the run, so an empty `diff`
means that both versions classified every PR the same way. Both runs must use
the same config, because the maintainers, the priority authors and the
CODEOWNERS paths are inputs of the classification. A run with `--snapshot`
needs no token and no cache, and it rejects the flags that control the
gathering, such as `--limit` and `--pr`.

## Triage CLI: bucket classifier

`cli/src/buckets.ts` is a pure function that lands every open PR in
exactly one of ten priority-ordered buckets:

1. **priority-authors** — author is another user in the configured `maintainers`,
   `interns`, or `priorityAuthors` list. Actionable PRs remain in this bucket
   throughout review.
2. **review-requested-on-you** — viewer in `reviewRequests`. The request
   overrides every hide rule. This signal is disabled entirely when
   `TriageConfig.ignoreReviewRequestedOnYou` is `true` (GitHub review
   requests carry no trust signal — anyone, including the PR author, can
   send one).
3. **changes-requested-revised** — viewer requested changes, and the author
   has pushed or commented since.
4. **youre-the-bottleneck** — viewer has reviewed previously, author has
   pushed or commented since.
5. **copilot-recommends-approval** — the latest Copilot review is of the
   head commit and its verdict is "Approval recommended".
6. **first-timer-awaiting** — `authorAssociation` is `FIRST_TIME_*`, no
   maintainer activity yet.
7. **codeowners-hits** — PR files match the viewer's configured CODEOWNERS
   globs for the repo.
8. **fyi** — catch-all for open PRs with no stronger signal.
9. **dependency-bots** — author is `dependabot[bot]` / `renovate[bot]` /
   `renovate-bot[bot]`.
10. **hidden** — drafts, bot-authored, or anything with
    a base fact that makes the `triage_hidden` output hold and has a summary.
    Rendered as its own collapsed section with a `reason` column, not merely
    counted.

Hide rules run before bucket assignment. The lone exception is
`review-requested-on-you`: an explicit review request overrides hide rules
because GitHub's request is treated as a deliberate signal. A priority-author
PR with a review request remains in `priority-authors`. When
`ignoreReviewRequestedOnYou` is set, the override and the review-request
bucket are switched off, so hide rules apply unconditionally.

The renderer (`cli/src/render/html.ts`) consumes the classified list
as-is. The HTML output is self-contained (inline CSS, no external assets),
organized repo → bucket, with high-signal buckets expanded and low-signal
collapsed.

## Reconciler: plan and difference

The reconciler of RFC 0003 replaces the lifecycle actions of the Jaeger
repositories with one loop: observe the open PRs, derive what each should
look like, compare, and apply the difference. A run changes GitHub only
with `reconcile --write`.

- **Observe** is the gathering of the triage CLI. `gatherSnapshot()`
  returns the same `TriageSnapshot`, and `reconcile --snapshot` decides
  from a saved one.
- **Derive.** `planOf()` in `packages/checks/src/reconciler/plan.ts` reads
  the verdict of a PR and returns its `Plan`: the labels of the reconciler
  that the PR should carry, the text of the comment, and whether the PR is
  closed. The comment lists the `details` of the base facts that make the
  output `comment` hold.
- **Compare.** `changesOf()` in `reconciler/difference.ts` subtracts the
  state of the PR from its plan and returns the changes in the order in
  which a run in write mode would make them: labels added, labels removed,
  the comment, the closing. `reconcile()` in `reconciler/reconcile.ts` does
  both steps for every open PR.
- **Resolved comment.** When the plan has no comment, `changesOf()` posts
  the comment that nothing blocks the PR, with two exceptions. When
  `author_owes_push` holds, which the `Plan` carries as `authorOwesPush`,
  it posts nothing and minimizes the comments of the reconciler, whatever
  the last notice reported. Otherwise, when `resolved_comment_withheld`
  holds, it makes no change to the comments. The fact holds for an
  unsettled input, as the next item describes, and for a PR of a
  dependency bot, which gets no new comment of the reconciler in any run.
- **Unsettled input.** GitHub has not settled an input of the run while
  the mergeable state is `UNKNOWN`, for which the base fact
  `mergeable_unknown` holds, or the rollup is `PENDING`, for which
  `rollup_pending` holds. A rollup of `EXPECTED` does not count, because
  it can last for days, and a `stale` label that was kept for that time
  would be old enough to close the PR. Two rules of `policy.ts` keep a label
  in a run with an unsettled input. A quiet PR that carries `stale` keeps it while
  `mergeable_unknown` or `rollup_pending` holds, unless it carries
  `do-not-expire`. A PR that carries `waiting-for-author` keeps it while
  `mergeable_unknown` holds. The carried labels `stale_label` and
  `waiting_for_author_label` say that the PR carries the label. The derived
  fact `resolved_comment_withheld` holds while one of the two rules keeps a
  label or `rollup_pending` holds. The `Plan` carries it as
  `isResolvedCommentWithheld`, and `changesOf()` then makes no change to
  the comments when the plan has no comment and `author_owes_push` does not
  hold. The comment that nothing blocks the PR waits for a run in which
  GitHub has settled the input. The JSON report has no field for
  `isResolvedCommentWithheld`.
- **Apply.** `applyChanges()` in `reconciler/apply.ts` makes the changes
  through a `ChangeWriter`, one PR after the other, with a pause after each
  change. A change that GitHub refuses ends the run, and the next run
  observes what was made and makes the rest. A run makes at most
  `MAX_CHANGES_PER_RUN` changes and postpones the PRs that do not fit. It
  changes no PR that was closed or merged after it observed the PR.
  `createChangeWriter()`
  in `reconciler/graphql-writer.ts` is the writer over GraphQL. It sends
  each mutation once, because a comment that is created twice notifies
  the author twice.

A change to the comment is one of three. A new comment is posted when the
author was not told about a reason, when the PR is closed, and when nothing
blocks the PR any more, and the older policy comments of the bot of GitHub
Actions are then minimized. The existing comment is edited when the author knows every
reason and only the text differs. The author counts as told about a label
when a policy comment is newer than the label, which is why a PR carries
its label events. `policy-comments.ts` recognizes a policy comment: one
with the marker of the reconciler, one with the marker of a replaced
action, or a comment of the bot of GitHub Actions with a phrase of the
quota workflow or of `actions/stale`.

`cli/src/reconcile.ts` is the `reconcile` command, and
`cli/src/render/reconcile-html.ts` and `cli/src/render/reconcile.ts` write
its reports.

`cli/src/plan-history.ts` is the `plan-history` command. It reads the JSON
reports of many runs as `ReconcileReportEntry` values, the type that
`render/reconcile.ts` writes them from. For each run of a PR it calls
`planGivenLabels()` with the base facts of the report and the labels of
the plan of the run before, so the plans of a run in write mode come from the rule
set and the command holds no rule and no label name. `findingsOf()`
derives the findings of one PR from those plans as data, and it takes the
rule set as an argument. `cli/src/render/plan-history.ts` turns the
findings into the sentences of the Markdown report.

## Repository conventions

- ES modules everywhere (`"type": "module"`, NodeNext resolution). Relative
  imports must use `.js` extensions — that's TypeScript's NodeNext
  requirement for emitting a Node-compatible ES module.
- Strict TypeScript, including `noUncheckedIndexedAccess`. Index access
  on arrays/objects is `T | undefined`; consumers must narrow.
- One Prettier config, applied repo-wide; long-form docs (`docs/`,
  RFC) are exempted via `.prettierignore` to avoid noisy churn.
- DCO sign-off is mandatory on every commit (`git commit -s`).

## Extension points

| Want to…                | Touch…                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a new check         | New predicate file in `packages/checks/src/predicates/`, its fact and rules in `packages/checks/src/policy.ts`, its ID in `CHECK_IDS` in `types.ts` |
| Expose a new PR field   | Extend `PullRequest` in `types.ts` + the GraphQL query in `graphql.ts`                                                                              |
| Add a new action        | New top-level `<tool>/` subfolder following `pr-weekly-digest/`'s layout                                                                            |
| Change a surface        | Which facts lead to it: the rules in `packages/checks/src/policy.ts`. How it is written: each action's `src/index.ts`                               |
| Add a new event trigger | Update `resolvePrRef()` in the relevant action; document in `action.yml`                                                                            |
| Add/rebalance a bucket  | `cli/src/buckets.ts` — adjust `BUCKET_ORDER` and the branches in `classify()`                                                                       |
| Adjust HTML look        | `cli/src/render/html.ts` — CSS is inlined at the bottom of the file                                                                                 |

## See also

- [`docs/rfc/0001-maintainer-pr-triage-tooling.md`](docs/rfc/0001-maintainer-pr-triage-tooling.md) — full design rationale, predicate table, implementation phases.
- [`AGENTS.md`](AGENTS.md) — contributor and AI-agent instructions: build/lint commands, commit conventions, DCO sign-off requirement.
