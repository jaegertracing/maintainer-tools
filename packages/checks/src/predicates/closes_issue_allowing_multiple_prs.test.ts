import assert from 'node:assert/strict';
import test from 'node:test';

import type { LinkedIssue, PullRequest } from '../types.js';
import { closesIssueAllowingMultiplePrsPredicate } from './closes_issue_allowing_multiple_prs.js';

function pullRequest(linkedIssues: LinkedIssue[]): PullRequest {
  return {
    repo: { owner: 'jaegertracing', name: 'jaeger-ui' },
    number: 7,
    body: '',
    linkedIssues,
  } as PullRequest;
}

function openIssue(overrides: Partial<LinkedIssue> = {}): LinkedIssue {
  return {
    owner: 'jaegertracing',
    repo: 'jaeger',
    number: 10645,
    state: 'OPEN',
    labels: ['allow-multiple-prs'],
    ...overrides,
  };
}

function evaluate(linkedIssues: LinkedIssue[]) {
  const value = closesIssueAllowingMultiplePrsPredicate(pullRequest(linkedIssues));
  assert.ok(typeof value !== 'boolean');
  return value;
}

function holds(linkedIssues: LinkedIssue[]): boolean {
  return evaluate(linkedIssues).holds;
}

test('closes_issue_allowing_multiple_prs holds for a closing keyword in jaeger-ui to an open allow-multiple issue of jaeger', () => {
  assert.equal(holds([openIssue({ owner: 'jaegertracing', repo: 'jaeger' })]), true);
});

test('closes_issue_allowing_multiple_prs does not hold for a closed allow-multiple issue', () => {
  assert.equal(holds([openIssue({ state: 'CLOSED' })]), false);
});

test('closes_issue_allowing_multiple_prs does not hold for a part-of reference to an open allow-multiple issue', () => {
  assert.equal(holds([openIssue({ isFromPartOfReference: true })]), false);
});

test('closes_issue_allowing_multiple_prs does not hold for an open issue without the label', () => {
  assert.equal(holds([openIssue({ labels: ['bug'] })]), false);
});

test('closes_issue_allowing_multiple_prs does not hold for a PR that closes no issue', () => {
  assert.equal(holds([]), false);
});

test('closes_issue_allowing_multiple_prs gives the details of one issue, with the repository of the issue', () => {
  assert.equal(
    evaluate([openIssue()]).details,
    'Merging this pull request closes jaegertracing/jaeger#10645, which other pull requests can also work on. In the description, write `Part of jaegertracing/jaeger#10645` in place of the closing keyword of each issue. If an issue is linked in the sidebar, also remove that link, or ask a maintainer to remove it.',
  );
});

test('closes_issue_allowing_multiple_prs gives the details of two issues in the plural, with a part-of example for each', () => {
  assert.equal(
    evaluate([openIssue(), openIssue({ number: 10646 })]).details,
    'Merging this pull request closes jaegertracing/jaeger#10645, jaegertracing/jaeger#10646, which other pull requests can also work on. In the description, write `Part of jaegertracing/jaeger#10645`, `Part of jaegertracing/jaeger#10646` in place of the closing keyword of each issue. If issues are linked in the sidebar, also remove those links, or ask a maintainer to remove them.',
  );
});
