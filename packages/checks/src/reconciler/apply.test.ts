import assert from 'node:assert/strict';
import test from 'node:test';

import { announcementMarker, LIFECYCLE_COMMENT_MARKER } from '../policy-comments.js';
import type { OwnedLabel } from '../rules/model.js';
import { DEFAULT_POLICY_AGES } from '../types.js';
import type { PullRequest } from '../types.js';
import { applyChanges, MAX_CHANGES_PER_RUN } from './apply.js';
import type { ChangeWriter, PullRequestRef } from './apply.js';
import { RESOLVED_COMMENT_TEXT } from './plan.js';
import {
  afterPush,
  approvedIssue,
  carrying,
  carryingFor,
  daysAgo,
  HEAD_COMMIT_MARKER,
  NOW,
  pullRequest,
  quietFor,
  unapprovedIssue,
} from './pull-request-fixture.js';
import { reconcile } from './reconcile.js';
import type { Reconciliation } from './reconcile.js';

const noPause = async (): Promise<void> => {};

// A stand-in for GitHub that keeps the pull requests in memory. It makes
// each change as GitHub does: a label change adds a label event, and a new
// comment is one of the bot of GitHub Actions.
class GitHubStandIn implements ChangeWriter {
  now = NOW;
  // The names of the changes, in the order in which the stand-in got them.
  readonly changesReceived: string[] = [];
  // The stand-in refuses the change with this index, counted from zero.
  refusedChange: number | undefined;
  private readonly closedNumbers = new Set<number>();

  constructor(private readonly pullRequests: PullRequest[]) {}

  openPullRequests(): PullRequest[] {
    return this.pullRequests.filter((pr) => !this.closedNumbers.has(pr.number));
  }

  // The author closes the pull request, or a maintainer merges it.
  closedByPerson(number: number): void {
    this.closedNumbers.add(number);
  }

  async isOpen(ref: PullRequestRef): Promise<boolean> {
    return !this.closedNumbers.has(ref.number);
  }

  // What a person sees on each pull request: the texts of its visible
  // comments, whether it is open, and the labels of an open one. The labels
  // of a closed pull request stay as the last run before the closing left
  // them. The reasons that a comment lists are left out, because they
  // depend on which other pull requests were open when it was written.
  visibleState(): unknown {
    return this.pullRequests.map((pr) => ({
      number: pr.number,
      labels: this.closedNumbers.has(pr.number) ? 'closed' : [...pr.labels].sort(),
      visibleComments: pr.comments
        .filter((comment) => !comment.isMinimized)
        .map((comment) =>
          comment
            .body!.split('\n')
            .filter((line) => !line.startsWith('- '))
            .join('\n'),
        ),
      comments: pr.comments.length,
      isOpen: !this.closedNumbers.has(pr.number),
    }));
  }

  private receiveChange(change: string): void {
    if (this.changesReceived.length === this.refusedChange) {
      this.refusedChange = undefined;
      throw new Error('GitHub is unavailable');
    }
    this.changesReceived.push(change);
  }

  private findPullRequest(ref: PullRequestRef): PullRequest {
    return this.pullRequests.find((pr) => pr.number === ref.number)!;
  }

  private findComment(commentId: string): PullRequest['comments'][number] {
    return this.pullRequests
      .flatMap((pr) => pr.comments)
      .find((comment) => comment.id === commentId)!;
  }

  async addLabel(ref: PullRequestRef, label: OwnedLabel): Promise<void> {
    this.receiveChange(`#${ref.number} add label ${label}`);
    const pr = this.findPullRequest(ref);
    pr.labels.push(label);
    pr.labelEvents!.push({ label, event: 'labeled', at: this.now.toISOString() });
  }

  async removeLabel(ref: PullRequestRef, label: OwnedLabel): Promise<void> {
    this.receiveChange(`#${ref.number} remove label ${label}`);
    const pr = this.findPullRequest(ref);
    pr.labels.splice(pr.labels.indexOf(label), 1);
    pr.labelEvents!.push({ label, event: 'unlabeled', at: this.now.toISOString() });
  }

  async createComment(ref: PullRequestRef, body: string): Promise<void> {
    this.receiveChange(`#${ref.number} create comment`);
    const pr = this.findPullRequest(ref);
    pr.comments.push({
      id: `IC_${ref.number}_${pr.comments.length}`,
      author: 'github-actions',
      authorIsBot: true,
      createdAt: this.now.toISOString(),
      body,
      isMinimized: false,
    });
  }

  async editComment(commentId: string, body: string): Promise<void> {
    this.receiveChange(`edit comment ${commentId}`);
    this.findComment(commentId).body = body;
  }

  async minimizeComment(commentId: string): Promise<void> {
    this.receiveChange(`minimize comment ${commentId}`);
    this.findComment(commentId).isMinimized = true;
  }

  async close(ref: PullRequestRef): Promise<void> {
    this.receiveChange(`#${ref.number} close`);
    this.closedNumbers.add(ref.number);
  }
}

function notice(id: string, days: number): PullRequest['comments'][number] {
  return {
    id,
    author: 'github-actions',
    authorIsBot: true,
    createdAt: daysAgo(days),
    body: `${LIFECYCLE_COMMENT_MARKER}\nAn earlier notice.\n${announcementMarker('author_owes_issue')}`,
    isMinimized: false,
  };
}

const withoutIssue = { linkedIssues: [], body: '' };

// One pull request for each path through the difference: a first notice, a
// swap of the flag label, a resolution and a closing.
function gitHubWithSixPullRequests(): GitHubStandIn {
  const author = (number: number): Partial<PullRequest> => ({
    number,
    author: { login: `contributor-${number}`, typename: 'User' },
  });
  return new GitHubStandIn([
    pullRequest({ ...author(1), ...withoutIssue }),
    pullRequest({
      ...author(2),
      ...withoutIssue,
      ...carrying(3, 'unapproved-issue', 'waiting-for-author'),
      comments: [notice('IC_swap', 2)],
    }),
    pullRequest({
      ...author(3),
      linkedIssues: [{ ...approvedIssue, number: 103 }],
      ...carrying(3, 'missing-issue', 'waiting-for-author'),
      comments: [notice('IC_resolved', 2)],
    }),
    pullRequest({
      ...author(4),
      linkedIssues: [{ ...unapprovedIssue, number: 104 }],
      ...quietFor(30),
      ...carryingFor({ 'unapproved-issue': 22, stale: 8, 'waiting-for-author': 22 }),
      comments: [notice('IC_closed', 7)],
    }),
    // Two pull requests of one issue. The closing of the older one takes
    // the reason `duplicate` away from the younger one.
    pullRequest({
      ...author(5),
      linkedIssues: [{ ...unapprovedIssue, number: 105 }],
      ...quietFor(30),
      ...carryingFor({ 'unapproved-issue': 22, stale: 8, 'waiting-for-author': 22 }),
      comments: [notice('IC_older', 7)],
    }),
    pullRequest({
      ...author(6),
      linkedIssues: [{ ...unapprovedIssue, number: 105 }],
      ...quietFor(22),
      ...carryingFor({ 'unapproved-issue': 22, stale: 8, duplicate: 22, 'waiting-for-author': 22 }),
      comments: [notice('IC_younger', 7)],
    }),
  ]);
}

function reconciliationsOf(gitHub: GitHubStandIn): Reconciliation[] {
  return reconcile(
    {
      pullRequests: gitHub.openPullRequests(),
      quotaExemptLogins: new Set(),
      collaborators: { 'example/repo': { maintainer: 'ADMIN' } },
    },
    gitHub.now,
    DEFAULT_POLICY_AGES,
  );
}

// One run in write mode: it derives the changes of the open pull requests
// of the stand-in and applies them.
async function run(gitHub: GitHubStandIn): Promise<number> {
  return (await applyChanges(reconciliationsOf(gitHub), gitHub, noPause)).changesMade;
}

test('a run makes the changes of each pull request in the order of the difference', async () => {
  const gitHub = gitHubWithSixPullRequests();
  await run(gitHub);
  assert.deepEqual(gitHub.changesReceived, [
    '#1 add label missing-issue',
    '#1 add label waiting-for-author',
    '#1 create comment',
    '#2 add label missing-issue',
    '#2 remove label unapproved-issue',
    'edit comment IC_swap',
    '#3 remove label missing-issue',
    '#3 remove label waiting-for-author',
    'edit comment IC_resolved',
    '#4 create comment',
    'minimize comment IC_closed',
    '#4 close',
    '#5 create comment',
    'minimize comment IC_older',
    '#5 close',
    '#6 create comment',
    'minimize comment IC_younger',
    '#6 close',
  ]);
});

test('a run changes no pull request that was closed after the run observed it', async () => {
  const gitHub = gitHubWithSixPullRequests();
  const reconciliations = reconcile(
    { pullRequests: gitHub.openPullRequests(), quotaExemptLogins: new Set() },
    NOW,
    DEFAULT_POLICY_AGES,
  );
  gitHub.closedByPerson(4);
  const applied = await applyChanges(reconciliations, gitHub, noPause);

  assert.deepEqual(
    applied.noLongerOpen.map((pr) => pr.number),
    [4],
  );
  assert.deepEqual(
    gitHub.changesReceived.filter((change) => /#4|IC_closed/.test(change)),
    [],
  );
});

test('the run after a run in write mode finds nothing to change', async () => {
  const gitHub = gitHubWithSixPullRequests();
  await run(gitHub);
  gitHub.now = new Date(NOW.getTime() + 60 * 60 * 1000);
  assert.equal(await run(gitHub), 0);
});

test('a run edits the comment for a problem that comes or goes on the same head commit, also when the problem brings a label', async () => {
  const pr = pullRequest({
    statusCheckRollup: 'FAILURE',
    labels: ['changelog:bugfix-or-minor-feature'],
  });
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  pr.comments.push({
    id: 'request',
    author: 'maintainer',
    authorIsBot: false,
    createdAt: gitHub.now.toISOString(),
  });
  await run(gitHub);
  assert.equal(
    pr.comments[0]!.body,
    `${reconciliationsOf(gitHub)[0]!.plan.comment}\n${HEAD_COMMIT_MARKER}`,
  );
  pr.statusCheckRollup = 'SUCCESS';
  await run(gitHub);

  assert.deepEqual(gitHub.changesReceived, [
    '#1 create comment',
    '#1 add label waiting-for-author',
    'edit comment IC_1_0',
    'edit comment IC_1_0',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('a run edits the comment to the resolved text when nothing is wrong, and back when the problem returns on the same head commit', async () => {
  const pr = pullRequest({
    statusCheckRollup: 'FAILURE',
    labels: ['changelog:bugfix-or-minor-feature'],
  });
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  const noticeOfFailedChecks = pr.comments[0]!.body;
  pr.statusCheckRollup = 'SUCCESS';
  await run(gitHub);
  assert.equal(pr.comments[0]!.body, `${RESOLVED_COMMENT_TEXT}\n${HEAD_COMMIT_MARKER}`);
  assert.equal(await run(gitHub), 0);
  pr.statusCheckRollup = 'FAILURE';
  await run(gitHub);

  assert.equal(pr.comments[0]!.body, noticeOfFailedChecks);
  assert.deepEqual(gitHub.changesReceived, [
    '#1 create comment',
    'edit comment IC_1_0',
    'edit comment IC_1_0',
  ]);
});

test('a conflict that appears on the head commit of the comment gets a new comment once, and the comment that names it is edited', async () => {
  const pr = pullRequest({
    statusCheckRollup: 'FAILURE',
    labels: ['changelog:bugfix-or-minor-feature'],
  });
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  pr.mergeable = 'CONFLICTING';
  await run(gitHub);
  assert.equal(await run(gitHub), 0);
  pr.statusCheckRollup = 'SUCCESS';
  await run(gitHub);
  pr.mergeable = 'MERGEABLE';
  await run(gitHub);
  assert.equal(pr.comments[1]!.body, `${RESOLVED_COMMENT_TEXT}\n${HEAD_COMMIT_MARKER}`);
  pr.mergeable = 'CONFLICTING';
  await run(gitHub);

  assert.deepEqual(gitHub.changesReceived, [
    '#1 create comment',
    '#1 add label waiting-for-author',
    '#1 create comment',
    'minimize comment IC_1_0',
    'edit comment IC_1_1',
    '#1 remove label waiting-for-author',
    'edit comment IC_1_1',
    '#1 add label waiting-for-author',
    '#1 create comment',
    'minimize comment IC_1_1',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('a run after a push that left the pull request without a problem posts no comment, and a problem that appears on the pushed commit gets a new comment', async () => {
  const pr = pullRequest({ mergeable: 'CONFLICTING' });
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  pr.commits = afterPush(pr).commits;
  pr.mergeable = 'MERGEABLE';
  await run(gitHub);
  // The comment still names the head commit whose problem it listed.
  assert.equal(pr.comments[0]!.body, `${RESOLVED_COMMENT_TEXT}\n${HEAD_COMMIT_MARKER}`);
  pr.mergeable = 'CONFLICTING';
  await run(gitHub);

  assert.deepEqual(gitHub.changesReceived, [
    '#1 add label waiting-for-author',
    '#1 create comment',
    '#1 remove label waiting-for-author',
    'edit comment IC_1_0',
    '#1 add label waiting-for-author',
    '#1 create comment',
    'minimize comment IC_1_0',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('an issue that the author comes to owe on the head commit of the comment gets a new comment once, and the comment that names it is edited', async () => {
  const pr = pullRequest({ mergeable: 'CONFLICTING' });
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  // The linked issue loses `help wanted`.
  pr.linkedIssues = [unapprovedIssue];
  await run(gitHub);
  assert.ok(pr.comments[1]!.body!.includes(announcementMarker('author_owes_issue')));
  assert.equal(await run(gitHub), 0);
  pr.mergeable = 'MERGEABLE';
  await run(gitHub);

  assert.deepEqual(gitHub.changesReceived, [
    '#1 add label waiting-for-author',
    '#1 create comment',
    '#1 add label unapproved-issue',
    '#1 create comment',
    'minimize comment IC_1_0',
    'edit comment IC_1_1',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('a push that leaves an owed issue gets one new comment that names the issue, and the later runs edit it', async () => {
  const pr = pullRequest(withoutIssue);
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  pr.commits = afterPush(pr).commits;
  await run(gitHub);
  assert.ok(pr.comments[1]!.body!.includes(announcementMarker('author_owes_issue')));
  assert.equal(await run(gitHub), 0);
  // The author links an issue that no maintainer approved.
  pr.linkedIssues = [unapprovedIssue];
  await run(gitHub);

  assert.deepEqual(gitHub.changesReceived, [
    '#1 add label missing-issue',
    '#1 add label waiting-for-author',
    '#1 create comment',
    '#1 create comment',
    'minimize comment IC_1_0',
    '#1 add label unapproved-issue',
    '#1 remove label missing-issue',
    'edit comment IC_1_1',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('a run after a push posts no comment while the mergeable state is unknown, and the next run posts one comment that names the conflict', async () => {
  const pr = pullRequest(withoutIssue);
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  pr.commits = afterPush(pr).commits;
  pr.mergeable = 'UNKNOWN';
  assert.equal(await run(gitHub), 0);
  pr.mergeable = 'CONFLICTING';
  await run(gitHub);
  assert.ok(pr.comments[1]!.body!.includes(announcementMarker('merge_conflict')));

  assert.deepEqual(gitHub.changesReceived, [
    '#1 add label missing-issue',
    '#1 add label waiting-for-author',
    '#1 create comment',
    '#1 create comment',
    'minimize comment IC_1_0',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('a run adds stale without a comment while the mergeable state is unknown, and the next run posts the new comment', async () => {
  const pr = pullRequest({
    statusCheckRollup: 'FAILURE',
    labels: ['changelog:bugfix-or-minor-feature'],
  });
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  gitHub.now = new Date(NOW.getTime() + 14 * 24 * 60 * 60 * 1000);
  pr.mergeable = 'UNKNOWN';
  await run(gitHub);
  assert.deepEqual(pr.labels, ['changelog:bugfix-or-minor-feature', 'stale']);
  assert.equal(pr.comments.length, 1);
  assert.equal(await run(gitHub), 0);
  pr.mergeable = 'MERGEABLE';
  await run(gitHub);

  assert.deepEqual(gitHub.changesReceived, [
    '#1 create comment',
    '#1 add label stale',
    '#1 create comment',
    'minimize comment IC_1_0',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('a comment that the reconciler posted 30 seconds before stale is no notice of stale, so the run that knows the mergeable state posts a new comment', async () => {
  const secondsAfterNow = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000);
  const pushedAt = new Date(secondsAfterNow(30).getTime() - 14 * 24 * 60 * 60 * 1000);
  const pr = pullRequest({
    createdAt: pushedAt.toISOString(),
    commits: [{ ...pullRequest().commits[0]!, committedDate: pushedAt.toISOString() }],
    statusCheckRollup: 'FAILURE',
    labels: ['changelog:bugfix-or-minor-feature'],
  });
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  gitHub.now = secondsAfterNow(30);
  pr.mergeable = 'UNKNOWN';
  await run(gitHub);
  gitHub.now = secondsAfterNow(40);
  pr.mergeable = 'MERGEABLE';
  await run(gitHub);

  assert.deepEqual(gitHub.changesReceived, [
    '#1 create comment',
    '#1 add label stale',
    '#1 create comment',
    'minimize comment IC_1_0',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('stale that leaves the plan takes its name out of the comment by an edit, so stale that returns gets a new comment', async () => {
  const daysAfterNow = (days: number): Date => new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000);
  const pr = pullRequest({
    ...quietFor(30),
    statusCheckRollup: 'FAILURE',
    labels: ['changelog:bugfix-or-minor-feature'],
  });
  const gitHub = new GitHubStandIn([pr]);
  await run(gitHub);
  assert.ok(pr.comments[0]!.body!.includes(announcementMarker('label:stale')));
  gitHub.now = daysAfterNow(1);
  pr.comments.push({
    id: 'IC_of_author',
    author: 'contributor',
    authorIsBot: false,
    createdAt: gitHub.now.toISOString(),
    body: 'Ping.',
    isMinimized: false,
  });
  await run(gitHub);
  assert.ok(!pr.comments[0]!.body!.includes(announcementMarker('label:stale')));
  gitHub.now = daysAfterNow(16);
  await run(gitHub);

  assert.deepEqual(gitHub.changesReceived, [
    '#1 add label stale',
    '#1 create comment',
    '#1 remove label stale',
    'edit comment IC_1_0',
    '#1 add label stale',
    '#1 create comment',
    'minimize comment IC_1_0',
  ]);
  assert.equal(await run(gitHub), 0);
});

test('a run that GitHub stopped at any change is finished by the next run', async () => {
  const uninterrupted = gitHubWithSixPullRequests();
  const changes = await run(uninterrupted);

  for (let refusedChange = 0; refusedChange < changes; refusedChange++) {
    const gitHub = gitHubWithSixPullRequests();
    gitHub.refusedChange = refusedChange;
    await assert.rejects(
      run(gitHub),
      /failed after \d+ change\(s\) of the run: GitHub is unavailable/,
    );
    gitHub.now = new Date(NOW.getTime() + 60 * 1000);
    await run(gitHub);
    assert.deepEqual(
      gitHub.visibleState(),
      uninterrupted.visibleState(),
      `after a run that stopped at change ${refusedChange}`,
    );
    assert.equal(await run(gitHub), 0);
  }
});

test('a run postpones the pull requests whose changes exceed its limit', async () => {
  const reconciliation = (number: number, changes: number): Reconciliation =>
    ({
      pr: pullRequest({ number }),
      changes: Array.from({ length: changes }, (_, index) => ({
        kind: 'minimize comment',
        id: `IC_${number}_${index}`,
      })),
    }) as Reconciliation;
  const applied = await applyChanges(
    [
      reconciliation(1, MAX_CHANGES_PER_RUN - 1),
      reconciliation(2, 2),
      reconciliation(3, 0),
      reconciliation(4, 1),
    ],
    { isOpen: async () => true, minimizeComment: async () => {} } as unknown as ChangeWriter,
    noPause,
  );
  assert.equal(applied.changesMade, MAX_CHANGES_PER_RUN - 1);
  assert.deepEqual(
    applied.postponed.map((pr) => pr.number),
    [2, 4],
  );
});

test('a run pauses after each change', async () => {
  const gitHub = gitHubWithSixPullRequests();
  let pauses = 0;
  const reconciliations = reconcile(
    { pullRequests: gitHub.openPullRequests(), quotaExemptLogins: new Set() },
    NOW,
    DEFAULT_POLICY_AGES,
  );
  const applied = await applyChanges(reconciliations, gitHub, async () => {
    pauses++;
  });
  assert.equal(pauses, applied.changesMade);
});
