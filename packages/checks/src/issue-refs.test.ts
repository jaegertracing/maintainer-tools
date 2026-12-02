import assert from 'node:assert/strict';
import test from 'node:test';

import { hasIssueRef, partOfIssueRefs } from './issue-refs.js';
import type { IssueRef } from './types.js';

const REPOSITORY = { owner: 'example', name: 'repo' };

function issue(number: number, repo = 'repo'): IssueRef {
  return { owner: 'example', repo, number };
}

const descriptionsWithPartOfReferences: [name: string, body: string, refs: IssueRef[]][] = [
  ['Part of', 'Part of #12', [issue(12)]],
  ['Towards', 'Towards #12', [issue(12)]],
  ['Updates', 'Updates #12', [issue(12)]],
  ['a keyword in lower case within a sentence', 'This is part of #12.', [issue(12)]],
  ['a colon after the keyword', 'Part of: #12', [issue(12)]],
  ['an issue of another repository', 'Towards example/other#7', [issue(7, 'other')]],
  ['the URL of an issue', 'Part of https://github.com/example/other/issues/7', [issue(7, 'other')]],
  ['several references', 'Part of #12\nUpdates #13', [issue(12), issue(13)]],
  ['one issue named twice', 'Part of #12, towards #12', [issue(12)]],
  ['a closing keyword', 'Fixes #12', []],
  ['a bare mention', 'See #12', []],
  ['a word that ends in the keyword', 'A counterpart of #12', []],
  ['a reference inside an HTML comment', '<!-- Part of #12 -->', []],
  ['a reference below an HTML comment that is not closed', '<!-- template\nPart of #12', []],
  ['the URL of a pull request', 'Part of https://github.com/example/repo/pull/7', []],
  ['the largest number of GraphQL', 'Part of #2147483647', [issue(2147483647)]],
  ['a number above the largest of GraphQL', 'Part of #2147483648, part of #12', [issue(12)]],
  ['a number of 400 digits', `Part of #${'9'.repeat(400)}`, []],
];

for (const [name, body, refs] of descriptionsWithPartOfReferences) {
  test(`the part-of references of a description: ${name}`, () => {
    assert.deepEqual(partOfIssueRefs(body, REPOSITORY), refs);
  });
}

test('a part-of reference is an issue reference for the no_linked_issue check', () => {
  assert.equal(hasIssueRef('Towards #12'), true);
  assert.equal(hasIssueRef('<!-- Towards #12 -->'), false);
});

test('a reference inside a code span or a fenced code block counts', () => {
  for (const [closingReference, partOfReference] of [
    ['`Fixes #12`', '`Part of #12`'],
    ['```\nFixes #12\n```', '```\nPart of #12\n```'],
  ] as const) {
    assert.equal(hasIssueRef(closingReference), true);
    assert.equal(hasIssueRef(partOfReference), true);
    assert.deepEqual(partOfIssueRefs(partOfReference, REPOSITORY), [issue(12)]);
  }
});
