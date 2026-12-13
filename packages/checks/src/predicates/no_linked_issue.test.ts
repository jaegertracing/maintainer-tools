import assert from 'node:assert/strict';
import test from 'node:test';

import type { PullRequest } from '../types.js';
import { noLinkedIssuePredicate } from './no_linked_issue.js';

function noLinkedIssue(labels: string[], body: string) {
  const value = noLinkedIssuePredicate({ labels, body } as PullRequest);
  assert.ok(typeof value !== 'boolean');
  return value;
}

const BODY_WITHOUT_ISSUE_REFERENCE = 'The README did not list the settings of the sampler.';

const labelCases: Array<[string, string[], boolean]> = [
  ['no label', [], true],
  ['the label `docs`', ['docs'], true],
  ['the label `documentation`', ['documentation'], true],
  ['the label `ci`', ['ci'], true],
  ['the label `trivial`', ['trivial'], true],
  ['the label `chore`', ['chore'], true],
  ['the label `no-issue-needed`', ['no-issue-needed'], false],
  ['the label `No-Issue-Needed`, in another letter case', ['No-Issue-Needed'], true],
  ['the labels `no-issue-needed` and `missing-issue`', ['no-issue-needed', 'missing-issue'], true],
];

for (const [caseName, labels, expected] of labelCases) {
  test(`no_linked_issue of a PR without an issue reference and with ${caseName}`, () => {
    assert.equal(noLinkedIssue(labels, BODY_WITHOUT_ISSUE_REFERENCE).holds, expected);
  });
}

test('no_linked_issue does not hold for a PR with an issue reference and the label `docs`', () => {
  assert.equal(noLinkedIssue(['docs'], 'Fixes #123').holds, false);
});

test('no_linked_issue names the label that exempts the PR and tells the author only to link an issue', () => {
  assert.equal(
    noLinkedIssue(['no-issue-needed'], BODY_WITHOUT_ISSUE_REFERENCE).summary,
    'Linked-issue check skipped (`no-issue-needed` label)',
  );
  assert.doesNotMatch(noLinkedIssue([], BODY_WITHOUT_ISSUE_REFERENCE).details!, /label/);
});
