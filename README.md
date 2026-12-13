# Maintainer PR Triage and Nudge Tooling

A set of small tools that answer the questions a maintainer actually has
about their open PRs:

- _Whose PRs am I currently blocking?_
- _Which contributors need a nudge to keep moving?_
- _Which mechanical problems (missing DCO, red CI, merge conflict, …) should
  the contributor see without me flagging by hand?_

Everything here builds on one shared library of PR-state **predicates** so
the triage report and the bot nudges agree on what "stuck" means. The
predicates are pure functions of a PR's current GraphQL state — no
event-reactive logic, no surprises on re-runs.

## What's shipped

| Component                                                        | Lives in            | Who runs it                                               | Output                                                                                      |
| ---------------------------------------------------------------- | ------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **[Triage report (CLI)](#triage-report-cli)**                    | `cli/`              | A maintainer, locally on demand                           | Self-contained HTML file grouping open PRs by attention category                            |
| **[Reconciler shadow run (CLI)](#reconciler-shadow-run-cli)**    | `cli/`              | A maintainer, locally on demand                           | Report of the labels, comments and closings that the lifecycle reconciler would apply       |
| **[`pr-lifecycle` action](#pr-lifecycle-github-action)**         | `pr-lifecycle/`     | GitHub Actions, on PR, issue and comment events and daily | The same report in the job summary, and in write mode the changes themselves                |
| **[`pr-weekly-digest` action](#pr-weekly-digest-github-action)** | `pr-weekly-digest/` | GitHub Actions, daily cron                                | One PR comment per `waiting-for-author` PR per ISO week, edited in place when state changes |

All of them read the facts of the same [predicate catalog](#predicate-catalog).

---

## Triage report (CLI)

A maintainer-local command that scans the GitHub repos you configure,
classifies every open PR into one of several attention buckets, and writes a
self-contained HTML file you double-click open.

Never writes anything back to GitHub.

### Quickstart

Enable pnpm with `corepack enable pnpm`. Corepack downloads and runs the
version pinned in the `packageManager` field in `package.json`.

```bash
git clone https://github.com/jaegertracing/maintainer-tools
cd maintainer-tools
make install
```

No build step — the CLI runs straight from TypeScript source via
[`tsx`](https://github.com/privatenumber/tsx). Edits to the CLI or the
shared library take effect on the next `make triage`.

Make a config file at `~/.config/maintainer-tools/config.json`:

```json
{
  "repos": ["jaegertracing/jaeger", "jaegertracing/jaeger-ui"],
  "maintainers": ["yurishkuro", "albertteoh", "..."],
  "interns": [],
  "codeowners": {
    "jaegertracing/jaeger": ["cmd/jaeger/**", "internal/**"]
  },
  "priorityLabels": ["priority:high", "priority:medium", "priority:low"]
}
```

(`viewer` is omitted above — see the schema table below; the CLI fetches it via GraphQL when unset.)

Authenticate `gh` (or set `$GH_TOKEN` / `$GITHUB_TOKEN`):

```bash
gh auth login
```

Then run:

```bash
make triage
# → writes ./triage.html (and logs progress to the terminal)
open triage.html
```

### Configuration

The CLI looks for a JSON config in this order:

1. `--config <path>` on the command line.
2. `./.maintainer-tools.json` in the current directory.
3. `~/.config/maintainer-tools/config.json` (respects `$XDG_CONFIG_HOME`).

If none of these exist and the command is run in a terminal, it offers to
copy a sample config (generic or Jaeger org) to
`~/.config/maintainer-tools/config.json`, then exits so you can edit it
before rerunning. In a non-interactive context (CI, a script), it exits
immediately with an error listing the paths it checked.

Schema:

| Field                        | Type                  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repos`                      | `string[]` (required) | Repos to scan, `"owner/name"` form.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `viewer`                     | `string`              | Your GitHub login. If omitted, the CLI fetches it via the `viewer` GraphQL query.                                                                                                                                                                                                                                                                                                                                                              |
| `maintainers`                | `string[]`            | Logins whose actionable PRs surface in the highest-priority author bucket for every viewer except the PR author, and whose PRs are quota-exempt. Their review or comment activity also counts as "a maintainer has engaged" for the "awaiting first response" bucket.                                                                                                                                                                          |
| `interns`                    | `string[]`            | Logins whose actionable PRs surface in the highest-priority author bucket for every viewer except the PR author, and whose PRs are quota-exempt. Unlike `maintainers`, intern activity on other PRs does NOT count as a maintainer response — put reviewer logins in `maintainers`, not here.                                                                                                                                                  |
| `priorityAuthors`            | `string[]`            | Additional logins whose actionable PRs surface in the **Priority authors** bucket and whose PRs are quota-exempt. Their activity does not count as a maintainer response on other PRs.                                                                                                                                                                                                                                                         |
| `codeowners`                 | `{[repo]: string[]}`  | Per-repo path globs you co-own; PRs touching matching files appear in the CODEOWNERS-hits bucket. Glob syntax: `*` (one segment), `**` (any depth).                                                                                                                                                                                                                                                                                            |
| `cachePath`                  | `string`              | Override the on-disk SQLite cache path. Default: `$XDG_CACHE_HOME/maintainer-tools/pr-cache.sqlite`.                                                                                                                                                                                                                                                                                                                                           |
| `priorityLabels`             | `string[]`            | Ordered list of GitHub labels used as priority tiers, highest to lowest (e.g. `["priority:high", "priority:medium", "priority:low"]`). When non-empty, the report adds a **priority grouping level** between repo and bucket: each PR is placed in the first matching tier; PRs carrying none of the listed labels fall into a separate **(no priority)** group rendered last. When omitted or empty, the report renders the flat bucket view. |
| `ignoreReviewRequestedOnYou` | `boolean`             | Default `false`. Set `true` to disable the **Review requested on you** bucket — GitHub review requests can be sent by anyone (including the PR author), not just maintainers, so the signal is easy to game. When `true`, PRs with an outstanding request on you fall through to normal classification (and hide rules apply normally — no more override).                                                                                     |
| `ages`                       | `{[age]: number}`     | The ages, in whole days, at which the policies act. `idleNoticeDays` (default 14): a PR whose author owes a reply, to a maintainer or in a review thread, or owes a push, for a red CI or a conflict, or that has no approved issue, is idle when no person has acted on it for this long. `idleCloseDays` (default 7): an idle PR is closed this long after it got `stale`. An age that is left out has its default.                          |

Starter files: [`cli/config.example.json`](cli/config.example.json) (generic template) and [`cli/config.example.jaeger.json`](cli/config.example.jaeger.json) (Jaeger org).

For the available command-line flags, run:

```bash
make triage ARGS=--help
```

Token resolution (in order): `$GH_TOKEN`, `$GITHUB_TOKEN`, `gh auth token`.

### What the report looks like

Each repo gets its own block. Within a repo, PRs are split into
priority-ordered buckets. High-signal buckets are expanded by default,
low-signal ones collapsed.

When `priorityLabels` is configured, an additional grouping level sits between
the repo header and the bucket sections. PRs are grouped by priority tier
first (in the order the labels appear in the config), then further split into
the usual buckets within each tier. PRs that carry none of the configured
labels are collected under **(no priority)** and rendered last, visually
de-emphasized. This lets maintainers focus on high-priority work while still
seeing the full picture in a single report.

| Bucket                                              | What it means                                                                                                                                                                                                                                                          | Default state |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Priority authors**                                | Author is another configured maintainer, intern, or priority author. Actionable PRs remain in this highest-priority bucket throughout review.                                                                                                                          | Expanded      |
| **Review requested on you**                         | Someone added you to the Reviewers field.                                                                                                                                                                                                                              | Expanded      |
| **You requested changes; author has revised**       | You requested changes, and the author has pushed or commented since.                                                                                                                                                                                                   | Expanded      |
| **You're the bottleneck**                           | You've reviewed this PR before; the author has acted since (commit pushed or commented).                                                                                                                                                                               | Expanded      |
| **Copilot recommends approval**                     | The latest GitHub Copilot review is of the head commit and its verdict is "Approval recommended", and no check hides the PR.                                                                                                                                           | Expanded      |
| **First-time contributors awaiting first response** | Author's `authorAssociation` is `FIRST_TIME_*`; no maintainer has engaged yet.                                                                                                                                                                                         | Expanded      |
| **CODEOWNERS hits**                                 | PR touches files matching your configured codeowner globs.                                                                                                                                                                                                             | Collapsed     |
| **FYI**                                             | Catch-all for everything else open.                                                                                                                                                                                                                                    | Collapsed     |
| **Dependency bots**                                 | Author is `dependabot`, `renovate`, or `renovate-bot`. Always lands here, even draft/CI-red/conflicted — Renovate and Dependabot manage their own PRs.                                                                                                                 | Collapsed     |
| **Hidden**                                          | Not actionable until the contributor moves. Drafts, non-dependency bots, and any PR a predicate marked as hide-from-triage (DCO missing, CI red, merge conflict, quota-exceeded, empty description, missing issue, duplicate). Shown collapsed with a `reason` column. | Collapsed     |

An explicit review request on you **overrides** every hide rule and the
Dependency bots bucket alike — if a maintainer tagged you, you'll see the
PR even if it has merge conflicts, or is from Renovate or Dependabot.
Set `ignoreReviewRequestedOnYou: true` to turn this bucket off entirely (see
the schema table above); PRs with an outstanding request on you then get
classified normally instead of jumping the queue.

Each bucket's report section also carries a one-line description of what it
means, rendered under the header — so the report is self-explanatory without
needing this table.

Each row also carries inline **flags** when relevant:

| Flag                       | Meaning                                                                      |
| -------------------------- | ---------------------------------------------------------------------------- |
| `BLOCKER`                  | PR labelled `release-blocker` / `blocker`.                                   |
| `QUESTION`                 | PR labelled `awaiting-maintainer-input`.                                     |
| `MERGE-CONFLICT`           | `mergeable === CONFLICTING`.                                                 |
| `NO-APPROVED-ISSUE`        | The PR needs an issue under the [linked-issue policy](#linked-issue-policy). |
| `NO-TESTS`                 | Source files changed but no test files touched.                              |
| `UNRESOLVED-FROM-REVIEWER` | Unresolved review thread with new commits since the last reviewer comment.   |
| `RESOLVED-W/O-REPLY: N`    | Author resolved `N` threads without replying to the reviewer.                |
| `DRAFT`                    | PR is a draft.                                                               |
| `BOT-AUTHORED`             | Bot author.                                                                  |

When GitHub Copilot has reviewed the PR, the row also shows its verdict as a
chip linking to the review: a traffic light and the finding counts by
severity, e.g. `🟢 1M 2L` for "approval recommended, one medium and two low
findings". Hover the chip for the full wording.

### Table view

The **Table** button in the report header switches to a flat table of every
PR, hidden ones included, one row per PR. Alongside the bucket, each row
carries the signals the classifier weighed as separate columns (priority
author, review requested on you, first-timer, CODEOWNERS hit, dependency bot,
maintainer engaged) plus every reason that would hide it, so a PR from a
priority author that is hidden for a missing DCO sign-off is one filter away.

- **Sort**: click a header to sort, shift-click another to make it the
  primary key with the previous keys as tiebreakers. The Sort panel lists the
  active keys as chips, primary first; drag them to change priority, click
  one to flip its direction, or remove it with `×`.
- **Filter**: type in the box under a header. Enumerated and list-valued
  columns (author, flags, labels, ...) autocomplete from the values in
  the visible rows; numeric columns accept `>= 5`-style expressions. Active
  filters appear as chips in the Filters panel with a **Clear all** button.
  The bucket dropdown supports multiple selections.
- **Summary totals**: click a number in the summary's total column to show
  that bucket across all repositories. The subtotal selects the buckets that
  need triage; the overall total clears filters to show every PR.

The table is rendered with [Tabulator](https://tabulator.info), inlined into
the file, so the report remains a single self-contained HTML file.

### How fresh the data is

The CLI keeps an on-disk SQLite cache keyed on `(owner, repo, number,
updatedAt, headSha, headRollup, linkedIssues)`. A PR is re-fetched if any of
those changed — that includes CI status flipping on the head commit and a
linked issue being closed or relabelled, even when GitHub doesn't bump
`updatedAt`. A check can conclude or run again while the rollup state stays
the same, unless that state is `SUCCESS`. A PR that was cached with any
other rollup state is therefore re-fetched once the entry is 30 minutes
old. Only `triage` re-fetches for that reason: `reconcile` shares the cache
and reads no single check, so it serves such an entry while the rollup
state is the same. A snapshot that `reconcile --save-snapshot` writes
therefore carries checks of any age, and `triage --snapshot` of that file
decides from them. The mergeable state of a PR changes when the base branch
advances, which does not change `updatedAt` either. A cached PR is
therefore served with the mergeable state that the list of open PRs
returns, without a re-fetch. While GitHub reports the mergeable state as
`UNKNOWN`, or the rollup as `PENDING` or `EXPECTED`, a run reads that
value, with the cache and without it. Use `--no-cache` to force a full
refresh.

---

## Reconciler shadow run (CLI)

`make reconcile` runs the lifecycle reconciler of
[RFC 0003](docs/rfc/0003-issue-and-pr-lifecycle-automation.md) in shadow
mode. It gathers the open PRs of the configured repositories as the triage
report does, derives for each PR the labels that it should carry, the
comment that tells the author why, and whether it is closed, and reports
what differs from the PR as it is on GitHub. It changes nothing on GitHub.

```bash
make reconcile                                        # writes ./reconcile.html
make reconcile ARGS="--repo jaegertracing/jaeger-ui"  # one configured repository
make reconcile ARGS="--save-snapshot snapshot.json"   # keep what was gathered
make reconcile ARGS="--snapshot snapshot.json"        # decide again, without GitHub
make reconcile ARGS=--write                           # make the changes on GitHub
make reconcile ARGS=--help
```

The HTML report has one card for each PR that a run in write mode would
change. A card links the PR and shows the labels that stay, that are added
and that are removed, the list of changes with the rule behind each label,
and the comment as the author would see it. The caption of the comment
says whether it would be posted, which notifies the author, or whether the
existing comment would be edited, which does not. The buttons at the top
show only the cards with one kind of change, such as the PRs that would be
closed. `--format md` and `--format json` write the same decisions as
Markdown and as JSON. `--json-output <path>` writes the JSON report to a
second file, whatever the format of the first.

The JSON report has one entry for each open PR, changed or not, with these
fields:

- `repo` and `number` name the PR.
- `observedAt` is the time at which the gathering ended. It is the only
  time of the run in the report, and a snapshot holds it, so two runs over
  one snapshot write the same bytes.
- `updatedAt` and `headSha` are the `updatedAt` and the head commit of the
  PR from which the run decided the plan. That is the PR of the gathering,
  except for a PR that the plan of a run in write mode closes: the run
  fetches such a PR again after `observedAt` and decides its plan again
  from what it fetched. The second plan may no longer close the PR. The two
  fields are the same in two runs between which nobody changed the PR.
- `ages` holds the value that each age of the setting
  [`ages`](#configuration) had in the run. An age that the config leaves
  out has its default.
- `labelsNow` lists the labels of the reconciler that the PR carries.
- `baseFacts` maps the name of every base fact to its value. The run
  decided the plan from these values. A shadow run applies no label, so
  the PR does not carry a label that an earlier run planned, and the plan
  drops a label that the rules keep only on a PR that carries it; those
  rules are below. The function `planGivenLabels()` of `packages/checks`
  takes the base facts, a list of labels (`carriedLabels`) and a function
  that returns the value of each fact that reads the age of a label, and
  it returns what the rules plan once those labels are on the PR: the
  labels, whether the PR has a comment, and whether it is closed. A
  program that compares reports calls it to learn what a run in write
  mode would have planned. The function evaluates the rules of the
  program that calls it, which can differ from the rules of the run that
  wrote the report, and it does not give the text of the comment.
- `plan` holds the labels that the PR should carry, the text of its
  comment, whether it is closed, whether the author owes a push
  (`authorOwesPush`), and the reasons.
- `changes` lists the changes that bring the PR to its plan.

The reconciler owns six labels: `missing-issue`, `unapproved-issue`,
`duplicate`, `pr-quota-reached`, `waiting-for-author` and `stale`. The
tables in [`docs/decision-tables/`](docs/decision-tables/README.md) show
when each one, the comment and the closing hold.

The reconciler closes a PR in one way only. A PR is idle when no person has
commented on it, reviewed it or pushed to it for `idleNoticeDays`, and the next
step is one that its author can take. The next step is the author's in
three cases. In the first, the author owes a reply: a maintainer spoke
last, or an unresolved review thread, of GitHub Copilot too, has a last
comment that is not the author's. In the second, the PR needs an issue,
which is the state that `missing-issue` and `unapproved-issue` mark. In the
third, the author owes a push: the CI of the head commit is red, or the PR
has a conflict with the base branch. An idle PR gets `stale`, and the
comment tells the author when the PR will be closed. The PR is closed when
it is still idle after it has carried `stale` for `idleCloseDays`. Activity
by a person takes `stale` away, and the count of `idleNoticeDays` starts
again.

The CI is red when the status check rollup of the head commit is `FAILURE`
or `ERROR`, whichever check failed and whether or not the base branch
requires it. A rollup that is pending, expected or green is not red, and
neither is a commit without checks. The reconciler reads the rollup and no
single check, because the list of open PRs returns the rollup, and a run
on every event then fetches a PR again for its checks only when its rollup
changes. The triage report
reads the required checks one by one instead, as `ci_failing`. A draft, an
approved PR and the PR of a maintainer owe the push like any other. Two
kinds of PR do not:

- A PR of a dependency bot, which owes no reply either. A dependency bot
  does not react to a label, a comment or a closing, and when its upgrade
  fails, a maintainer has to step in. Its PR therefore gets neither
  `waiting-for-author` nor `stale` nor a new comment of the reconciler, and
  it is never closed. A notice that the reconciler posted on it earlier
  stays visible, even a `stale` notice that announces a closing that will
  not happen.
- A PR without a `changelog:` label, for a red CI only. The label check of
  the Jaeger repositories fails without the label, and only a maintainer
  can add it, so the red CI of such a PR may not be the author's to fix.

The second exception is a known limit: a repository that does not use
`changelog:` labels never gets `stale` for a red CI, only for a conflict.

A PR that only waits for a maintainer never gets `stale`, however long it
waits. A duplicate and a PR over the quota wait for another PR, so neither
state makes a PR idle. The label `do-not-expire` keeps a PR from `stale`
and from the closing. `idleNoticeDays` and `idleCloseDays` are
[`ages`](#configuration) of the config.

GitHub does not always have an answer. It reports the mergeable state as
unknown while it computes it, and the rollup as pending while checks of the
latest commit run again. A run decides only from what GitHub answers at the
time of the run and remembers no earlier answer, so in such a run it cannot
tell whether the author still owes a push. It then neither adds nor removes
the labels that depend on the answer:

- A quiet PR that carries `stale` keeps it while the mergeable state is
  unknown or the rollup is pending.
- A PR that carries `waiting-for-author` keeps it while the mergeable state
  is unknown.
- An unknown mergeable state and a pending rollup are no reason to add
  `stale` or `waiting-for-author`, or to close a PR. A reason that GitHub
  has settled, such as a missing issue, adds the labels and closes the PR
  in such a run as in any other.
- While a run keeps a label or the rollup is pending, it does not tell the
  author that nothing blocks the PR. The earlier notice stays visible,
  except on a PR that owes a push for a settled reason, where the run
  minimizes it (next item). Once GitHub has settled, the usual rules for
  the comment apply.
- The other changes to the comments are made in such a run as in any
  other. A PR that is blocked or idle for a settled reason gets its
  comment, and the notice of a PR that owes a push for a settled reason,
  such as a red CI, is minimized.

A person who comments or pushes still takes `stale` away in such a run,
and so does `do-not-expire`. The cost is that a label whose reason went
away stays until the first run after GitHub has an answer.
`waiting-for-author` stays until then also when the author has replied in
the meantime. GitHub computes the mergeable state when it is asked, so the
next run usually has it. The rollup stops being pending once no check of
the latest commit runs.

A rollup that waits for a required check that has not reported is not
pending. GitHub reports it as expected, and that can last for days, so a
run reads it as "not red" and keeps no label for it.

A kept `stale` keeps its age, so in one case a PR is closed without a new
notice period. A run that sees an unknown mergeable state or a pending
rollup keeps `stale` on a quiet PR also when the reason for the label has
gone, for example because a maintainer approved the linked issue. The
first run that sees a settled answer removes the label, and a later `stale`
starts a new count of `idleCloseDays`. The case is that no run sees a
settled answer before a new reason makes the PR idle. The label is then
never removed, and its age counts toward the closing: the PR is closed
`idleCloseDays` after the label was first applied. The mergeable state
settles soon after it is queried, and the rollup is pending for as long as
the checks of the head commit run.

A PR that owes a push is not told that nothing blocks it. When the reason
of the comment goes away while the CI is red or the branch has a conflict,
as the rules above count them, the run minimizes its comment and posts
nothing, whatever that comment reported. That happens
when a person comments on a `stale` PR and nobody pushes. It also happens
when the comment was about something else, such as a missing issue that
the author has linked since. A red CI on a PR without a `changelog:` label
is not an owed push, so such a PR is told that nothing blocks it.

The run posts a new comment when the author has not been told about a
reason, when it closes the PR, and when nothing blocks the PR any more. It
edits its comment in place when a reason goes away and others remain.

With `--write` the run makes the reported changes, one PR after the other
and one change a second. It needs the token of a GitHub Actions workflow,
because the reconciler takes a comment for its own only when
`github-actions[bot]` posted it. Every
label of the reconciler has to exist in the repository. A PR that the
plan closes is fetched again first, so that it is not closed for a fact
from the cache. A change that GitHub refuses ends the run, and a run makes
at most 400 changes; in both cases the next run makes the rest.

The last line of the gathering log gives the cost of the gathering. It
leaves out the requests of a run in write mode:

```
GitHub API: 10 request(s), 92 point(s) of the hourly budget, 4220 left
```

GitHub charges the requests of one token to more than one hourly budget.
The points are the sum over those budgets, without the first request of
each, and the points left are those of the budget that has the fewest.

---

## `pr-lifecycle` GitHub Action

The action runs the [reconciler](#reconciler-shadow-run-cli) on the open
PRs of the repository that calls it. It writes the report of the run to the
job summary. A run is a shadow run unless the `write` input is `true`.

### Use it from your workflow

A repository needs one workflow file, which is copied from the workflow of
this repository,
[`.github/workflows/pr-lifecycle.yml`](.github/workflows/pr-lifecycle.yml),
with one change. This repository checks out and runs the action of its own
default branch. Another repository replaces those two steps with the action
pinned to a commit:

```yaml
steps:
  - uses: jaegertracing/maintainer-tools/pr-lifecycle@COMMIT_SHA
    with:
      idle-notice-days: 14
      idle-close-days: 7
```

The file keeps its name, `pr-lifecycle.yml`, because the dispatch
step names it.

The workflow has two jobs. On a PR, issue or comment event the first job only
dispatches the workflow on the default branch. The second job runs the
action on that dispatch and once a day, under one concurrency group for the
whole repository. GitHub cancels a pending run of a group when a newer one
arrives, and the dispatch keeps that cancelled run off the PR of the event.

The workflow has no trigger for a review, because GitHub gives a review
event of a PR from a fork a read-only token, which cannot dispatch. Every
run reconciles all open PRs, so the next run for any reason sees the review.

### Inputs

| Input              | Default               | Meaning                                                                                                                                                             |
| ------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github-token`     | `${{ github.token }}` | Token of the workflow. Write mode refuses any other token, see [the reconciler](#reconciler-shadow-run-cli).                                                        |
| `write`            | `false`               | If `true`, the run makes the changes that it reports.                                                                                                               |
| `idle-notice-days` | `14`                  | The days without activity by a person after which a PR gets `stale`, if its author owes a reply or a push, or it has no approved issue. A whole number, at least 1. |
| `idle-close-days`  | `7`                   | The days after which a PR that got `stale` is closed, unless a person acts on it before that. A whole number, at least 1.                                           |

### The cache between runs

A run fetches in full only the PRs that changed since the previous run. It
keeps the rest in the SQLite cache of the CLI, which each run uploads as
the workflow artifact `pr-lifecycle-cache` and the next run
downloads. A run takes the cache only from a run of the default branch that
a dispatch or the schedule started, which excludes the runs of a PR or of a
branch that changes the workflow file. A workflow that runs the action on
another event, unlike that workflow, therefore never finds a cache. A cache
is used for one day, and the next run then starts from an
empty one. A cache that is missing or expired costs requests. No mergeable
state and no rollup of a PR comes from the cache, so a run reads both as
GitHub reports them, with the cache and without it. Besides the
PRs, the cache also keeps the number of merged PRs of an author for 24
hours, so a run with the cache can decide `pr-quota-reached` from a count
that is up to 24 hours old. `ARCHITECTURE.md` lists the other cases in
which a run with the cache differs.

The cache does not save the requests for the issues of the
[part-of references](#linked-issue-policy). Every run reads the description
of each open PR from the list of the open PRs, finds the references in it,
and asks GitHub for their issues again, 50 in a request: one request for
every 50 distinct references of a repository, and one more for each PR that
the run fetches in full and that has such a reference.

### A part-of reference that GitHub refuses to show

A run asks GitHub for the issue of every
[part-of reference](#linked-issue-policy) in the description of an open PR.
GitHub answers `NOT_FOUND` for an issue or a repository that does not exist,
and the run reads that reference as no linked issue. When GitHub answers
with any other error, such as `FORBIDDEN` for a repository that it refuses
to show, the run fails. Such an error is not an answer about the issue, so
the run can neither count the issue as approved nor tell the author that it
is not. When the error is a refusal such as `FORBIDDEN`, the error of the
run names each PR and its reference. An error of the same answer that
names no reference is printed on its own line:

```
GitHub returned an error for the issue of a part-of reference in the description of a pull request:
 - pull request example/repo#123, reference example/other-repo#9: FORBIDDEN: Resource not accessible by integration
 - an error that names no reference: INTERNAL: Something went wrong
```

The author of a PR writes its description. A reference that GitHub refuses
to show fails every run of the repository until somebody edits it out of
the description.

Do not set `write` to `true` until a shadow run has shown what the token of
the workflow gets for an issue of another repository of the organization.
A failed shadow run changes nothing. If the token gets an error other than
`NOT_FOUND`, one description can stop the runs of the repository, and write
mode stays off.

### The plan of each run

The job summary shows one run. A run also uploads its
[JSON report](#reconciler-shadow-run-cli) as the workflow artifact
`pr-lifecycle-plan`, which GitHub keeps for up to 30 days. The upload step
is skipped when the run is already cancelled at that step. A run that
failed before it wrote the report uploads nothing. The reports
of many runs show how the plan of a PR changes over time. That matters
most for a shadow run: it writes no label, so a label that the rules plan,
drop and plan again leaves no trace on the PR.

The `plan-history` command of the CLI reads the reports of many runs from
one directory, with the report of each run in a directory of its own.
`make download-plans` downloads the reports of a repository into `plans/`.
It takes the runs on the `main` branch that a dispatch or the schedule
started, and it skips a run whose report an earlier call downloaded:

```bash
make download-plans REPO=jaegertracing/jaeger
pnpm exec tsx cli/src/index.ts plan-history plans > plan-history.md
```

The target takes three more variables. `PLANS_DIR` is the directory that
it writes. `PLANS_WORKFLOW` is the workflow file whose runs it lists,
`pr-lifecycle.yml` by default. `PLANS_BRANCH` is the branch whose
runs it downloads, `main` by default, and a repository with another
default branch sets it to that branch. A manual run of another branch
uploads a report too, and the target leaves it out, because that run used
the workflow file of its branch, which can set other ages or pin another
version of the action. The target fails when it finds no run on
`PLANS_BRANCH`. Either the workflow runs on another branch, or no dispatch
and no schedule has started it yet. The target also fails when it lists
runs and none of them has a report, and it says how many runs it listed.
The target lists the newest 1000 runs of each of the two events, so it
downloads no report of an older run. The command fails with a message
that names the directory when it is missing or holds no JSON file. It
fails with a message that names the file when a file is not valid JSON,
and when an entry of it lacks `observedAt`, `ages` or
[`baseFacts`](#reconciler-shadow-run-cli). A report of an older version
of the reconciler lacks `ages` and `baseFacts`.

The command replays the rules over the reports, to get the plans that the
runs would have had in write mode. A run in write mode leaves on the PR
the labels of its plan, so the next run finds them there, and a shadow
run finds none. For each run of a PR the command therefore calls
`planGivenLabels()` with the `baseFacts` of the report, the labels of the
plan that the replay gave for the run before as `carriedLabels`, and an
answer for each fact that reads the age of a label. Such a fact holds when
the plans of the replay have had its label without a break for the number
of days that the rule set declares for the fact. The rule set gives that
number from the `ages` of the report. The first
report of a PR has no run before it, so the PR counts
as carrying no label of the reconciler there. The command does not read
[`labelsNow`](#reconciler-shadow-run-cli), so a PR that really carries a
label gets the same plans as one that does not.

The replay has two costs.

The first cost is that the replay evaluates the rules of the CLI that runs
`plan-history` and not the rules of the run that wrote the report, so a
report that a run with other rules wrote is replayed under the rules of
the CLI. The replay needs the value of every base fact of those rules, and
the days of every label age from the `ages` of the report. The command
therefore fails on a report whose `baseFacts` lack one of the facts or
whose `ages` lack one of the ages, with a message that names the file and
what it lacks, and it does not replay such a report with a wrong value. A
report that was written before a base fact was added to the rules makes
the command fail in this way. The directory of that run has to be deleted
before `plan-history` is run again, and the error names one file for each
call, so several such runs take several calls. A later call of
`make download-plans` downloads the report of that run again, so the
directory is deleted again after each download, until GitHub no longer
keeps the report.

The second cost is that `planGivenLabels()` gives the presence of a
comment and not its text. The command takes the text from the report: it
compares the `plan.comment` of two runs that follow each other, and only
where each report plans the same labels and the same closing as the
replay, because the text of a comment names both.

The command prints, for each PR whose plan changed between two runs or
that has a finding, one line for the first run and one line for each run
in which the labels, the text of the comment or the closing changed. A
line shows the labels, whether a comment is planned, and the closing. A
run whose plan differs from the plan before it only in whether a comment
is planned gets no line. A comment whose text differs from the comment of the plan above
it is printed as `a comment with another text`. Below the plans the
command lists four findings:

- The labels of the plan or the text of its comment changed while
  `updatedAt` and the head commit of the PR stayed
  the same, so nothing on the PR explains the change. Something outside
  the PR can cause it: a deadline that expired, a check that finished, a
  base branch that moved, a linked issue that changed, or another PR of
  the author or of the issue. The finding marks a defect of the rules only
  when none of these causes applies. For example, a PR on which no person
  has acted for `idleNoticeDays` gets `stale` and this finding, and the
  rules intend that. A label that the rules keep on a PR that carries it
  stays in the plans of the replay, so a run that only keeps a label gives
  no finding. The closing is not compared, because the last finding
  reports it.
- A label whose age no rule reads flaps: the plan dropped it and had it
  again within `--flap-hours`, 24 by default.
- A label whose age a rule reads, which is `stale` under the rules of this
  repository, was dropped and planned again, at any distance. In write
  mode its age would have started again.
- The replay closes the PR in a run and did not close it in the run
  before. When the age of a label was old enough in that run, the finding
  names the label and the run from which the plans have had it. A shadow
  run does not report such a closing, because the rule reads the age of
  the label on the PR, which the shadow run never adds. A closing for a
  reason that reads no age of a label is reported without a label.

The command cannot detect the following:

- A plan that changes and changes back between two runs, because the
  command sees a plan only at the time of a run.
- Anything before the oldest report that GitHub still keeps (the start of
  this section gives how long GitHub keeps a report), or before the oldest
  run that `make download-plans` lists. A label that a PR carried before
  its first report counts as absent, so the age of the label starts at the
  first run that plans it, and a closing that was due earlier in write
  mode is reported late or not at all. The same PR can get a false
  finding of a changed plan. A PR that carries `stale` in its first
  report, with a pending rollup, has no label in the replay of that run,
  because the rules only keep `stale` there. When the rollup turns red
  and nothing else on the PR changes, the replay plans `stale`, and the
  command reports a changed plan. A run in write mode would have had
  `stale` in both plans.
- A plan that changes without a change of the PR while `updatedAt` moves
  for another reason, such as a label that another workflow adds. The
  command compares the PR by `updatedAt` and the head commit only.
- What a run decided under rules that the CLI no longer has, because the
  replay evaluates the rules of the CLI. The command fails on a report
  that lacks a base fact of those rules.
- A comment that appears or goes while the labels stay. The rules plan no
  comment in a run that only keeps a label, and whether such a run takes
  the comment from the PR is decided when the reconciler compares the plan
  with the PR, which the replay does not do. The command therefore does
  not compare whether a comment is planned. The rules of this repository
  have no other such case: they plan the comment when they plan a blocking
  label or when the PR is idle, and an idle PR always has `stale` planned.
- A comment whose text changes in a run whose report plans other labels or
  another closing than the replay, or in the run after it. Examples of
  such a run are a run that only keeps a label, a first report in which
  the PR carries a label that the rules only keep, a run in which the
  replay closes the PR, and a run whose report closes the PR for the age
  of a label that the PR really carries, such as the label of a replaced
  action.
- That a PR was closed. The command keeps reading the reports of a PR
  after the run in which the replay closes it, and it reports the closing
  again when a later plan stops closing the PR and a plan after that
  closes it.
- Most plan changes in the reports of runs in write mode. Such a run
  changes `updatedAt` with every label and comment that it writes, so the
  first finding rarely applies.

---

## `pr-weekly-digest` GitHub Action

Cron-driven action that nudges contributors whose PR has been stuck
waiting on them. Posts one digest comment per PR per ISO week, listing
what to address; edits in place when the situation changes mid-week;
collapses last week's comment when a new week's posts.

### Use it from your workflow

```yaml
# .github/workflows/pr-weekly-digest.yml
name: 'PR Weekly Digest'

on:
  schedule:
    - cron: '0 9 * * *' # daily at 09:00 UTC
  workflow_dispatch:
    inputs:
      dry-run:
        description: 'Log what would be posted without writing'
        type: boolean
        default: true

permissions:
  contents: read
  pull-requests: write
  issues: write

concurrency:
  group: pr-weekly-digest
  cancel-in-progress: false

jobs:
  digest:
    runs-on: ubuntu-latest
    steps:
      - uses: jaegertracing/maintainer-tools/pr-weekly-digest@v0.4.0
        with:
          dry-run: ${{ inputs.dry-run == null && 'true' || inputs.dry-run }}
```

A copy-pasteable template is at
[`pr-weekly-digest/example-workflow.yml`](pr-weekly-digest/example-workflow.yml).

> **Start with `dry-run: true`.** The action logs every would-be POST /
> PATCH / SKIP and writes a job-summary table without touching GitHub.
> Review the logs for a couple of weeks before flipping to `false`.

### Inputs

| Input          | Default               | Description                                                                                  |
| -------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| `github-token` | `${{ github.token }}` | Token for reads and comment writes.                                                          |
| `wait-days`    | `7`                   | Minimum days a PR must be inactive before nudging.                                           |
| `label`        | `waiting-for-author`  | Label that gates which PRs the digest considers.                                             |
| `dry-run`      | `true`                | If `true`, log decisions but don't call the GitHub API. Default-on to make the rollout safe. |

### What a digest comment looks like

```
Hi @octocat, this PR has been waiting on you for over a week. Please address:

- DCO missing on 1 commit(s): 906c67e
- Required CI check(s) failing: Unit Tests
- PR does not reference an issue with `Fixes #N` or `Part of #N`
- 2 unresolved review thread(s); author has pushed since last reviewer comment

If you're blocked on a question to maintainers, comment `/awaiting-input`
and we'll move this out of your queue while we discuss.
```

Plus an HTML comment footer (`<!-- maintainer-tools: kind=weekly_digest
week=YYYY-Www sha=… -->`) which is invisible to the reader. The action
uses the footer to find its own comments on the next run and decide
between editing in place or posting fresh.

### When the action posts vs. edits vs. stays quiet

| Prior comment on this PR? | Same ISO week?  | Body identical? | Action takes                                                        |
| ------------------------- | --------------- | --------------- | ------------------------------------------------------------------- |
| No                        | —               | —               | **POSTs** new                                                       |
| Yes                       | yes             | yes             | **SKIPs** — nothing to do                                           |
| Yes                       | yes             | no              | **PATCHes** in place — body changed                                 |
| Yes                       | no (older week) | —               | **POSTs** new + **minimizes** the older one as "marked as outdated" |

Minimized comments stay on the PR (collapsed, expandable on click) so the
history is preserved without cluttering the active thread.

### What triggers a nudge

A PR is nudged if **all** of these are true:

1. It carries the `label` (default `waiting-for-author`).
2. Its `updatedAt` is at least `wait-days` old. Any maintainer activity
   bumps `updatedAt` and naturally suppresses the nudge for that week.
3. At least one predicate that the digest lists triggers (see catalog).

If none trigger, the PR is silently skipped — it carries the label but
nothing needs to be said.

---

## Predicate catalog

The shared library of PR-state checks. Each predicate is a pure function
of a PR's current GraphQL state.

| ID                         | What it detects                                                                                                                                                                                                                                                              | Used by                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `dco_missing`              | A non-merge commit lacks `Signed-off-by:`.                                                                                                                                                                                                                                   | Triage (hides), pr-weekly-digest (item)                                             |
| `ci_failing`               | A required check of the head commit fails. When neither the PR nor a gathered PR of its repository has a required check, or the check contexts lack `isRequired`, the status check rollup is `FAILURE` or `ERROR`.                                                           | Triage (hides), pr-weekly-digest (item)                                             |
| `merge_conflict`           | `mergeable === CONFLICTING`.                                                                                                                                                                                                                                                 | Triage (hides), pr-weekly-digest (item), reconciler (`stale`, `waiting-for-author`) |
| `over_quota`               | The PR is beyond the tiered quota of open PRs of its author, by its rank among them.                                                                                                                                                                                         | Triage (hides)                                                                      |
| `description_empty`        | PR body is empty or just template stubs.                                                                                                                                                                                                                                     | Triage (hides), pr-weekly-digest (item)                                             |
| `no_linked_issue`          | A PR that carries the `missing-issue` label, whatever its other labels. Otherwise, a PR with no `Fixes/Closes/Resolves #N` and no `Part of/Towards/Updates #N` in the body, unless it is labelled `docs` / `documentation` / `ci` / `trivial` / `chore` / `no-issue-needed`. | Without the `missing-issue` label: pr-weekly-digest (item)                          |
| `no_tests_for_code_change` | Source files changed but no test files touched. Exempt for `docs` / `documentation` / `ci` / `trivial` / `chore` labelled PRs.                                                                                                                                               | pr-weekly-digest (item), triage (row flag)                                          |
| `unresolved_from_reviewer` | A review thread is unresolved and its last comment is not of the author, whoever the reviewer is.                                                                                                                                                                            | pr-weekly-digest (item), triage (row flag)                                          |
| `resolved_without_reply`   | Author resolved one or more review threads without posting a reply to the reviewer.                                                                                                                                                                                          | Triage (row flag with count)                                                        |

"Hides" means the predicate sends matching PRs to the triage report's
**Hidden** bucket (still visible if you expand it; the reason chip(s) show
every predicate that hid it — a PR can be both conflicted and quota-exceeded at
once, and both show up rather than one masking the other). "Item" means
it shows up as a bullet in the weekly digest comment.

A bot-author check (`renovate`, `dependabot`, `renovate-bot`, etc.) is handled
directly in the triage classifier rather than as a predicate — those PRs
get their own **Dependency bots** bucket.

---

## Linked-issue policy

A PR from an outside contributor is reviewed only when it links an approved
issue: an open issue of the same organization that carries the `help wanted`
label. The triage report hides a PR that links no approved issue and flags
it `NO-APPROVED-ISSUE`. Three kinds of PR need no issue:

- a PR that a maintainer labelled `no-issue-needed`;
- a PR whose author is a collaborator of the repository with the write,
  maintain or admin permission;
- a PR of a dependency bot.

A PR links an issue in one of two ways:

- It closes the issue when it merges. A closing keyword in the description,
  such as `Fixes #123`, and a link in the sidebar of the PR both do that.
- Its description has a part-of reference: `Part of #123`, `Towards #123`
  or `Updates #123`. That is the link for a PR that delivers one part of an
  issue, which must stay open after the merge. The reference takes the forms
  of a closing keyword: a colon after the keyword, `owner/repo#123` and the
  URL of the issue. A reference inside an HTML comment does not count, and
  neither does one to an issue of another organization, to a pull request,
  or to a number that does not exist. A reference inside a code span or a
  fenced code block counts, as a closing keyword there does for the
  `no_linked_issue` check. A run looks up the first 20 references of a
  description, after it has left out those to another organization and
  those to an issue that the PR closes. A reference to a pull request or to
  a number that does not exist is one of the 20.

An issue of a part-of reference has to be approved as any linked issue.

The triage CLI decides this from the linked issues of the PR and from the
collaborators of the repository. It does not read the `missing-issue` label that a workflow
of `jaegertracing/jaeger` manages. When GitHub refuses the list of collaborators of a repository, the
CLI cannot tell a maintainer from an outside contributor, so it flags no PR
of that repository.

---

## Duplicates policy

The triage report shows one open PR per issue, with the exceptions below.
For each issue, the oldest open
PR of the issue's repository that closes it is the primary one, and the
triage report hides every other open PR of that repository that closes it,
with the reason `hide:is_duplicate`. A PR of another repository is not
counted. Two PRs created at the same time are ordered by number. A
maintainer allows several PRs for one issue by labelling the issue
`allow-multiple-prs`. As with every hide rule, an explicit review request on
you keeps a duplicate visible. A PR with a
[part-of reference](#linked-issue-policy) to the issue does not close it, so
it is no duplicate and makes no other PR one: several PRs may each deliver
one part of an issue.

The triage CLI decides this from the issues that the open PRs of one run
close, so a run with `--pr` hides no PR as a duplicate.

---

## Turn policy

It is the turn of the author when a maintainer spoke after the author last
acted. A maintainer is a collaborator of the repository with the write,
maintain or admin permission who is not the author. A maintainer speaks with
a comment on the PR or with a review that is not an approval. An approval
supersedes what the same maintainer said before it, and what another
maintainer said still stands. The author
acts with a comment, with a review, which is how GitHub records a reply in a
review thread, or with a commit. A merge of the base branch is a commit like
any other when the author made it. A merge commit that GitHub attributes to
another account, which is what a maintainer adds with "Update branch", is not
the author acting. Every other commit counts, also one of a second account
or of an email that belongs to no account. A comment that carries the hidden
marker of the linked-issue or the duplicates notice is the activity of
nobody, whoever posted it. Every other notice of the automation is a comment
of the GitHub Actions bot, which is neither the author nor a maintainer.

It is also the turn of the author while a lifecycle policy blocks the PR: it
links no approved issue, it is a duplicate, or it is over the quota. Only the
author can clear such a block.

It is the turn of the author as well while the PR has a conflict with the
base branch, because the PR cannot be merged while it has the conflict,
and resolving the conflict is the step of the author. The reconciler
gives a PR with a conflict `waiting-for-author`. It does not give the
label for a red CI alone, because a new run of the CI can pass without the
author, and the label would come and go. The reconciler posts no comment
for the label of a conflict, so the
[weekly digest](#pr-weekly-digest-github-action) is what tells the author.

It is never the turn of the author on a PR of a dependency bot, even when a
maintainer spoke last, a review thread has no answer, or the PR is a
duplicate, is over the quota or has a conflict. The bot does not react to a
label or a comment, and when its upgrade fails, a maintainer has to step
in.

The triage report flags a PR on which it is the turn of the author as
`AUTHORS-TURN` and hides it. The reason for hiding names the cause:
`hide:maintainer_spoke_last`, `hide:unresolved_from_reviewer` for a review
thread without an answer of the author, `hide:merge_conflict`, or the
reason of the policy that blocks the PR. The flag does not come from the
`waiting-for-author` label.
When GitHub refuses the list of collaborators of a repository, the CLI knows
no maintainer and requires no issue there. It is then the turn of an author
only for an unanswered review thread, a conflict, a duplicate PR or a PR
over the quota, because those four need no list of collaborators.

---

## Quota policy

`over_quota` reproduces the tiered policy from the legacy
`pr-quota-manager.js`:

| Merged PRs by this author in the repo | Concurrent open PRs allowed |
| ------------------------------------- | --------------------------- |
| 0                                     | 1                           |
| 1                                     | 2                           |
| 2                                     | 3                           |
| 3 or more                             | 10 (effectively unlimited)  |

The triage CLI computes this itself (one GraphQL search query per
multi-PR author per run) and does not read the `pr-quota-reached` label
that the upstream workflow manages. A run with `--no-quota` gathers no
merged-PR counts, and a run with `--pr` gathers one PR, which cannot be
ranked among the others of its author. Neither run flags a PR as over its
quota.

---

## Authentication

**Triage CLI** — token resolved at startup in this order, first hit wins:

1. **`$GH_TOKEN`** environment variable.
2. **`$GITHUB_TOKEN`** environment variable.
3. **`gh auth token`** — shells out to the GitHub CLI's stored credential.

If `gh auth login` is configured, the CLI just works with no extra setup.

**GitHub Action** (`pr-weekly-digest`) — it takes a
`github-token` input that defaults to `${{ github.token }}` (the
workflow-issued token). Override only if you need an alternative
identity, e.g. a fine-grained PAT stored in `secrets.MY_PAT`.

Required scopes / permissions:

| Component                   | Required permissions                                                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Triage CLI                  | `repo` (read), `read:user`                                                                                                                |
| `pr-weekly-digest` workflow | `contents: read`, `pull-requests: write`, `issues: write`                                                                                 |
| `pr-lifecycle` workflow     | `actions`, `checks`, `contents` and `statuses`: `read`, and `pull-requests` and `issues`: `read` for a shadow run, `write` for write mode |

---

## Node.js version

The CLI's local cache uses Node's built-in `node:sqlite` module, which
landed in **Node 22.5**. Older Node versions will run the CLI with the
cache disabled (a warning is logged, every PR is re-fetched). The
`pr-weekly-digest` action runs on the `node20` runtime and does not touch
the cache. The `pr-lifecycle` action sets up Node.js 24 itself.

---

## Further reading

- [`docs/rfc/0001-maintainer-pr-triage-tooling.md`](docs/rfc/0001-maintainer-pr-triage-tooling.md)
  — the design document, including phase roadmap and trade-offs.
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — how the repo is laid out
  internally, the data flow, the publisher decision tree, and extension
  points for new predicates/actions.
- [`AGENTS.md`](AGENTS.md) — contributor and AI-agent setup notes.
