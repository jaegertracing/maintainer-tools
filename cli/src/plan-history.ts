// `maintainer-tools plan-history` subcommand. It reads the JSON reports that
// runs of the reconciler kept and prints, for each pull request, how its
// plan changed from run to run. A shadow run writes no label, so this
// history is the only place where a label that would come and go in write
// mode can be seen.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { DEFAULT_POLICY_AGES, type PullRequest } from '@jaegertracing/maintainer-tools-checks';

const PLAN_HISTORY_HELP = `Usage: maintainer-tools plan-history <directory> [options]

Read every JSON report of the reconciler under the directory, one for each
run, and print as Markdown how the plan of each pull request changed between
the runs, with the findings about those changes.

Options:
  --flap-hours <n>       A label that is dropped and planned again within
                         this many hours is reported as flapping.
                         Default: 24.
  --idle-close-days <n>  The days after which a pull request with \`stale\`
                         is closed: the \`idle-close-days\` of the runs.
                         Default: ${DEFAULT_POLICY_AGES.idleCloseDays}.
  --help                 Show this help.
`;

const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;

// An observation is what one run decided for one pull request: one entry
// of the JSON report of `reconcile`.
interface PlanObservation {
  repo: string;
  number: number;
  observedAt: string;
  updatedAt: string;
  headSha: string | null;
  mergeable?: PullRequest['mergeable'];
  statusCheckRollup?: PullRequest['statusCheckRollup'];
  plan: { labels: string[]; comment: string | null; shouldClose: boolean };
}

function isUnsettled({ mergeable, statusCheckRollup }: PlanObservation): boolean {
  return (
    mergeable === 'UNKNOWN' || statusCheckRollup === 'PENDING' || statusCheckRollup === 'EXPECTED'
  );
}

interface PlanHistoryOptions {
  flapHours: number;
  idleCloseDays: number;
}

function hoursBetween(earlier: string, later: string): number {
  return (Date.parse(later) - Date.parse(earlier)) / MILLISECONDS_PER_HOUR;
}

function planLine(observation: PlanObservation): string {
  const { labels, comment, shouldClose } = observation.plan;
  const labelList = labels.map((label) => `\`${label}\``).join(', ') || 'no labels';
  return (
    `- ${observation.observedAt}: ${labelList}; ${comment === null ? 'no comment' : 'comment'}` +
    (shouldClose ? '; closing' : '') +
    (isUnsettled(observation) ? ' (GitHub had not settled the mergeable state or the checks)' : '')
  );
}

function isSamePlan(a: PlanObservation['plan'], b: PlanObservation['plan']): boolean {
  return (
    a.comment === b.comment &&
    a.shouldClose === b.shouldClose &&
    [...a.labels].sort().join() === [...b.labels].sort().join()
  );
}

// The Markdown lines for one pull request, from its observations in the
// order of time. The result is empty when the plan never changed and no
// finding applies.
function historyOfPullRequest(
  observations: readonly PlanObservation[],
  { flapHours, idleCloseDays }: PlanHistoryOptions,
): string[] {
  const firstObservation = observations[0]!;
  const planLines = [planLine(firstObservation)];
  const findings: string[] = [];
  // The time of the first run that no longer planned a label, until the
  // label is planned again.
  const droppedAt = new Map<string, string>();
  let staleSince = firstObservation.plan.labels.includes('stale')
    ? firstObservation.observedAt
    : undefined;
  let isClosingReported = false;
  for (let i = 1; i < observations.length; i++) {
    const { plan: planBefore, ...observationBefore } = observations[i - 1]!;
    const { plan, observedAt, updatedAt, headSha, mergeable } = observations[i]!;
    const hasPrChanged =
      updatedAt !== observationBefore.updatedAt || headSha !== observationBefore.headSha;
    const isUnsettledRun = isUnsettled(observations[i]!);
    if (!isSamePlan(planBefore, plan)) {
      planLines.push(planLine(observations[i]!));
      // Nothing on the pull request explains such a change. A deadline, a
      // check, the base branch, the linked issue or another pull request
      // can.
      if (!hasPrChanged && !isUnsettledRun && !isUnsettled(observations[i - 1]!)) {
        findings.push(
          `- The plan changed at ${observedAt}, and \`updatedAt\` and the head commit of the pull request did not.`,
        );
      }
    }
    // The two conditions repeat the rules `stale_kept_while_unsettled` and
    // `waiting_for_author_kept_while_unsettled`, which keep a label that the
    // pull request carries. A shadow run writes no label, so its plan drops
    // the label, and that drop counts for no finding.
    const isKeptInWriteMode = (label: string): boolean =>
      label === 'stale'
        ? isUnsettledRun && !hasPrChanged
        : label === 'waiting-for-author' && mergeable === 'UNKNOWN';
    for (const label of planBefore.labels.filter((label) => !plan.labels.includes(label))) {
      if (!isKeptInWriteMode(label)) droppedAt.set(label, observedAt);
    }
    for (const label of plan.labels.filter((label) => !planBefore.labels.includes(label))) {
      const droppedTime = droppedAt.get(label);
      if (droppedTime === undefined) continue;
      droppedAt.delete(label);
      const dropAndReturnTimes = `dropped at ${droppedTime} and planned again at ${observedAt}`;
      if (label === 'stale') {
        findings.push(
          `- \`stale\` was ${dropAndReturnTimes}, so the days before the closing start again.`,
        );
      } else if (hoursBetween(droppedTime, observedAt) <= flapHours) {
        findings.push(`- \`${label}\` flaps: it was ${dropAndReturnTimes}.`);
      }
    }
    if (!plan.labels.includes('stale')) {
      if (isKeptInWriteMode('stale')) continue;
      staleSince = undefined;
      isClosingReported = false;
    } else {
      staleSince ??= observedAt;
      if (!isClosingReported && hoursBetween(staleSince, observedAt) >= idleCloseDays * 24) {
        findings.push(
          `- \`stale\` was planned from ${staleSince} to ${observedAt} in every run in which GitHub had settled the mergeable state and the checks, so a run in write mode would have closed the pull request.`,
        );
        isClosingReported = true;
      }
    }
  }
  if (planLines.length === 1 && findings.length === 0) return [];
  return [
    `## ${firstObservation.repo}#${firstObservation.number}`,
    '',
    ...planLines,
    '',
    ...(findings.length > 0 ? ['Findings:', '', ...findings, ''] : []),
  ];
}

function renderPlanHistory(
  observations: readonly PlanObservation[],
  options: PlanHistoryOptions,
): string {
  const observationsByPullRequest = new Map<string, PlanObservation[]>();
  for (const observation of observations) {
    const key = `${observation.repo}#${observation.number}`;
    observationsByPullRequest.set(key, [
      ...(observationsByPullRequest.get(key) ?? []),
      observation,
    ]);
  }
  const runs = new Set(observations.map(({ observedAt }) => observedAt));
  const histories = [...observationsByPullRequest.values()]
    .map((observationsOfPullRequest) =>
      observationsOfPullRequest.sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt)),
    )
    .map((observationsOfPullRequest) => historyOfPullRequest(observationsOfPullRequest, options))
    .filter((lines) => lines.length > 0);
  return [
    '# History of the plans of the reconciler',
    '',
    `${runs.size} run(s), ${observationsByPullRequest.size} pull request(s), of which ${histories.length} have a plan that changed or a finding.`,
    '',
    ...histories.flat(),
  ].join('\n');
}

function positiveNumber(option: string, raw: string | undefined, fallback: number): number {
  const value = raw === undefined ? fallback : Number(raw);
  if (!(value > 0)) throw new Error(`--${option} must be a number above 0 (got "${raw}")`);
  return value;
}

export function runPlanHistory(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      'flap-hours': { type: 'string' },
      'idle-close-days': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  const [directory] = positionals;
  if (values.help || directory === undefined) {
    process.stdout.write(PLAN_HISTORY_HELP);
    return;
  }
  const observations = (readdirSync(directory, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.json'))
    .flatMap((file) => {
      const report = JSON.parse(readFileSync(join(directory, file), 'utf8')) as PlanObservation[];
      if (!Array.isArray(report) || report.some(({ observedAt }) => observedAt === undefined)) {
        throw new Error(`${join(directory, file)} is not a JSON report with \`observedAt\`.`);
      }
      return report;
    });
  process.stdout.write(
    renderPlanHistory(observations, {
      flapHours: positiveNumber('flap-hours', values['flap-hours'], 24),
      idleCloseDays: positiveNumber(
        'idle-close-days',
        values['idle-close-days'],
        DEFAULT_POLICY_AGES.idleCloseDays,
      ),
    }),
  );
}
