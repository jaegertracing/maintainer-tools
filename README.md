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

All of them read the facts and rules that
[`docs/decision-tables/rules.md`](docs/decision-tables/rules.md) lists.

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
| `ages`                       | `{[age]: number}`     | The ages, in whole days, at which the policies act. `idleNoticeDays` (default 14): the days without activity by a person, and the days with `waiting-for-author`, after which a PR gets `stale`. `idleCloseDays` (default 7): an idle PR is closed this long after it got `stale`. An age that is left out has its default.                                                                                                                    |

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

| Bucket                                              | What it means                                                                                                                                                                                                    | Default state |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Priority authors**                                | Author is another configured maintainer, intern, or priority author. Actionable PRs remain in this highest-priority bucket throughout review.                                                                    | Expanded      |
| **Review requested on you**                         | Someone added you to the Reviewers field.                                                                                                                                                                        | Expanded      |
| **You requested changes; author has revised**       | You requested changes, and the author has pushed or commented since.                                                                                                                                             | Expanded      |
| **You're the bottleneck**                           | You've reviewed this PR before; the author has acted since (commit pushed or commented).                                                                                                                         | Expanded      |
| **Copilot recommends approval**                     | The latest GitHub Copilot review is of the head commit and its verdict is "Approval recommended", and no check hides the PR.                                                                                     | Expanded      |
| **First-time contributors awaiting first response** | Author's `authorAssociation` is `FIRST_TIME_*`; no maintainer has engaged yet.                                                                                                                                   | Expanded      |
| **CODEOWNERS hits**                                 | PR touches files matching your configured codeowner globs.                                                                                                                                                       | Collapsed     |
| **FYI**                                             | Catch-all for everything else open.                                                                                                                                                                              | Collapsed     |
| **Dependency bots**                                 | Author is `dependabot`, `renovate`, or `renovate-bot`. Always lands here, even draft/CI-red/conflicted — Renovate and Dependabot manage their own PRs.                                                           | Collapsed     |
| **Hidden**                                          | Not actionable until the contributor moves. Drafts, non-dependency bots, and any PR for which the output [`triage_hidden`](docs/decision-tables/triage_hidden.md) holds. Shown collapsed with a `reason` column. | Collapsed     |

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
old. Only `triage` re-fetches for that reason. A snapshot that
`reconcile --save-snapshot` writes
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
what differs from the PR as it is on GitHub. Without `--write` it changes
nothing on GitHub.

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
  drops a label that the rules keep only on a PR that carries it. The
  function `planGivenLabels()` of `packages/checks`
  takes the base facts, a list of labels (`carriedLabels`) and a function
  that returns the value of each fact that reads the age of a label, and
  it returns what the rules plan once those labels are on the PR: the
  labels, whether the PR has a comment, and whether it is closed. A
  program that compares reports calls it to learn what a run in write
  mode would have planned. The function evaluates the rules of the
  program that calls it, which can differ from the rules of the run that
  wrote the report, and it does not give the text of the comment.
- `plan` holds the labels that the PR should carry, the text of its
  comment, whether it is closed, and the reasons.
- `changes` lists the changes that bring the PR to its plan.

The reconciler owns six labels: `missing-issue`, `unapproved-issue`,
`duplicate`, `pr-quota-reached`, `waiting-for-author` and `stale`. The
tables in [`docs/decision-tables/`](docs/decision-tables/README.md) show
when each one, the comment and the closing hold.
[`rules.md`](docs/decision-tables/rules.md) in that directory lists every
rule, and
[RFC 0003](docs/rfc/0003-issue-and-pr-lifecycle-automation.md) gives the
reason for each policy and the limitations of the reconciler.

The reconciler closes a PR in one way only. An idle PR gets `stale`, and the
comment tells the author when the PR will be closed. The PR is closed when
it is still idle after it has carried `stale` for `idleCloseDays`. Activity
by a person takes `stale` away, and the count of `idleNoticeDays` starts
again. The decision tables of
[`stale`](docs/decision-tables/label-stale.md) and of
[the closing](docs/decision-tables/close.md) show when a PR is idle and
when it is closed, and "The policies" in
[RFC 0003](docs/rfc/0003-issue-and-pr-lifecycle-automation.md#the-policies)
says from which day the silence of the author counts.

A shadow run applies no label, so a rule that reads the age of a label on
the PR holds only for a label that another workflow applied. The report of
a shadow run therefore lacks `stale` labels and closings that a run in
write mode would plan ("Limitations" in
[RFC 0003](docs/rfc/0003-issue-and-pr-lifecycle-automation.md#limitations)).
The [`plan-history` command](#the-plan-of-each-run) shows them.

In a repository that does not use `changelog:` labels, a red CI never makes
a PR idle. The label `do-not-expire` keeps a PR from `stale`
and from the closing. `idleNoticeDays` and `idleCloseDays` are
[`ages`](#configuration) of the config.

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

| Input              | Default               | Meaning                                                                                                                                   |
| ------------------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `github-token`     | `${{ github.token }}` | Token of the workflow. Write mode refuses any other token, see [the reconciler](#reconciler-shadow-run-cli).                              |
| `write`            | `false`               | If `true`, the run makes the changes that it reports.                                                                                     |
| `idle-notice-days` | `14`                  | The days without activity by a person, and the days with `waiting-for-author`, after which a PR gets `stale`. A whole number, at least 1. |
| `idle-close-days`  | `7`                   | The days after which a PR that got `stale` is closed, unless a person acts on it before that. A whole number, at least 1.                 |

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
that is up to 24 hours old. It keeps the permission of an account for 24
hours too, so a run sees a grant or a revocation up to 24 hours late.
`ARCHITECTURE.md` lists the other cases in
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
run finds none. A fact that reads the age of a label holds when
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

The second cost is that the rules give the presence of a
comment and not its text. The command takes the text from the
`plan.comment` of the report, and only where the report plans the same
labels and the same closing as the replay, because the text of a comment
names both. It compares the texts that two runs that follow each other
leave posted in write mode. A run that makes no change to the comment
leaves the text of the run before it.

The output starts with a table of the changes that the runs after the
first run of each PR would have made in write mode: labels added and
removed, comments created and edited, and closings, each with the number
of PRs that it falls on. One column counts the changes of the runs in
which `updatedAt` or the head commit of the PR differs from the run
before, and the other the changes of the runs in which neither does.

The command then prints, for each PR that a run in write mode would have
changed after its first run or that has a finding, one line for the first run and one line for each run
in which the labels, the text of the comment or the closing changed, or
which posts a new comment. A
line shows the labels, whether a comment is planned, and the closing. A
run whose plan differs from the plan before it only in whether a comment
is planned gets no line, unless the run posts a new comment. A comment
that the table of the changes counts as created is printed as
`a new comment`, also when its text and the labels are the ones of the
run before. A comment whose text differs from the comment of the plan above
it is printed with the words `with another text`. Below the plans the
command lists four findings:

- A run in write mode would have changed the labels or the text of the
  comment while `updatedAt` and the head commit of the PR stayed
  the same, so nothing on the PR explains the change. Something outside
  the PR can cause it: a deadline that expired, a check that finished, a
  base branch that moved, a linked issue that changed, or another PR of
  the author or of the issue. The finding marks a defect of the rules only
  when none of these causes applies. For example, a PR gets `stale` and
  this finding in the run in which it becomes idle (the
  [decision table of `stale`](docs/decision-tables/label-stale.md) shows
  when), and the rules intend that. A label that the rules keep on a PR that carries it
  stays in the plans of the replay, so a run that only keeps a label gives
  no finding. The closing is not compared, because the last finding
  reports it.
- A label that starts no notice period flaps: the plan dropped it and had
  it again within `--flap-hours`, 24 by default.
- A label that starts a notice period, which is `stale` under the rules of
  this repository, was dropped and planned again, at any distance. In write
  mode its age would have started again. A notice period is the time
  between a label and the closing that the label announces, and "Rules
  that read a label of the reconciler" in
  [RFC 0003](docs/rfc/0003-issue-and-pr-lifecycle-automation.md#rules-that-read-a-label-of-the-reconciler)
  says which labels start one.
- The replay closes the PR in a run and did not close it in the run
  before. When the age of a label that starts a notice period was old
  enough in that run, the finding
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
  finding of an unexplained change. A PR that carries `stale` in its first
  report, with a pending rollup, has no label in the replay of that run,
  because the rules only keep `stale` there. When the rollup turns red
  and nothing else on the PR changes, the replay plans `stale`, and the
  command reports an unexplained change. A run in write mode would have had
  `stale` in both plans.
- A change of the labels or the comment that nothing on the PR explains,
  in a run in which `updatedAt` moves for another reason, such as a label
  that another workflow adds. The
  command compares the PR by `updatedAt` and the head commit only.
- What a run decided under rules that the CLI no longer has, because the
  replay evaluates the rules of the CLI. The command fails on a report
  that lacks a base fact of those rules.
- A comment that appears or goes while the labels stay. The rules plan no
  comment in a run that only keeps a label, and what such a run does with
  the comment of the PR is decided when the reconciler compares the plan
  with the PR ("The comment" in
  [RFC 0003](docs/rfc/0003-issue-and-pr-lifecycle-automation.md#the-comment)),
  which the replay does not do. The command therefore does
  not compare whether a comment is planned. A comment also appears while
  the labels stay when the rules plan it with no label. In the
  [decision table of `comment`](docs/decision-tables/comment.md) those are
  the rows whose only reason is `author_owes_push`.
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
- Most such changes in the reports of runs in write mode. Such a run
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
3. At least one predicate that the digest lists triggers (see the
   [decision table of `weekly_digest`](docs/decision-tables/weekly_digest.md)).

If none trigger, the PR is silently skipped — it carries the label but
nothing needs to be said.

---

## Linked-issue policy

A PR from an outside contributor is reviewed only when it links an approved
issue: an open issue of the same organization that carries the `help wanted`
label. A maintainer exempts a PR with the `no-issue-needed` label.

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

When a permission lookup fails for a repository, the
CLI cannot tell a maintainer from an outside contributor, so it flags no PR
of that repository.

---

## Duplicates policy

The triage report shows one open PR per issue, with the exceptions below.
For each issue, the oldest open
PR of the issue's repository that closes it is the primary one, and the
triage report hides every other open PR of that repository that closes it,
with the reason `hide:is_duplicate`. Two PRs created at the same time are
ordered by number. A
maintainer allows several open PRs for one issue by labelling the issue
`allow-multiple-prs`. A PR that closes such an issue, with a closing keyword or
a sidebar link, needs a part-of reference instead.

The triage CLI decides this from the issues that the open PRs of one run
close, so a run with `--pr` hides no PR as a duplicate.

---

## Turn policy

It is the turn of the author when a maintainer spoke after the author last
acted. A maintainer is a collaborator of the repository with the write,
maintain or admin permission who is not the author. A merge commit that
GitHub attributes to another account, which is what a maintainer adds with
"Update branch", is not the author acting. Every other commit counts, also
one of a second account or of an email that belongs to no account. The
rules of `authors_turn` in
[`rules.md`](docs/decision-tables/rules.md) list the other cases.

The triage report flags a PR on which it is the turn of the author as
`AUTHORS-TURN` and hides it. The reason for hiding names the fact that is
the cause, such as `hide:maintainer_spoke_last`.
When a permission lookup fails for a repository, the CLI knows
no maintainer and requires no issue there. It is then the turn of an author
only for the reasons that need no permission, such as an unanswered review
thread or a conflict.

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
