import assert from 'node:assert/strict';
import test from 'node:test';

import type { PullRequest } from '../types.js';
import { descriptionEmptyPredicate } from './description_empty.js';

function descriptionEmpty(body: string): boolean {
  const value = descriptionEmptyPredicate({ body } as PullRequest);
  assert.ok(typeof value !== 'boolean');
  return value.holds;
}

const THIRTY_CHARACTERS = 'x'.repeat(30);

test('description_empty holds for a body of 30 characters inside a closed HTML comment', () => {
  assert.equal(descriptionEmpty(`<!-- ${THIRTY_CHARACTERS} -->`), true);
});

test('description_empty does not hold for a body of 30 characters after an HTML comment that is not closed', () => {
  assert.equal(descriptionEmpty(`<!--${THIRTY_CHARACTERS}`), false);
});
