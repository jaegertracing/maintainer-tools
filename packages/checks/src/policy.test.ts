import assert from 'node:assert/strict';
import test from 'node:test';

import { baseFactsByCheckId, CHECK_FACTS, ruleSet } from './policy.js';
import { daysOfLabelAge } from './rules/model.js';
import { CHECK_IDS } from './types.js';

test('the base fact of each check is the base fact that has the ID of the check as its name', () => {
  for (const id of CHECK_IDS) assert.equal(CHECK_FACTS[id].name, id);
});

test('a check ID without a base fact is rejected', () => {
  const baseFactsWithoutDcoMissing = ruleSet.baseFacts.filter(({ name }) => name !== 'dco_missing');
  assert.throws(
    () => baseFactsByCheckId(baseFactsWithoutDcoMissing),
    /the check dco_missing has no base fact/,
  );
});

test('the label age of `stale` carries the idleCloseDays of the run as its days', () => {
  const staleLabelOld = ruleSet.baseFacts.find(({ name }) => name === 'stale_label_old')!;
  assert.equal(daysOfLabelAge(staleLabelOld, { idleNoticeDays: 30, idleCloseDays: 10 }), 10);
});

test('the label age of `waiting-for-author` carries the idleNoticeDays of the run as its days', () => {
  const waitingForAuthorLabelOld = ruleSet.baseFacts.find(
    ({ name }) => name === 'waiting_for_author_label_old',
  )!;
  assert.equal(
    daysOfLabelAge(waitingForAuthorLabelOld, { idleNoticeDays: 30, idleCloseDays: 10 }),
    30,
  );
});
