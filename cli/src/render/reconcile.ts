// The report of a run of the reconciler: the totals of each repository,
// then every pull request that differs from its plan. A run in shadow mode
// changes none of them, and a run in write mode changes them after it wrote
// the report.

import {
  lastActivityByPersonAt,
  OWNED_LABELS,
  policyCommentsOf,
} from '@jaegertracing/maintainer-tools-checks';
import type { Change, PullRequest, Reconciliation } from '@jaegertracing/maintainer-tools-checks';

import { headShaOf } from '../scan.js';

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

function ownedLabelsOf(pr: PullRequest): string[] {
  return OWNED_LABELS.filter((label) => pr.labels.includes(label));
}

function labelList(labels: readonly string[]): string {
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

// The JSON report reads no clock: `observedAt` is the time at which the
// gathering ended, so two runs over one snapshot can be compared byte for
// byte. `updatedAt`, `headSha`, `lastActivityByPersonAt`, `mergeable` and
// `statusCheckRollup` let a reader of two reports tell why a plan changed:
// with the pull request, after an act of a person, or while GitHub had not
// settled the mergeable state or the rollup.
export function renderReconcileJson(
  reconciliations: readonly Reconciliation[],
  now: string,
): string {
  return (
    JSON.stringify(
      reconciliations.map(({ pr, plan, changes }) => ({
        repo: repoOf(pr),
        number: pr.number,
        observedAt: now,
        updatedAt: pr.updatedAt,
        headSha: headShaOf(pr),
        lastActivityByPersonAt: new Date(lastActivityByPersonAt(pr)).toISOString(),
        mergeable: pr.mergeable,
        statusCheckRollup: pr.statusCheckRollup,
        labelsNow: ownedLabelsOf(pr),
        plan,
        changes,
      })),
      null,
      2,
    ) + '\n'
  );
}
