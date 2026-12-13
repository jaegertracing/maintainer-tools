// The report of the `plan-history` command: for each pull request whose
// plan changed between two runs or that has a finding, its plans in write
// mode in the order of the runs and then its findings.

import type { Finding, PlanHistory, ReplayedChange, ReplayedRun } from '../plan-history.js';
import { CHANGE_KINDS, labelList } from './reconcile.js';

function commentPhrase(
  { hasComment, commentText }: ReplayedRun['plan'],
  commentTextOfLineAbove: string | undefined,
): string {
  if (!hasComment) return 'no comment';
  return commentText !== undefined &&
    commentTextOfLineAbove !== undefined &&
    commentTextOfLineAbove !== commentText
    ? 'a comment with another text'
    : 'a comment';
}

function planLine(
  { observedAt, plan }: ReplayedRun,
  runOfLineAbove: ReplayedRun | undefined,
): string {
  return (
    `- ${observedAt}: labels ${labelList(plan.labels)}; ` +
    commentPhrase(plan, runOfLineAbove?.plan.commentText) +
    (plan.shouldClose ? '; closing' : '')
  );
}

function findingLine(finding: Finding): string {
  switch (finding.kind) {
    case 'plan changed':
      return `- The plan changed at ${finding.changedAt}, and \`updatedAt\` and the head commit of the pull request did not.`;
    case 'label flapped':
      return `- \`${finding.label}\` flaps: it was dropped at ${finding.droppedAt} and planned again at ${finding.plannedAgainAt}.`;
    case 'label age restarted':
      return `- \`${finding.label}\` was dropped at ${finding.droppedAt} and planned again at ${finding.plannedAgainAt}, so its age starts again.`;
    case 'closing due':
      return (
        `- A run in write mode would have closed the pull request at ${finding.dueAt}` +
        (finding.label === undefined
          ? '.'
          : `, with \`${finding.label}\` planned since ${finding.plannedSince}.`)
      );
  }
}

function changeCountCell(
  histories: readonly PlanHistory[],
  isPullRequestChanged: boolean,
  kind?: ReplayedChange['kind'],
): string {
  const changesByPullRequest = histories
    .map(({ changes }) =>
      changes.filter(
        (change) =>
          change.isPullRequestChanged === isPullRequestChanged &&
          (kind === undefined || change.kind === kind),
      ),
    )
    .filter((changes) => changes.length > 0);
  return `${changesByPullRequest.flat().length} on ${changesByPullRequest.length} pull request(s)`;
}

function changeLines(histories: readonly PlanHistory[]): string[] {
  const row = (name: string, kind?: ReplayedChange['kind']): string =>
    `| ${name} | ${changeCountCell(histories, true, kind)} | ${changeCountCell(histories, false, kind)} |`;
  const unknownCommentTextCounts = histories
    .map(({ countOfRunsWithUnknownCommentText }) => countOfRunsWithUnknownCommentText)
    .filter((count) => count > 0);
  return [
    '## Changes of the runs in write mode',
    '',
    'The changes that the runs after the first run of each pull request would have made in write mode, without the comments that a run minimizes. A change goes in the "Changed pull request" column when `updatedAt` or the head commit of the pull request differs from the run before.',
    '',
    '| Change | Changed pull request | Unchanged pull request |',
    '| --- | --- | --- |',
    ...CHANGE_KINDS.filter((kind) => kind !== 'minimize comment').map((kind) => row(kind, kind)),
    row('any'),
    '',
    `In ${unknownCommentTextCounts.reduce((sum, count) => sum + count, 0)} run(s) of ${unknownCommentTextCounts.length} pull request(s) an edit of the comment cannot be counted. The report of such a run or of an earlier run plans other labels or another closing than a run in write mode, so the reports do not give the two texts of the comment to compare.`,
    '',
  ];
}

export function renderPlanHistoryMarkdown(histories: readonly PlanHistory[]): string {
  const runs = new Set(
    histories.flatMap(({ entries }) => entries.map((entry) => entry.observedAt)),
  );
  const historiesToPrint = histories.filter(
    ({ runsWithNewPlan, findings }) => runsWithNewPlan.length > 1 || findings.length > 0,
  );
  return [
    '# History of the plans of the reconciler',
    '',
    `${runs.size} run(s), ${histories.length} pull request(s), of which ${historiesToPrint.length} have a plan that changed or a finding.`,
    '',
    ...changeLines(histories),
    ...historiesToPrint.flatMap(({ entries, runsWithNewPlan, findings }) => [
      `## ${entries[0]!.repo}#${entries[0]!.number}`,
      '',
      ...runsWithNewPlan.map((run, index) => planLine(run, runsWithNewPlan[index - 1])),
      '',
      ...(findings.length > 0 ? ['Findings:', '', ...findings.map(findingLine), ''] : []),
    ]),
  ].join('\n');
}
