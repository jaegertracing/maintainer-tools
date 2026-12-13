import type { BaseFactValue } from '../rules/model.js';
import type { HeadCheckRun, OpenPullRequests, PredicateContext, PullRequest } from '../types.js';

// Check names that are purely pre-merge label gates — they fail only because
// a changelog/kind/release label has not been applied yet, which is a
// maintainer responsibility, not a contributor CI failure. PRs blocked solely
// by these checks are surfaced in a dedicated "needs label" section rather
// than being hidden as "CI failing".
const LABEL_GATE_PATTERNS = [/check.?label/i, /verify.?pr.?label/i, /label.?check/i];

// A maintainer classifies a pull request for the release notes with one
// label that has this prefix, and the label gate of the Jaeger repositories
// fails on a pull request without one.
const CHANGELOG_LABEL_PREFIX = 'changelog:';

// Conclusions that mean "this check is actively broken". A check without a
// conclusion has not finished, and 'skipped', 'neutral' and 'success' are
// not failing.
const FAILING_CONCLUSIONS = new Set([
  'failure',
  'action_required',
  'timed_out',
  'cancelled',
  'startup_failure',
]);

// A summary names at most this many checks, because the triage report and the
// comment of the weekly digest show it on one line.
const MAX_CHECKS_NAMED_IN_SUMMARY = 3;

const ROLLUP_FAILING_DETAILS = 'The checks of the latest commit failed.';

function isLabelGate(name: string): boolean {
  return LABEL_GATE_PATTERNS.some((re) => re.test(name));
}

function isFailing(check: HeadCheckRun): boolean {
  return check.conclusion !== null && FAILING_CONCLUSIONS.has(check.conclusion);
}

function isRollupFailing(rollup: PullRequest['statusCheckRollup']): boolean {
  return rollup === 'FAILURE' || rollup === 'ERROR';
}

// Require at least one failing check (guards against empty-array edge case)
// and every failing check must be a label gate.
function areAllLabelGates(failingChecks: HeadCheckRun[]): boolean {
  return failingChecks.length > 0 && failingChecks.every((check) => isLabelGate(check.name));
}

function repositoryOf(pr: PullRequest): string {
  return `${pr.repo.owner}/${pr.repo.name}`;
}

// A run without a start time cannot be ordered, so it supersedes nothing and
// nothing supersedes it. Two statuses of one time have no number to order
// them by, so neither supersedes the other.
function isSupersededBy(check: HeadCheckRun, other: HeadCheckRun): boolean {
  if (!check.startedAt || !other.startedAt) return false;
  if (check.startedAt !== other.startedAt) return check.startedAt < other.startedAt;
  return (
    check.databaseId != null && other.databaseId != null && check.databaseId < other.databaseId
  );
}

// Check runs of one name count as one check even when they belong to two
// workflows, because a renamed workflow leaves the failed run of its old name
// on the commit for good. A check run and a status of one name stay apart,
// because GitHub requires both.
function latestOfEachName(checks: HeadCheckRun[]): HeadCheckRun[] {
  return checks.filter(
    (check) =>
      !checks.some(
        (other) =>
          other.kind === check.kind && other.name === check.name && isSupersededBy(check, other),
      ),
  );
}

function requiredChecksOfHeadCommit(pr: PullRequest): HeadCheckRun[] {
  return latestOfEachName(pr.headCheckRuns?.filter((check) => check.isRequired) ?? []);
}

const reposWithRequiredChecksOf = new WeakMap<OpenPullRequests, Set<string>>();

// The gathered pull requests are the only evidence of required checks,
// because GitHub shows the rules of a branch to an administrator alone. The
// rules belong to the base branch, which a pull request does not carry here,
// so a pull request against a branch without rules is treated like one
// against a branch that has them.
function hasRepositoryRequiredChecks(
  pr: PullRequest,
  { openPullRequests }: PredicateContext,
): boolean {
  if (!openPullRequests) return false;
  let reposWithRequiredChecks = reposWithRequiredChecksOf.get(openPullRequests);
  if (!reposWithRequiredChecks) {
    reposWithRequiredChecks = new Set(
      openPullRequests.pullRequests
        .filter((other) => requiredChecksOfHeadCommit(other).length > 0)
        .map(repositoryOf),
    );
    reposWithRequiredChecksOf.set(openPullRequests, reposWithRequiredChecks);
  }
  return reposWithRequiredChecks.has(repositoryOf(pr));
}

// Returns undefined when the rollup decides in place of the required checks:
// the checks carry no `isRequired`, or neither the pull request nor a
// gathered pull request of its repository has a required check. The rollup
// covers every check, so a broken PR is not taken for a healthy one.
function decidingRequiredChecks(
  pr: PullRequest,
  context: PredicateContext,
): HeadCheckRun[] | undefined {
  const isGatheredWithIsRequired = pr.headCheckRuns?.some(
    (check) => check.isRequired !== undefined,
  );
  if (!isGatheredWithIsRequired) return undefined;
  const requiredChecks = requiredChecksOfHeadCommit(pr);
  return requiredChecks.length > 0 || hasRepositoryRequiredChecks(pr, context)
    ? requiredChecks
    : undefined;
}

// Whether the only failing checks of a PR with a failing rollup are label
// gates. When headCheckRuns is absent (legacy cache entry), we can't tell —
// treat it as a real CI failure to avoid surfacing broken PRs.
function isLabelOnlyFailureOfRollup(pr: PullRequest): boolean {
  const failingChecks = pr.headCheckRuns?.filter(isFailing);
  // A truncated list cannot support "every failing run is a label gate": the
  // checks we were not shown may include a real failure, and concluding
  // label-only would surface a broken PR as merely needing a label. Treat it
  // the same as absent data — assume a real CI failure.
  return (
    failingChecks !== undefined &&
    pr.headCheckRunsTruncated !== true &&
    areAllLabelGates(failingChecks)
  );
}

function summaryOfNames(checks: HeadCheckRun[]): string {
  const names = checks
    .slice(0, MAX_CHECKS_NAMED_IN_SUMMARY)
    .map((check) => check.name)
    .join(', ');
  const unnamedCount = checks.length - MAX_CHECKS_NAMED_IN_SUMMARY;
  return unnamedCount > 0 ? `${names} and ${unnamedCount} more` : names;
}

function ciFailingOfRollup(pr: PullRequest): BaseFactValue {
  const rollup = pr.statusCheckRollup;
  if (!isRollupFailing(rollup)) {
    return {
      holds: false,
      summary: rollup ? `CI status rollup is ${rollup}` : 'No CI status checks reported',
    };
  }
  return {
    holds: true,
    summary: isLabelOnlyFailureOfRollup(pr)
      ? 'CI only failing on label gate check(s)'
      : `CI status rollup is ${rollup}`,
  };
}

export function ciFailingPredicate(pr: PullRequest, context: PredicateContext): BaseFactValue {
  const requiredChecks = decidingRequiredChecks(pr, context);
  if (requiredChecks === undefined) return ciFailingOfRollup(pr);
  if (requiredChecks.length === 0) {
    return { holds: false, summary: 'No required CI check has reported' };
  }
  const failingChecks = requiredChecks.filter(isFailing);
  if (failingChecks.length === 0) {
    return { holds: false, summary: 'No required CI check is failing' };
  }
  return {
    holds: true,
    summary: areAllLabelGates(failingChecks)
      ? `CI only failing on label gate check(s): ${summaryOfNames(failingChecks)}`
      : `Required CI check(s) failing: ${summaryOfNames(failingChecks)}`,
  };
}

export function labelOnlyFailurePredicate(pr: PullRequest, context: PredicateContext): boolean {
  const requiredChecks = decidingRequiredChecks(pr, context);
  if (requiredChecks === undefined)
    return isRollupFailing(pr.statusCheckRollup) && isLabelOnlyFailureOfRollup(pr);
  return areAllLabelGates(requiredChecks.filter(isFailing));
}

function rollupFailingOfRollup(pr: PullRequest): BaseFactValue {
  const holds = isRollupFailing(pr.statusCheckRollup);
  return {
    holds,
    summary: pr.statusCheckRollup
      ? `CI status rollup is ${pr.statusCheckRollup}`
      : 'No CI status checks reported',
    details: holds ? ROLLUP_FAILING_DETAILS : undefined,
  };
}

// A truncated list may leave out a check that fails, so it decides nothing.
function failingChecksOfCompleteList(pr: PullRequest): HeadCheckRun[] | undefined {
  if (pr.headCheckRuns === undefined || pr.headCheckRunsTruncated === true) return undefined;
  return latestOfEachName(pr.headCheckRuns).filter(isFailing);
}

// GitHub keeps the rollup failing after a failed check passed in a later
// run, so the rollup decides only when the list of checks cannot.
export function rollupFailingPredicate(pr: PullRequest): BaseFactValue {
  const failingChecks = failingChecksOfCompleteList(pr);
  if (failingChecks === undefined) return rollupFailingOfRollup(pr);
  if (failingChecks.length === 0) {
    return { holds: false, summary: 'No CI check is failing', details: undefined };
  }
  return {
    holds: true,
    summary: `CI check(s) failing: ${summaryOfNames(failingChecks)}`,
    details: ROLLUP_FAILING_DETAILS,
  };
}

// The rollup is PENDING while checks of the head commit run, which says
// neither that they fail nor that they pass. EXPECTED does not count: a
// required check that never reports leaves the rollup at EXPECTED for days,
// and a `stale` label that was kept for that time would be old enough to
// close the pull request.
//
// GitHub reports a failing rollup, and not PENDING, while a check is
// running on a commit that has a failed check run.
export function rollupPendingPredicate(pr: PullRequest): boolean {
  return (
    pr.statusCheckRollup === 'PENDING' ||
    (failingChecksOfCompleteList(pr)?.length === 0 && hasUnfinishedCheckRunUnderFailingRollup(pr))
  );
}

// A check run has a conclusion exactly when it has completed. A status
// without one is pending or expected, which the list of checks does not
// tell apart, and neither has a time bound.
export function hasUnfinishedCheckRunUnderFailingRollup(pr: PullRequest): boolean {
  return (
    isRollupFailing(pr.statusCheckRollup) &&
    latestOfEachName(pr.headCheckRuns ?? []).some(
      (check) => check.kind === 'CheckRun' && check.conclusion === null,
    )
  );
}

export function hasChangelogLabelPredicate(pr: PullRequest): boolean {
  return pr.labels.some((label) => label.startsWith(CHANGELOG_LABEL_PREFIX));
}
