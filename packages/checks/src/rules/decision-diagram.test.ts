import assert from 'node:assert/strict';
import test from 'node:test';

import { ALWAYS_FALSE, ALWAYS_TRUE, DecisionDiagrams } from './decision-diagram.js';

function diagramsOfThreeVariables() {
  const diagrams = new DecisionDiagrams(['draft', 'old', 'pinned']);
  return {
    diagrams,
    draft: diagrams.variable('draft'),
    old: diagrams.variable('old'),
    pinned: diagrams.variable('pinned'),
  };
}

test('two spellings of one formula are the same diagram', () => {
  const { diagrams, draft, old, pinned } = diagramsOfThreeVariables();
  const { and, or, not } = {
    and: diagrams.and.bind(diagrams),
    or: diagrams.or.bind(diagrams),
    not: diagrams.not.bind(diagrams),
  };
  assert.equal(and(draft, old), and(old, draft));
  assert.equal(not(and(draft, old)), or(not(draft), not(old)));
  assert.equal(and(draft, or(old, pinned)), or(and(draft, old), and(pinned, draft)));
  assert.equal(not(not(pinned)), pinned);
  assert.equal(
    diagrams.ifThenElse(draft, old, pinned),
    or(and(draft, old), and(not(draft), pinned)),
  );
  assert.equal(diagrams.anyOf([draft, old, pinned]), or(draft, or(old, pinned)));
  assert.notEqual(and(draft, old), and(draft, pinned));
});

test('a formula that holds for no values is ALWAYS_FALSE, and one that holds for all values is ALWAYS_TRUE', () => {
  const { diagrams, draft, old } = diagramsOfThreeVariables();
  assert.equal(diagrams.and(draft, diagrams.not(draft)), ALWAYS_FALSE);
  assert.equal(diagrams.and(diagrams.and(draft, old), diagrams.not(old)), ALWAYS_FALSE);
  assert.equal(diagrams.anyOf([]), ALWAYS_FALSE);
  assert.equal(diagrams.or(draft, diagrams.not(draft)), ALWAYS_TRUE);
});

test('forAll keeps the values of the other variables for which the formula holds whatever the quantified variables are', () => {
  const { diagrams, draft, old, pinned } = diagramsOfThreeVariables();
  const draftOrOldAndPinned = diagrams.or(draft, diagrams.and(old, pinned));
  assert.equal(diagrams.forAll(draftOrOldAndPinned, ['old']), draft);
  assert.equal(diagrams.forAll(draftOrOldAndPinned, ['draft']), diagrams.and(old, pinned));
  assert.equal(diagrams.forAll(draftOrOldAndPinned, ['draft', 'pinned']), ALWAYS_FALSE);
  assert.equal(diagrams.forAll(draftOrOldAndPinned, []), draftOrOldAndPinned);
  assert.equal(diagrams.forAll(diagrams.or(old, diagrams.not(old)), ['old']), ALWAYS_TRUE);
});

test('substitute replaces all named variables at once', () => {
  const { diagrams, draft, old, pinned } = diagramsOfThreeVariables();
  assert.equal(
    diagrams.substitute(diagrams.and(draft, old), new Map([['old', diagrams.or(old, pinned)]])),
    diagrams.and(draft, diagrams.or(old, pinned)),
  );
  // Replacing one variable after the other would give `old ∧ ¬old`.
  assert.equal(
    diagrams.substitute(
      diagrams.and(draft, diagrams.not(old)),
      new Map([
        ['draft', old],
        ['old', draft],
      ]),
    ),
    diagrams.and(old, diagrams.not(draft)),
  );
  assert.equal(
    diagrams.substitute(
      diagrams.or(draft, pinned),
      new Map([
        ['draft', ALWAYS_FALSE],
        ['pinned', ALWAYS_TRUE],
      ]),
    ),
    ALWAYS_TRUE,
  );
});

test('satisfyingAssignment names values for which the formula holds and leaves out a variable that does not matter', () => {
  const { diagrams, draft, old, pinned } = diagramsOfThreeVariables();
  assert.deepEqual(diagrams.satisfyingAssignment(diagrams.and(draft, diagrams.not(pinned))), {
    draft: true,
    pinned: false,
  });
  assert.deepEqual(diagrams.satisfyingAssignment(ALWAYS_TRUE), {});
  assert.equal(diagrams.satisfyingAssignment(diagrams.and(old, diagrams.not(old))), undefined);
});

test('satisfyingAssignment makes a variable true only when the formula cannot hold with it false, given the values of the earlier variables', () => {
  const { diagrams, draft, old, pinned } = diagramsOfThreeVariables();
  assert.deepEqual(diagrams.satisfyingAssignment(diagrams.or(draft, diagrams.and(old, pinned))), {
    draft: false,
    old: true,
    pinned: true,
  });
});

test('a variable that the diagrams do not have is rejected', () => {
  const { diagrams } = diagramsOfThreeVariables();
  assert.throws(() => diagrams.variable('quiet'), /the diagrams have no variable quiet/);
});
