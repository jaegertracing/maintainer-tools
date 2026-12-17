// `maintainer-tools plan-history` subcommand. It reads the JSON reports that
// runs of the reconciler kept and reports, for each pull request, what a
// run in write mode would have changed from run to run. A shadow run writes no label, so this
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
  wasToldAboutLabelsWithNoticePeriod,
} from '@jaegertracing/maintainer-tools-checks';
import type { Change, OwnedLabel, Plan, RuleSet } from '@jaegertracing/maintainer-tools-checks';
import { renderPlanHistoryMarkdown } from './render/plan-history.js';
import type { ReconcileReportEntry } from './render/reconcile.js';

export const DEFAULT_FLAP_HOURS = 24;

const PLAN_HISTORY_HELP = `Usage: maintainer-tools plan-history <directory> [options]

Read every JSON report of the reconciler under the directory, one for each
run, and print as Markdown what a run in write mode would have changed on
each pull request between the runs, with the findings about those changes.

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
  'isResolvedCommentWithheld' | 'isCommentEditWithheld'
> {
  labels: OwnedLabel[];
  hasComment: boolean;
  shouldClose: boolean;
  // The text of the comment, which the rule set does not give. It is the
  // text of the report when the report plans the labels and the closing of
  // this plan, and it is unknown otherwise, because the text names both.
  commentText?: string;
}

// The newest comment of the reconciler on the pull request. Its text is
// undefined when no report gives it.
interface NewestReconcilerComment {
  text: string | undefined;
  // The commit that the comment names.
  commitSha: string | undefined;
}

type CommentChange = NonNullable<ReturnType<typeof commentDecision>['change']>;

export interface ReplayedRun {
  observedAt: string;
  plan: ReplayedPlan;
  // What the run does with the comment in write mode.
  commentChangeKind?: CommentChange['kind'];
  // The comment that the run leaves on the pull request in write mode. Its
  // text is not the text of the plan when the run makes no change, as with
  // an edit that the plan withholds.
  newestReconcilerComment?: NewestReconcilerComment;
}

// What the history of the plans of one pull request shows about a run in
// write mode. Every time is the `observedAt` of a run.
export type Finding =
  // The run at `changedAt` leaves other labels or another text of the
  // comment on the pull request than the run before, and nothing on the
  // pull request changed between the two runs.
  | { kind: 'unexplained change'; changedAt: string }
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

export interface RunToPrint extends ReplayedRun {
  // Whether the `changes` of the pull request have a new comment of this
  // run, so that the report lists the new comments that its table counts.
  postsNewComment: boolean;
}

export interface PlanHistory {
  // The entries of one pull request, in the order of their runs.
  entries: ReconcileReportEntry[];
  // The runs that the report lists: the first run, every run that leaves
  // other labels, another text of the comment or another closing than the
  // run before, and every run that posts a new comment.
  runsToPrint: RunToPrint[];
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

// The closing is not compared, because it has a finding of its own.
function leavesSameLabelsAndCommentText(left: ReplayedRun, right: ReplayedRun): boolean {
  const leftText = left.newestReconcilerComment?.text;
  const rightText = right.newestReconcilerComment?.text;
  return (
    hasSameLabels(left.plan.labels, right.plan.labels) &&
    (leftText === undefined || rightText === undefined || leftText === rightText)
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

// What a run with `plan` does with the comment in write mode, on a pull
// request with the head commit `headSha` that carries `labelsBefore` and
// the comment `posted`.
function commentChangeOf(
  plan: ReplayedPlan,
  headSha: string | null,
  labelsWithNoticePeriod: ReadonlySet<OwnedLabel>,
  labelsBefore: readonly OwnedLabel[],
  posted: NewestReconcilerComment | undefined,
): CommentChange | undefined {
  return commentDecision(
    {
      ...plan,
      comment: plan.hasComment ? (plan.commentText ?? UNKNOWN_PLANNED_TEXT) : null,
    },
    headSha,
    {
      // A run in write mode posts a new comment in the run that adds a
      // label with a notice period.
      toldAuthorAboutLabelsWithNoticePeriod: wasToldAboutLabelsWithNoticePeriod(
        plan.labels,
        labelsWithNoticePeriod,
        labelsBefore,
        () => posted !== undefined,
      ),
      newestComment: posted && {
        body: posted.text ?? UNKNOWN_POSTED_TEXT,
        isOfReconciler: true,
        isMinimized: false,
        commitSha: posted.commitSha,
      },
    },
  ).change;
}

// The changes of the runs of one pull request in write mode. The first run
// counts no change.
function replayedChangesOf(
  entries: readonly ReconcileReportEntry[],
  runs: readonly ReplayedRun[],
): Pick<PlanHistory, 'changes' | 'countOfRunsWithUnknownCommentText'> {
  const changes: ReplayedChange[] = [];
  let countOfRunsWithUnknownCommentText = 0;
  for (const [index, { observedAt, plan, commentChangeKind }] of runs.entries()) {
    const entry = entries[index]!;
    const entryBefore = entries[index - 1];
    const runBefore = runs[index - 1];
    const labelsBefore = runBefore?.plan.labels ?? [];
    // An edit to the resolved text is certain, because no plan has that text.
    const isEditWithUnknownText =
      commentChangeKind === 'edit comment' &&
      plan.hasComment &&
      (runBefore?.newestReconcilerComment?.text === undefined || plan.commentText === undefined);
    if (entryBefore !== undefined) {
      const kinds: ReplayedChange['kind'][] = [
        ...plan.labels
          .filter((label) => !labelsBefore.includes(label))
          .map(() => 'add label' as const),
        ...labelsBefore
          .filter((label) => !plan.labels.includes(label))
          .map(() => 'remove label' as const),
        ...(commentChangeKind && !isEditWithUnknownText ? [commentChangeKind] : []),
        ...(plan.shouldClose ? ['close' as const] : []),
      ];
      const isPullRequestChanged =
        entryBefore.updatedAt !== entry.updatedAt || entryBefore.headSha !== entry.headSha;
      changes.push(...kinds.map((kind) => ({ kind, changedAt: observedAt, isPullRequestChanged })));
      if (isEditWithUnknownText) countOfRunsWithUnknownCommentText += 1;
    }
    // A run in write mode closes the pull request, so no later run changes it.
    if (plan.shouldClose) break;
  }
  return { changes, countOfRunsWithUnknownCommentText };
}

// The plans of one pull request in write mode and their findings, from its
// entries in the order of their runs. The first run has no run before it,
// so its pull request counts as carrying no label and no comment of the
// reconciler.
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
    const runBefore = runs[index - 1];
    const commentBefore = runBefore?.newestReconcilerComment;
    const commentChange = commentChangeOf(
      plan,
      entry.headSha,
      labelsWithAge,
      planBefore.labels,
      commentBefore,
    );
    const run: ReplayedRun = {
      observedAt,
      plan,
      commentChangeKind: commentChange?.kind,
      newestReconcilerComment: commentChange
        ? {
            text: plan.hasComment ? plan.commentText : commentChange.text,
            commitSha: commentChange.commitSha,
          }
        : commentBefore,
    };
    runs.push(run);
    if (
      entryBefore !== undefined &&
      runBefore !== undefined &&
      entryBefore.updatedAt === entry.updatedAt &&
      entryBefore.headSha === entry.headSha &&
      !leavesSameLabelsAndCommentText(runBefore, run)
    ) {
      findings.push({ kind: 'unexplained change', changedAt: observedAt });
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
      const changesOfRuns = replayedChangesOf(entriesOfPullRequest, runs);
      return {
        entries: entriesOfPullRequest,
        runsToPrint: runs
          .map((run) => ({
            ...run,
            postsNewComment: changesOfRuns.changes.some(
              (change) => change.kind === 'create comment' && change.changedAt === run.observedAt,
            ),
          }))
          .filter((run, index) => {
            const runBefore = runs[index - 1];
            return (
              runBefore === undefined ||
              !leavesSameLabelsAndCommentText(runBefore, run) ||
              runBefore.plan.shouldClose !== run.plan.shouldClose ||
              run.postsNewComment
            );
          }),
        findings,
        ...changesOfRuns,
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
