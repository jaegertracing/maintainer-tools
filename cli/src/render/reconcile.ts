// The report of a run of the reconciler: the totals of each repository,
// then every pull request that differs from its plan. A run in shadow mode
// changes none of them, and a run in write mode changes them after it wrote
// the report.

import {
  headShaOf,
  lastActivityByPersonAt,
  OWNED_LABELS,
  policyCommentsOf,
} from '@jaegertracing/maintainer-tools-checks';
import type {
  BaseFacts,
  Change,
  OwnedLabel,
  Plan,
  PolicyAges,
  PullRequest,
  Reconciliation,
} from '@jaegertracing/maintainer-tools-checks';

const CHANGE_KINDS: readonly Change['kind'][] = [
  'add label',
  'remove label',
  'create comment',
  'edit comment',
  'minimize comment',
  'close',
];

function printChange(change: Change): string {
  switch (change.kind) {
    case 'add label':
    case 'remove label':
      return `${change.kind} \`${change.label}\``;
    case 'edit comment':
    case 'minimize comment':
      return `${change.kind} ${change.id}`;
    default:
      return change.kind;
  }
}

function repoOf(pr: PullRequest): string {
  return `${pr.repo.owner}/${pr.repo.name}`;
}

function ownedLabelsOf(pr: PullRequest): OwnedLabel[] {
  return OWNED_LABELS.filter((label) => pr.labels.includes(label));
}

export function labelList(labels: readonly string[]): string {
  return labels.map((label) => `\`${label}\``).join(', ') || 'none';
}

function byRepository(reconciliations: readonly Reconciliation[]): Map<string, Reconciliation[]> {
  const groups = new Map<string, Reconciliation[]>();
  for (const reconciliation of reconciliations) {
    const repo = repoOf(reconciliation.pr);
    groups.set(repo, [...(groups.get(repo) ?? []), reconciliation]);
  }
  return groups;
}

// A write run writes the report before it makes the changes, so its report
// is the plan of the run and cannot say what the run made.
export function reportHeading(isWriteRun: boolean): { title: string; status: string } {
  return isWriteRun
    ? {
        title: 'Write run of the reconciler',
        status:
          'The run makes these changes after it writes this report, except on a pull request that it leaves to the next run or that is no longer open. Its log says how many it made.',
      }
    : { title: 'Shadow run of the reconciler', status: 'Nothing was changed on GitHub.' };
}

export function renderReconcileMarkdown(
  reconciliations: readonly Reconciliation[],
  now: string,
  isWriteRun: boolean,
): string {
  const { title, status } = reportHeading(isWriteRun);
  const lines = [`# ${title}`, '', `Observed at ${now}. ${status}`, ''];
  for (const [repo, ofRepo] of byRepository(reconciliations)) {
    const changed = ofRepo.filter(({ changes }) => changes.length > 0);
    const count = (kind: Change['kind']): number =>
      ofRepo.flatMap(({ changes }) => changes).filter((change) => change.kind === kind).length;
    lines.push(
      `## ${repo}`,
      '',
      `Open pull requests: ${ofRepo.length}, of which ${changed.length} differ from the plan.`,
      '',
      '| Change | Count |',
      '| --- | --- |',
      ...CHANGE_KINDS.map((kind) => `| ${kind} | ${count(kind)} |`),
      '',
    );
    for (const { pr, plan, changes } of changed) {
      lines.push(
        `### [#${pr.number}](${pr.url}) by ${pr.author?.login ?? 'a deleted account'}`,
        '',
        `- Labels now: ${labelList(ownedLabelsOf(pr))}`,
        `- Labels planned: ${labelList(plan.labels)}`,
        `- Changes: ${changes.map(printChange).join('; ')}`,
        ...Object.entries(plan.reasons).map(
          ([output, reasons]) => `- Reason for \`${output}\`: ${reasons.join('; ')}`,
        ),
        `- Last activity by a person: ${new Date(lastActivityByPersonAt(pr)).toISOString()}`,
        `- Policy comments now: ${
          policyCommentsOf(pr)
            .map(
              (comment) =>
                `${comment.isOfReconciler ? 'reconciler' : 'replaced action'} of ${comment.createdAt}`,
            )
            .join(', ') || 'none'
        }`,
        '',
      );
      const commentChange = changes.find(
        (change) => change.kind === 'create comment' || change.kind === 'edit comment',
      );
      if (commentChange) {
        lines.push(
          commentChange.kind === 'create comment'
            ? 'Comment that would be posted:'
            : 'Text that the existing comment would be edited to:',
          '',
          ...commentChange.body.split('\n').map((line) => `> ${line}`),
          '',
        );
      }
    }
  }
  return lines.join('\n');
}

// One entry of the JSON report: what one run decided for one pull request.
// A program that compares the reports of several runs reads this shape.
export interface ReconcileReportEntry {
  repo: string;
  number: number;
  // The time at which the gathering of the run ended.
  observedAt: string;
  // `updatedAt` and `headSha` are the same in two runs between which
  // nobody changed the pull request.
  updatedAt: string;
  headSha: string | null;
  // The ages of the run, from which `daysOfLabelAge()` gives the days of
  // a label age.
  ages: PolicyAges;
  labelsNow: OwnedLabel[];
  // The value of every base fact of the rule set, by the name of the fact,
  // as `Reconciliation.baseFacts` defines them.
  baseFacts: BaseFacts;
  // The plan without `isResolvedCommentWithheld`, because the changes
  // already show whether a comment is posted.
  plan: Pick<Plan, 'labels' | 'comment' | 'shouldClose' | 'authorOwesPush' | 'reasons'>;
  changes: Change[];
}

// The JSON report reads no clock, so two runs over one snapshot write the
// same bytes.
export function renderReconcileJson(
  reconciliations: readonly Reconciliation[],
  now: string,
  ages: PolicyAges,
): string {
  const entries: ReconcileReportEntry[] = reconciliations.map(
    ({ pr, plan, baseFacts, changes }) => ({
      repo: repoOf(pr),
      number: pr.number,
      observedAt: now,
      updatedAt: pr.updatedAt,
      headSha: headShaOf(pr),
      ages,
      labelsNow: ownedLabelsOf(pr),
      baseFacts,
      plan: {
        labels: plan.labels,
        comment: plan.comment,
        shouldClose: plan.shouldClose,
        authorOwesPush: plan.authorOwesPush,
        reasons: plan.reasons,
      },
      changes,
    }),
  );
  return JSON.stringify(entries, null, 2) + '\n';
}
