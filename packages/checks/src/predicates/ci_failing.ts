import type { BaseFactValue } from '../rules/model.js';
import type { HeadCheckRun, OpenPullRequests, PredicateContext, PullRequest } from '../types.js';

// Check names that are purely pre-merge label gates — they fail only because
// a changelog/kind/release label has not been applied yet, which is a
// maintainer responsibility, not a contributor CI failure.
const LABEL_GATE_PATTERNS = [/^check.?label$/i, /^verify.?pr.?label$/i, /^label.?check$/i];

// A maintainer classifies a pull request for the release notes with one
// label that has this prefix, and the label gate of the Jaeger repositories
// fails on a pull request without one.
const CHANGELOG_LABEL_PREFIX = 'changelog:';

// `cancelled`, `action_required`, `skipped` and `stale` are left out, because
// none of them says that the commit is broken.
const FAILING_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure']);

// A later run with one of these conclusions would hide the failed or
// unfinished run before it.
const CONCLUSIONS_THAT_SUPERSEDE_NOTHING = new Set([
  'cancelled',
  'action_required',
  'skipped',
  'stale',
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
  const supersedingChecks = checks.filter(
    (check) =>
      check.conclusion === null || !CONCLUSIONS_THAT_SUPERSEDE_NOTHING.has(check.conclusion),
  );
  return supersedingChecks.filter(
    (check) =>
      !supersedingChecks.some(
        (other) =>
          other.kind === check.kind && other.name === check.name && isSupersededBy(check, other),
      ),
  );
}

function requiredChecksOfHeadCommit(pr: PullRequest): HeadCheckRun[] {
  return latestOfEachName(pr.headCheckRuns?.filter((check) => check.isRequired) ?? []);
}

function hasRequiredCheck(pr: PullRequest): boolean {
  return pr.headCheckRuns?.some((check) => check.isRequired) ?? false;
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
      openPullRequests.pullRequests.filter(hasRequiredCheck).map(repositoryOf),
    );
    reposWithRequiredChecksOf.set(openPullRequests, reposWithRequiredChecks);
  }
  return reposWithRequiredChecks.has(repositoryOf(pr));
}

function decidingRequiredChecks(
  pr: PullRequest,
  context: PredicateContext,
): HeadCheckRun[] | undefined {
  const isGatheredWithIsRequired = pr.headCheckRuns?.some(
    (check) => check.isRequired !== undefined,
  );
  if (!isGatheredWithIsRequired) return undefined;
  return hasRequiredCheck(pr) || hasRepositoryRequiredChecks(pr, context)
    ? requiredChecksOfHeadCommit(pr)
    : undefined;
}

// A cache entry from before `headCheckRuns` existed has no list of checks,
// and a truncated list may leave out a check that fails, so neither decides.
function failingChecksOfCompleteList(pr: PullRequest): HeadCheckRun[] | undefined {
  if (pr.headCheckRuns === undefined || pr.headCheckRunsTruncated === true) return undefined;
  return latestOfEachName(pr.headCheckRuns).filter(isFailing);
}

function summaryOfRollup(pr: PullRequest): string {
  return pr.statusCheckRollup
    ? `CI status rollup is ${pr.statusCheckRollup}`
    : 'No CI status checks reported';
}

function summaryOfNames(checks: HeadCheckRun[]): string {
  const names = checks
    .slice(0, MAX_CHECKS_NAMED_IN_SUMMARY)
    .map((check) => check.name)
    .join(', ');
  const unnamedCount = checks.length - MAX_CHECKS_NAMED_IN_SUMMARY;
  return unnamedCount > 0 ? `${names} and ${unnamedCount} more` : names;
}

function ciFailingOfEveryCheck(pr: PullRequest): BaseFactValue {
  const rollupFails = isRollupFailing(pr.statusCheckRollup);
  const failingChecks = failingChecksOfCompleteList(pr);
  if (failingChecks === undefined) return { holds: rollupFails, summary: summaryOfRollup(pr) };
  if (failingChecks.length === 0) {
    return {
      holds: false,
      summary: rollupFails ? 'No CI check is failing' : summaryOfRollup(pr),
    };
  }
  return {
    holds: true,
    summary: areAllLabelGates(failingChecks)
      ? `CI only failing on label gate check(s): ${summaryOfNames(failingChecks)}`
      : `CI check(s) failing: ${summaryOfNames(failingChecks)}`,
  };
}

export function ciFailingPredicate(pr: PullRequest, context: PredicateContext): BaseFactValue {
  const requiredChecks = decidingRequiredChecks(pr, context);
  if (requiredChecks === undefined) return ciFailingOfEveryCheck(pr);
  if (!hasRequiredCheck(pr)) {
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
  const failingChecks =
    decidingRequiredChecks(pr, context)?.filter(isFailing) ?? failingChecksOfCompleteList(pr);
  return failingChecks !== undefined && areAllLabelGates(failingChecks);
}

function rollupFailingOfRollup(pr: PullRequest): BaseFactValue {
  const holds = isRollupFailing(pr.statusCheckRollup);
  return {
    holds,
    summary: summaryOfRollup(pr),
    details: holds ? ROLLUP_FAILING_DETAILS : undefined,
  };
}

function withoutLabelGates(checks: HeadCheckRun[]): HeadCheckRun[] {
  return checks.filter((check) => !isLabelGate(check.name));
}

// GitHub keeps the rollup failing after a failed check passed in a later
// run, so the rollup decides only when the list of checks cannot.
export function rollupFailingPredicate(pr: PullRequest): BaseFactValue {
  const failingChecks = failingChecksOfCompleteList(pr);
  if (failingChecks === undefined) return rollupFailingOfRollup(pr);
  const failingChecksExceptLabelGates = withoutLabelGates(failingChecks);
  if (failingChecksExceptLabelGates.length === 0) {
    return {
      holds: false,
      summary:
        failingChecks.length > 0
          ? `CI only failing on label gate check(s): ${summaryOfNames(failingChecks)}`
          : 'No CI check is failing',
      details: undefined,
    };
  }
  return {
    holds: true,
    summary: `CI check(s) failing: ${summaryOfNames(failingChecksExceptLabelGates)}`,
    details: ROLLUP_FAILING_DETAILS,
  };
}

// EXPECTED does not count: a required check that never reports leaves the
// rollup at EXPECTED for days, and a `stale` label that was kept for that
// time would be old enough to close the pull request. GitHub reports a
// failing rollup, and not PENDING, while a check is running on a commit
// that has a failed check run.
export function rollupPendingPredicate(pr: PullRequest): boolean {
  const failingChecks = failingChecksOfCompleteList(pr);
  return (
    pr.statusCheckRollup === 'PENDING' ||
    (failingChecks !== undefined &&
      withoutLabelGates(failingChecks).length === 0 &&
      hasUnfinishedCheckRunUnderFailingRollup(pr))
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
