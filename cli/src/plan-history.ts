// `maintainer-tools plan-history` subcommand. It reads the JSON reports that
// runs of the reconciler kept and reports, for each pull request, how its
// plan changed from run to run. A shadow run writes no label, so this
// history is the only place where a label that would come and go in write
// mode can be seen.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  commentDecision,
  commentFactsOf,
  daysOfLabelAge,
  labelsOfLabelAge,
  OWNED_LABELS,
  plannedOutputsOf,
  ruleSet as policyRuleSet,
  verdictGivenLabels,
  wasToldAboutLabels,
} from '@jaegertracing/maintainer-tools-checks';
import type { Change, OwnedLabel, Plan, RuleSet } from '@jaegertracing/maintainer-tools-checks';
import { renderPlanHistoryMarkdown } from './render/plan-history.js';
import type { ReconcileReportEntry } from './render/reconcile.js';

export const DEFAULT_FLAP_HOURS = 24;

const PLAN_HISTORY_HELP = `Usage: maintainer-tools plan-history <directory> [options]

Read every JSON report of the reconciler under the directory, one for each
run, and print as Markdown how the plan of each pull request changed between
the runs, with the findings about those changes.

Options:
  --flap-hours <n>  A label that is dropped and planned again within this
                    many hours is reported as flapping. Default: ${DEFAULT_FLAP_HOURS}.
  --help            Show this help.
`;

export const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;

// The plan that a run would have had in write mode, where the pull request
// carries the labels of the plan of the run before. The rule set decides it
// from the base facts of the report of the run.
export interface ReplayedPlan extends Pick<
  Plan,
  'authorOwesPush' | 'isResolvedCommentWithheld' | 'isCommentEditWithheld'
> {
  labels: OwnedLabel[];
  hasComment: boolean;
  shouldClose: boolean;
  // The text of the comment, which the rule set does not give. It is the
  // text of the report when the report plans the labels and the closing of
  // this plan, and it is unknown otherwise, because the text names both.
  commentText?: string;
}

export interface ReplayedRun {
  observedAt: string;
  plan: ReplayedPlan;
}

// What the history of the plans of one pull request shows about a run in
// write mode. Every time is the `observedAt` of a run.
export type Finding =
  // The labels or the comment of the plan changed in the run at
  // `changedAt`, and nothing on the pull request did since the run before.
  | { kind: 'plan changed'; changedAt: string }
  // A label whose age no rule reads left the plan and was back within
  // `flapHours`.
  | { kind: 'label flapped'; label: OwnedLabel; droppedAt: string; plannedAgainAt: string }
  // A label whose age a rule reads left the plan and came back, so the
  // age started again.
  | { kind: 'label age restarted'; label: OwnedLabel; droppedAt: string; plannedAgainAt: string }
  // The run at `dueAt` closes the pull request, and the run before it did
  // not. When a label age is old in that run, `label` is its label and
  // `plannedSince` is the run from which the plans have had the label.
  | { kind: 'closing due'; dueAt: string; label?: OwnedLabel; plannedSince?: string };

// A change that the run at `changedAt` would have made in write mode. A
// minimized comment is not among the changes, because how many comments a
// run minimizes depends on the comments that the pull request had before
// the first report.
export interface ReplayedChange {
  kind: Exclude<Change['kind'], 'minimize comment'>;
  changedAt: string;
  // Whether `updatedAt` or the head commit of the pull request differs
  // from the run before.
  isPullRequestChanged: boolean;
}

export interface PlanHistoryOptions {
  flapHours: number;
}

export interface PlanHistory {
  // The entries of one pull request, in the order of their runs.
  entries: ReconcileReportEntry[];
  // The first run, and every run whose plan differs from the plan of the
  // run before.
  runsWithNewPlan: ReplayedRun[];
  findings: Finding[];
  // The changes of the runs after the first run of the pull request.
  changes: ReplayedChange[];
  // The number of those runs whose `changes` may lack an edit of the
  // comment, because the text of the comment before the run or the text
  // that the run plans is unknown.
  countOfRunsWithUnknownCommentText: number;
}

function hasSameLabels(left: readonly OwnedLabel[], right: readonly OwnedLabel[]): boolean {
  return [...left].sort().join() === [...right].sort().join();
}

// `hasComment` is not compared. A run that keeps a label only because the
// pull request carries it plans no comment, and whether such a run takes
// the comment from the pull request is decided by the comparison of the
// plan with the pull request, which the rule set does not hold. The closing is not compared
// either, because it has a finding of its own.
function hasSameLabelsAndCommentText(left: ReplayedPlan, right: ReplayedPlan): boolean {
  return (
    hasSameLabels(left.labels, right.labels) &&
    (left.commentText === undefined ||
      right.commentText === undefined ||
      left.commentText === right.commentText)
  );
}

function hoursBetween(earlier: string, later: string): number {
  return (Date.parse(later) - Date.parse(earlier)) / MILLISECONDS_PER_HOUR;
}

// `commentDecision()` compares texts, so a text that the reports do not
// give gets one of these two. They differ from each other and from every
// text of a report, and the decision is then the one for a changed text.
const UNKNOWN_PLANNED_TEXT = 'unknown text of the plan';
const UNKNOWN_POSTED_TEXT = 'unknown text of the posted comment';

// The changes of the runs of one pull request in write mode, from the plans
// of the replay. The pull request has no comment of the reconciler before
// its first run, which posts the comment of its plan and counts no change.
function replayedChangesOf(
  entries: readonly ReconcileReportEntry[],
  runs: readonly ReplayedRun[],
): Pick<PlanHistory, 'changes' | 'countOfRunsWithUnknownCommentText'> {
  const changes: ReplayedChange[] = [];
  let countOfRunsWithUnknownCommentText = 0;
  // The newest comment of the reconciler that the runs so far left on the
  // pull request. Its text is undefined when no report gives it.
  let posted: { text: string | undefined } | undefined;
  for (const [index, { observedAt, plan }] of runs.entries()) {
    const entry = entries[index]!;
    const entryBefore = entries[index - 1];
    const labelsBefore = runs[index - 1]?.plan.labels ?? [];
    const postedBody = posted && (posted.text ?? UNKNOWN_POSTED_TEXT);
    const { change } = commentDecision(
      {
        ...plan,
        comment: plan.hasComment ? (plan.commentText ?? UNKNOWN_PLANNED_TEXT) : null,
      },
      {
        hasCommentOfReconciler: posted !== undefined,
        // A run in write mode posts its comment in the run that adds a label.
        toldAuthorAboutPlannedLabels: wasToldAboutLabels(
          plan.labels,
          labelsBefore,
          () => posted !== undefined,
        ),
        newestComment:
          postedBody === undefined ? undefined : { body: postedBody, isOfReconciler: true },
        newestVisibleBody: postedBody,
      },
    );
    const isEditWithUnknownText =
      change?.kind === 'edit comment' &&
      (posted?.text === undefined || plan.commentText === undefined);
    if (entryBefore !== undefined) {
      const kinds: ReplayedChange['kind'][] = [
        ...plan.labels
          .filter((label) => !labelsBefore.includes(label))
          .map(() => 'add label' as const),
        ...labelsBefore
          .filter((label) => !plan.labels.includes(label))
          .map(() => 'remove label' as const),
        ...(change && !isEditWithUnknownText ? [change.kind] : []),
        ...(plan.shouldClose ? ['close' as const] : []),
      ];
      const isPullRequestChanged =
        entryBefore.updatedAt !== entry.updatedAt || entryBefore.headSha !== entry.headSha;
      changes.push(...kinds.map((kind) => ({ kind, changedAt: observedAt, isPullRequestChanged })));
      if (isEditWithUnknownText) countOfRunsWithUnknownCommentText += 1;
    }
    // A run in write mode closes the pull request, so no later run changes it.
    if (plan.shouldClose) break;
    if (change) posted = { text: plan.hasComment ? plan.commentText : change.body };
  }
  return { changes, countOfRunsWithUnknownCommentText };
}

// The plans of one pull request in write mode and their findings, from its
// entries in the order of their runs. The first run has no run before it,
// so its pull request counts as carrying no label of the reconciler.
function replayRuns(
  entries: readonly ReconcileReportEntry[],
  { flapHours }: PlanHistoryOptions,
  ruleSet: RuleSet,
): { runs: ReplayedRun[]; findings: Finding[] } {
  const labelAges = ruleSet.baseFacts.filter((baseFact) => baseFact.ageOf.length > 0);
  const labelsWithAge = new Set(labelAges.flatMap(labelsOfLabelAge));
  const runs: ReplayedRun[] = [];
  const findings: Finding[] = [];
  // The run from which the plans have had a label of each label age
  // without a break, by the name of the label age.
  const plannedSinceByLabelAge = new Map<string, string>();
  const droppedAtByLabel = new Map<OwnedLabel, string>();
  let planBefore: ReplayedPlan = {
    labels: [],
    hasComment: false,
    shouldClose: false,
    authorOwesPush: false,
    isResolvedCommentWithheld: false,
    isCommentEditWithheld: false,
  };
  entries.forEach((entry, index) => {
    const { observedAt } = entry;
    const entryBefore = entries[index - 1];
    const isLabelAgeOld: Parameters<typeof verdictGivenLabels>[3] = (labelAge) => {
      const plannedSince = plannedSinceByLabelAge.get(labelAge.name);
      return (
        plannedSince !== undefined &&
        hoursBetween(plannedSince, observedAt) >= daysOfLabelAge(labelAge, entry.ages) * 24
      );
    };
    const verdict = verdictGivenLabels(ruleSet, entry.baseFacts, planBefore.labels, isLabelAgeOld);
    const planOfRuleSet = plannedOutputsOf(verdict);
    const commentText = entry.plan.comment;
    const isPlanOfReport =
      hasSameLabels(planOfRuleSet.labels, entry.plan.labels) &&
      planOfRuleSet.shouldClose === entry.plan.shouldClose;
    const plan: ReplayedPlan = {
      ...planOfRuleSet,
      ...commentFactsOf(verdict),
      ...(isPlanOfReport && commentText !== null ? { commentText } : {}),
    };
    runs.push({ observedAt, plan });
    if (
      entryBefore !== undefined &&
      entryBefore.updatedAt === entry.updatedAt &&
      entryBefore.headSha === entry.headSha &&
      !hasSameLabelsAndCommentText(planBefore, plan)
    ) {
      findings.push({ kind: 'plan changed', changedAt: observedAt });
    }
    for (const label of OWNED_LABELS) {
      if (!plan.labels.includes(label)) {
        if (planBefore.labels.includes(label)) droppedAtByLabel.set(label, observedAt);
        continue;
      }
      const droppedAt = droppedAtByLabel.get(label);
      droppedAtByLabel.delete(label);
      if (droppedAt === undefined) continue;
      if (labelsWithAge.has(label)) {
        findings.push({
          kind: 'label age restarted',
          label,
          droppedAt,
          plannedAgainAt: observedAt,
        });
      } else if (hoursBetween(droppedAt, observedAt) <= flapHours) {
        findings.push({ kind: 'label flapped', label, droppedAt, plannedAgainAt: observedAt });
      }
    }
    if (plan.shouldClose && !planBefore.shouldClose) {
      const oldLabels = labelAges.filter(isLabelAgeOld).flatMap((labelAge) =>
        labelsOfLabelAge(labelAge)
          .filter((label) => planBefore.labels.includes(label))
          .map((label) => ({ label, plannedSince: plannedSinceByLabelAge.get(labelAge.name)! })),
      );
      // A rule can close for a reason that reads no label age, and that
      // closing is reported without a label.
      for (const oldLabel of oldLabels.length > 0 ? oldLabels : [{}]) {
        findings.push({ kind: 'closing due', dueAt: observedAt, ...oldLabel });
      }
    }
    for (const labelAge of labelAges) {
      if (!labelsOfLabelAge(labelAge).some((label) => plan.labels.includes(label))) {
        plannedSinceByLabelAge.delete(labelAge.name);
      } else if (!plannedSinceByLabelAge.has(labelAge.name)) {
        plannedSinceByLabelAge.set(labelAge.name, observedAt);
      }
    }
    planBefore = plan;
  });
  return { runs, findings };
}

// The findings for one pull request, from its entries in the order of
// their runs. The rule set is the one that decides the plans in write
// mode, and a test passes another to show that the findings follow it.
export function findingsOf(
  entries: readonly ReconcileReportEntry[],
  options: PlanHistoryOptions,
  ruleSet: RuleSet = policyRuleSet,
): Finding[] {
  return replayRuns(entries, options, ruleSet).findings;
}

// The history of every pull request of the entries, in the order of the
// repositories and of the numbers.
export function planHistoriesOf(
  entries: readonly ReconcileReportEntry[],
  options: PlanHistoryOptions,
  ruleSet: RuleSet = policyRuleSet,
): PlanHistory[] {
  const entriesByPullRequest = new Map<string, ReconcileReportEntry[]>();
  for (const entry of entries) {
    const pullRequest = `${entry.repo}#${entry.number}`;
    entriesByPullRequest.set(pullRequest, [
      ...(entriesByPullRequest.get(pullRequest) ?? []),
      entry,
    ]);
  }
  return [...entriesByPullRequest.values()]
    .map((entriesOfPullRequest) =>
      entriesOfPullRequest.sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt)),
    )
    .sort(([a], [b]) => a!.repo.localeCompare(b!.repo) || a!.number - b!.number)
    .map((entriesOfPullRequest) => {
      const { runs, findings } = replayRuns(entriesOfPullRequest, options, ruleSet);
      return {
        entries: entriesOfPullRequest,
        runsWithNewPlan: runs.filter(({ plan }, index) => {
          const planBefore = runs[index - 1]?.plan;
          return (
            planBefore === undefined ||
            !hasSameLabelsAndCommentText(planBefore, plan) ||
            planBefore.shouldClose !== plan.shouldClose
          );
        }),
        findings,
        ...replayedChangesOf(entriesOfPullRequest, runs),
      };
    });
}

function positiveNumber(option: string, raw: string | undefined, fallback: number): number {
  const value = raw === undefined ? fallback : Number(raw);
  if (!(value > 0)) throw new Error(`--${option} must be a number above 0 (got "${raw}")`);
  return value;
}

// The evaluator reads a base fact that a report lacks as false, and the
// replay asks for the days of a label age only once its label is planned.
// A report that lacks either is therefore refused when it is read.
function readReport(path: string, ruleSet: RuleSet): ReconcileReportEntry[] {
  const labelAges = ruleSet.baseFacts.filter((baseFact) => baseFact.ageOf.length > 0);
  const text = readFileSync(path, 'utf8');
  let report: Partial<ReconcileReportEntry>[];
  try {
    report = JSON.parse(text) as Partial<ReconcileReportEntry>[];
  } catch (error) {
    throw new Error(`${path} is not valid JSON (${(error as Error).message}).`);
  }
  if (!Array.isArray(report)) {
    throw new Error(`${path} is not a JSON report of \`reconcile\`: it holds no list of entries.`);
  }
  for (const entry of report) {
    const missingField = (['observedAt', 'ages', 'baseFacts'] as const).find(
      (field) => !entry?.[field],
    );
    if (missingField !== undefined) {
      throw new Error(
        `${path} is not a JSON report of \`reconcile\`: an entry has no \`${missingField}\`.`,
      );
    }
    const missingBaseFact = ruleSet.baseFacts.find(
      ({ name }) => typeof entry.baseFacts![name] !== 'boolean',
    );
    if (missingBaseFact !== undefined) {
      throw new Error(
        `${path} is a report of another rule set: the \`baseFacts\` of an entry have no \`${missingBaseFact.name}\`.`,
      );
    }
    for (const labelAge of labelAges) {
      try {
        daysOfLabelAge(labelAge, entry.ages!);
      } catch (error) {
        throw new Error(`${path} is a report of another rule set: ${(error as Error).message}.`);
      }
    }
  }
  return report as ReconcileReportEntry[];
}

function reportPathsUnder(directory: string): string[] {
  let files: string[];
  try {
    files = readdirSync(directory, { recursive: true }) as string[];
  } catch (error) {
    throw new Error(
      `${directory} cannot be read as a directory of JSON reports (${(error as NodeJS.ErrnoException).code}).`,
    );
  }
  const reportPaths = files
    .filter((file) => file.endsWith('.json'))
    .map((file) => join(directory, file));
  if (reportPaths.length === 0) throw new Error(`${directory} holds no JSON report.`);
  return reportPaths;
}

export function runPlanHistory(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      'flap-hours': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  const [directory] = positionals;
  if (values.help) {
    process.stdout.write(PLAN_HISTORY_HELP);
    return;
  }
  if (directory === undefined) {
    process.stderr.write(`plan-history needs a directory of JSON reports.\n${PLAN_HISTORY_HELP}`);
    process.exit(2);
  }
  const entries = reportPathsUnder(directory).flatMap((path) => readReport(path, policyRuleSet));
  process.stdout.write(
    renderPlanHistoryMarkdown(
      planHistoriesOf(entries, {
        flapHours: positiveNumber('flap-hours', values['flap-hours'], DEFAULT_FLAP_HOURS),
      }),
    ),
  );
}
