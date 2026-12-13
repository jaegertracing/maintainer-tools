import assert from 'node:assert/strict';
import test from 'node:test';

import { type PullRequest, ruleSet } from '@jaegertracing/maintainer-tools-checks';

import { BUCKET_ORDER, classify, type ClassifyContext } from '../buckets.js';
import { renderHtml } from './html.js';

const now = new Date('2026-09-20T12:00:00Z');

const context: ClassifyContext = {
  viewer: 'maintainer-a',
  maintainers: new Set(['maintainer-a']),
  priorityAuthors: new Set(),
  codeownerPaths: [],
  now,
  ignoreReviewRequestedOnYou: false,
};

function pullRequest(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    repo: { owner: 'acme', name: 'widgets' },
    number: 1,
    title: 'Example PR',
    url: 'https://github.com/acme/widgets/pull/1',
    author: { login: 'contributor', typename: 'User' },
    authorAssociation: 'CONTRIBUTOR',
    isDraft: false,
    mergeable: 'MERGEABLE',
    createdAt: '2026-09-19T12:00:00Z',
    updatedAt: '2026-09-19T18:00:00Z',
    labels: [],
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    files: ['src/example.test.ts'],
    statusCheckRollup: 'SUCCESS',
    commits: [
      {
        sha: 'abc1234',
        messageHeadline: 'Example PR',
        messageBody: 'Signed-off-by: Contributor <contributor@example.com>',
        authorEmail: 'contributor@example.com',
        committedDate: '2026-09-19T18:00:00Z',
        parents: 1,
      },
    ],
    reviewRequests: [],
    reviews: [],
    comments: [],
    body: 'This pull request has a complete description.\n\nCloses #1',
    ...overrides,
  };
}

test('Expand/Collapse All render inside the bucket view, not the header toolbar', () => {
  const html = renderHtml([], {
    viewer: 'maintainer-a',
    now: new Date('2026-09-20T12:00:00Z'),
    authorOpenCounts: new Map(),
  });

  const find = (marker: string): number => {
    const index = html.indexOf(marker);
    assert.notEqual(index, -1, `expected to find marker ${marker}`);
    return index;
  };

  const bucketViewStart = find('id="view-buckets"');
  const tableViewStart = find('id="view-table"');
  const expandIndex = find('id="expand-all"');
  const collapseIndex = find('id="collapse-all"');

  assert.ok(
    expandIndex > bucketViewStart && expandIndex < tableViewStart,
    'Expand All must render inside the bucket view, not the table view',
  );
  assert.ok(
    collapseIndex > bucketViewStart && collapseIndex < tableViewStart,
    'Collapse All must render inside the bucket view, not the table view',
  );
});

test('the summary table renders once, shared above both views', () => {
  const classified = [pullRequest()].map((pr) => classify(pr, context));
  const html = renderHtml(classified, {
    viewer: 'maintainer-a',
    now,
    authorOpenCounts: new Map(),
  });

  const summaryIndex = html.indexOf('<section class="summary">');
  const bucketViewIndex = html.indexOf('id="view-buckets"');

  assert.notEqual(summaryIndex, -1, 'expected a summary section');
  assert.equal(
    html.indexOf('<section class="summary">', summaryIndex + 1),
    -1,
    'expected exactly one summary section',
  );
  assert.ok(
    summaryIndex < bucketViewIndex,
    'the summary must render before the bucket view, not nested inside it',
  );
});

test('dependency bots get their own excluded row and are dropped from the subtotal', () => {
  const classified = [
    pullRequest({ number: 1 }), // fyi — the only PR counted in the subtotal
    pullRequest({ number: 2, isDraft: true }), // hidden
    pullRequest({ number: 3, author: { login: 'renovate-bot', typename: 'User' } }), // dependency-bots
  ].map((pr) => classify(pr, context));

  assert.equal(
    classified[0]?.bucket,
    'fyi',
    'PR #1 must land in fyi for the subtotal assertion below to test anything',
  );

  const html = renderHtml(classified, {
    viewer: 'maintainer-a',
    now,
    authorOpenCounts: new Map(),
  });

  assert.match(
    html,
    /<tr class="grand"><th scope="row">subtotal<\/th><td><a[^>]*data-repo="acme\/widgets"[^>]*data-buckets="([^"]*)"[^>]*>1<\/a><\/td><td class="row-total"><span[^>]*>1<\/span><a[^>]*data-buckets="\1"[^>]*>1<\/a><\/td><\/tr>/,
    'subtotal must count only the fyi PR, and its repo cell selects the same buckets as the row total',
  );
  assert.match(
    html,
    /Dependency bots<span class="note"> \(excluded\)<\/span><\/th><td><a[^>]*data-repo="acme\/widgets"[^>]*data-bucket="Dependency bots"[^>]*>1<\/a><\/td><td class="row-total"><span[^>]*>1<\/span><a[^>]*>1<\/a><\/td><\/tr>/,
    'dependency bots must get their own excluded row, separate from Blocked-on-author',
  );
  assert.match(
    html,
    /Blocked on author<span class="note"> \(excluded\)<\/span><\/th><td><a[^>]*data-repo="acme\/widgets"[^>]*data-bucket="Blocked on author"[^>]*>1<\/a><\/td><td class="row-total"><span[^>]*>1<\/span><a[^>]*>1<\/a><\/td><\/tr>/,
    'Blocked-on-author must still show only the draft PR, not the bot',
  );
  assert.match(
    html,
    /<tr class="all-total"><th scope="row">Total<\/th><td><a[^>]*>3<\/a><\/td><td class="row-total"><span[^>]*>3<\/span><a[^>]*>3<\/a><\/td><\/tr>/,
    'Total must add the subtotal, Blocked-on-author, and Dependency-bots counts back together',
  );
});

test('subtotal/excluded/Total math lines up per repo when only some repos have bots', () => {
  const classified = [
    pullRequest({ number: 1, repo: { owner: 'acme', name: 'widgets' } }), // acme: fyi
    pullRequest({
      number: 2,
      repo: { owner: 'acme', name: 'widgets' },
      author: { login: 'renovate-bot', typename: 'User' },
    }), // acme: dependency-bots
    pullRequest({ number: 3, repo: { owner: 'other', name: 'repo2' } }), // other: fyi
    pullRequest({ number: 4, repo: { owner: 'other', name: 'repo2' }, isDraft: true }), // other: hidden
  ].map((pr) => classify(pr, context));

  const html = renderHtml(classified, {
    viewer: 'maintainer-a',
    now,
    authorOpenCounts: new Map(),
  });

  assert.match(
    html,
    /<tr class="grand"><th scope="row">subtotal<\/th><td><a[^>]*>1<\/a><\/td><td><a[^>]*>1<\/a><\/td><td class="row-total"><span[^>]*>2<\/span><a[^>]*>2<\/a><\/td><\/tr>/,
    'each repo contributes its own fyi PR to the subtotal, in column order',
  );
  assert.match(
    html,
    /Dependency bots<span class="note"> \(excluded\)<\/span><\/th><td><a[^>]*data-repo="acme\/widgets"[^>]*>1<\/a><\/td><td class="zero">0<\/td><td class="row-total"><span[^>]*>1<\/span><a[^>]*>1<\/a><\/td><\/tr>/,
    'only acme/widgets has a dependency-bot PR',
  );
  assert.match(
    html,
    /Blocked on author<span class="note"> \(excluded\)<\/span><\/th><td class="zero">0<\/td><td><a[^>]*data-repo="other\/repo2"[^>]*>1<\/a><\/td><td class="row-total"><span[^>]*>1<\/span><a[^>]*>1<\/a><\/td><\/tr>/,
    'only other/repo2 has a hidden PR',
  );
  assert.match(
    html,
    /<tr class="all-total"><th scope="row">Total<\/th><td><a[^>]*>2<\/a><\/td><td><a[^>]*>2<\/a><\/td><td class="row-total"><span[^>]*>4<\/span><a[^>]*>4<\/a><\/td><\/tr>/,
    "each column's Total is that repo's subtotal plus its own excluded counts, not the other repo's",
  );
});

test('summary label columns count actionable PRs across repos and open the Table view', () => {
  const classified = [
    pullRequest({
      number: 1,
      labels: ['bug', 'area/storage', 'changelog:bugfix-or-minor-feature', 'ci:parallel'],
    }),
    pullRequest({ number: 2, repo: { owner: 'other', name: 'repo2' }, labels: ['Bug'] }),
    pullRequest({ number: 3, isDraft: true, labels: ['bug', 'stale'] }), // hidden
    pullRequest({
      number: 4,
      author: { login: 'renovate-bot', typename: 'User' },
      labels: ['dependencies'],
    }), // dependency-bots
  ].map((pr) => classify(pr, context));
  const html = renderHtml(classified, { viewer: 'maintainer-a', now, authorOpenCounts: new Map() });
  const summary = html.slice(
    html.indexOf('<table class="summary-table">'),
    html.indexOf('</table>', html.indexOf('<table class="summary-table">')),
  );

  assert.match(
    summary,
    /<tr class="groups"><th class="bucket" scope="col" rowspan="2">bucket<\/th><th scope="colgroup" colspan="3">repository<\/th><th scope="colgroup" colspan="2" class="labels">label<\/th><\/tr>/,
    'the header groups the repo columns plus total apart from the label columns',
  );
  assert.match(
    summary,
    /<th scope="col">total<\/th><th scope="col" class="labels">area\/storage<\/th><th scope="col">bug<\/th><\/tr>/,
    'label columns follow the total alphabetically; changelog, ci, stale and bot-only labels are left out',
  );
  assert.match(
    summary,
    /<th scope="row">subtotal<\/th>.*<td class="labels"><a href="#table" data-buckets="([^"]*)" data-label="area\/storage">1<\/a><\/td><td><a href="#table" data-buckets="\1" data-label="bug">2<\/a><\/td><\/tr>/,
    'a subtotal label cell counts the label across repos and spellings in the actionable buckets only',
  );
  assert.match(
    summary,
    /Blocked on author<span class="note"> \(excluded\)<\/span><\/th>.*<td class="zero labels">0<\/td><td><a href="#table" data-buckets="\[&quot;Blocked on author&quot;\]" data-label="bug">1<\/a><\/td><\/tr>/,
    'an excluded row still counts its own labelled PRs',
  );
  assert.match(
    summary,
    /<th scope="row">Total<\/th><td><a href="#repo-acme-widgets" data-repo="acme\/widgets" data-buckets="\[\]">3<\/a><\/td><td><a href="#repo-other-repo2" data-repo="other\/repo2" data-buckets="\[\]">1<\/a><\/td>/,
    'per-repo totals link to the repo heading and select the repo with no bucket filter',
  );
  const totalBug =
    /<th scope="row">Total<\/th>.*<td><a href="#table" data-buckets="([^"]*)" data-label="bug">3<\/a>/.exec(
      summary,
    );
  assert.ok(totalBug, 'the Total row counts the label over every bucket, hidden included');
  assert.equal(
    JSON.parse(totalBug![1]!.replaceAll('&quot;', '"')).length,
    BUCKET_ORDER.length,
    'a Total label cell selects every bucket so the filtered rows match the count',
  );
});

test('summary label columns skip priority labels and count across priority groups', () => {
  const classified = [
    pullRequest({ number: 1, labels: ['priority:high', 'a<b>"c"'] }),
    pullRequest({ number: 2, labels: ['a<b>"c"'] }),
    pullRequest({ number: 3, labels: ['priority:low', 'docs'] }),
  ].map((pr) => classify(pr, context));
  const html = renderHtml(classified, {
    viewer: 'maintainer-a',
    now,
    authorOpenCounts: new Map(),
    priorityLabels: ['priority:high', 'priority:low'],
  });
  const summary = html.slice(
    html.indexOf('<table class="summary-table">'),
    html.indexOf('</table>', html.indexOf('<table class="summary-table">')),
  );
  assert.doesNotMatch(
    summary,
    /<th scope="col"[^>]*>priority:|data-label="priority:/,
    'priority labels already group the Categorized view',
  );
  assert.match(
    summary,
    /<th scope="col" class="labels">a&lt;b&gt;&quot;c&quot;<\/th><th scope="col">docs<\/th><\/tr>/,
    'label names are escaped in the header',
  );
  assert.match(
    summary,
    /<th scope="row">subtotal<\/th>.*data-label="a&lt;b&gt;&quot;c&quot;">2<\/a><\/td><td><a[^>]*data-label="docs">1<\/a><\/td><\/tr>/,
    'a label is counted across the priority groups it is spread over',
  );
});

test('the summary has no label columns when no actionable PR carries a topic label', () => {
  const classified = [
    pullRequest({ number: 1, labels: ['changelog:skip', 'waiting-for-author'] }),
    pullRequest({ number: 2, isDraft: true, labels: ['bug'] }),
  ].map((pr) => classify(pr, context));
  const html = renderHtml(classified, { viewer: 'maintainer-a', now, authorOpenCounts: new Map() });
  const summary = html.slice(
    html.indexOf('<table class="summary-table">'),
    html.indexOf('</table>', html.indexOf('<table class="summary-table">')),
  );
  assert.match(summary, /<thead>\s*<tr><th class="bucket" scope="col">bucket<\/th>/);
  assert.ok(!summary.includes('class="labels"'));
  assert.ok(!summary.includes('data-label='));
});

test('summary totals select matching buckets across repositories in Table view', () => {
  const classified = [
    pullRequest({ number: 1 }),
    pullRequest({ number: 2, repo: { owner: 'other', name: 'repo2' } }),
    pullRequest({ number: 3, isDraft: true }),
    pullRequest({ number: 4, author: { login: 'renovate-bot', typename: 'User' } }),
  ].map((pr) => classify(pr, context));
  const html = renderHtml(classified, { viewer: 'maintainer-a', now, authorOpenCounts: new Map() });
  const summary = html.slice(
    html.indexOf('<table class="summary-table">'),
    html.indexOf('</table>', html.indexOf('<table class="summary-table">')),
  );
  const links = [
    ...summary.matchAll(/<a class="table-total" href="#table" data-buckets="([^"]*)">(\d+)<\/a>/g),
  ];
  assert.equal(links.length, 5);
  const selections = links.map((link) => ({
    buckets: JSON.parse(link[1]!.replaceAll('&quot;', '"')) as string[],
    count: Number(link[2]),
  }));
  assert.deepEqual(selections[0], { buckets: ['Needs triage'], count: 2 });
  assert.equal(selections[1]!.count, 2);
  assert.ok(selections[1]!.buckets.includes('Needs triage'));
  assert.ok(!selections[1]!.buckets.includes('Dependency bots'));
  assert.ok(!selections[1]!.buckets.includes('Blocked on author'));
  assert.deepEqual(selections[2], { buckets: ['Dependency bots'], count: 1 });
  assert.deepEqual(selections[3], { buckets: ['Blocked on author'], count: 1 });
  assert.deepEqual(selections[4], { buckets: [], count: 4 });
});

test('the issue cell links each linked issue and names the other PRs of the same issue', () => {
  const sharedIssue = {
    owner: 'acme',
    repo: 'widgets',
    number: 5,
    state: 'CLOSED' as const,
    labels: [],
    title: 'A <bug>',
    author: 'reporter',
  };
  // An issue of a snapshot file from before the title and the author existed.
  const issueOfOtherRepo = {
    owner: 'acme',
    repo: 'gadgets',
    number: 9,
    state: 'OPEN' as const,
    labels: [],
  };
  const pullRequests = [
    pullRequest({ number: 1, linkedIssues: [sharedIssue, issueOfOtherRepo] }),
    pullRequest({
      number: 2,
      url: 'https://github.com/acme/widgets/pull/2',
      linkedIssues: [sharedIssue],
    }),
  ];
  const openPullRequests = { pullRequests, quotaExemptLogins: new Set<string>() };
  const html = renderHtml(
    pullRequests.map((pr) => classify(pr, { ...context, openPullRequests })),
    { viewer: 'maintainer-a', now, authorOpenCounts: new Map() },
  );

  for (const expected of [
    '<a class="issue-link closed" href="https://github.com/acme/widgets/issues/5"',
    'data-tip="Issue acme/widgets#5 (closed), opened by @reporter: A &lt;bug&gt;">#5</a>',
    'data-tip="Issue acme/gadgets#9 (open)">acme/gadgets#9</a>',
    '<span class="issue-others">other PRs: <a href="https://github.com/acme/widgets/pull/2"',
    '<span class="issue-others">other PRs: <a href="https://github.com/acme/widgets/pull/1"',
  ]) {
    assert.ok(html.includes(expected), expected);
  }
});

test('the chip of a base fact has the description of the fact as its tooltip', () => {
  const pullRequests = [
    pullRequest({ number: 1, mergeable: 'CONFLICTING', body: '' }),
    pullRequest({ number: 2, files: ['src/example.ts'] }),
    pullRequest({ number: 3, linkedIssues: [] }),
  ];
  const contextWithCollaborators: ClassifyContext = {
    ...context,
    openPullRequests: {
      pullRequests,
      quotaExemptLogins: new Set(),
      collaborators: { 'acme/widgets': {} },
    },
  };
  const html = renderHtml(
    pullRequests.map((pr) => classify(pr, contextWithCollaborators)),
    { viewer: 'maintainer-a', now, authorOpenCounts: new Map() },
  );
  const descriptionEmpty = ruleSet.baseFacts.find(({ name }) => name === 'description_empty')!;

  for (const expected of [
    '<span class="flag flag-HIDE" data-tip="The branch of the pull request has a conflict with its base branch.">MERGE-CONFLICT</span>',
    `<span class="flag flag-HIDE" data-tip="${descriptionEmpty.description}">DESCRIPTION-EMPTY</span>`,
    '<span class="flag flag-NO-TESTS" data-tip="The pull request changes source files and no test file,',
    '<span class="flag flag-HIDE" data-tip="PR from an outside contributor links no open `help wanted` issue of the organization and does not carry the `no-issue-needed` label.">NO-APPROVED-ISSUE</span>',
  ]) {
    assert.ok(html.includes(expected), expected);
  }
});
