import assert from 'node:assert/strict';
import test from 'node:test';

import { loadRuleSet } from './evaluate.js';
import { Policy } from './model.js';
import { assertRuleSetIsValid } from './rule-set-check.js';
import { InvalidRuleSetError } from './violations.js';
import type { RuleSetViolationKind } from './violations.js';

// A policy without a violation, with the facts that a seeded case reads.
// Each seeded case below adds one bad rule to the policy.
function validPolicy() {
  const policy = new Policy();
  const dcoMissing = policy.baseFact('dco_missing', () => true, {
    changedBy: 'author',
    description: '',
  });
  const ciFailing = policy.baseFact('ci_failing', () => true, {
    changedBy: 'author',
    description: '',
  });
  const labelOnlyFailure = policy.baseFact('label_only_failure', () => true, {
    changedBy: 'maintainer',
    description: '',
  });
  const quiet = policy.baseFact('quiet', () => true, { changedBy: 'author', description: '' });
  const monthOld = policy.baseFact('month_old', () => true, { changedBy: 'time', description: '' });
  const ciFailingNotLabelOnly = policy
    .derivedFact('ci_failing_not_label_only')
    .when(ciFailing)
    .unless(labelOnlyFailure);
  const blocked = policy.derivedFact('blocked').when(dcoMissing).when(ciFailingNotLabelOnly);
  policy.triageHidden.when(blocked).when(quiet, monthOld);
  policy.weeklyDigest.when(blocked);
  const staleLabelOutput = policy.label('stale').when(quiet);
  const staleLabelOld = policy.labelAge('stale_label_old', {
    of: [staleLabelOutput],
    age: 'idleNoticeDays',
  });
  const quietExpired = policy.derivedFact('quiet_expired').when(quiet, staleLabelOld);
  policy.close.when(quietExpired);
  const missingIssueLabel = policy.label('missing-issue').when(dcoMissing).unless(ciFailing);
  const unapprovedIssueLabel = policy.label('unapproved-issue').when(dcoMissing, ciFailing);
  policy.exclusive(missingIssueLabel, unapprovedIssueLabel);
  const staleLabel = policy.labelCarried('stale_label', { of: staleLabelOutput });
  const mergeableUnknown = policy.baseFact('mergeable_unknown', () => true, {
    changedBy: 'time',
    description: '',
  });
  const staleKept = policy.derivedFact('stale_kept').when(dcoMissing, staleLabel, mergeableUnknown);
  staleLabelOutput.when(staleKept);
  return {
    policy,
    dcoMissing,
    labelOnlyFailure,
    monthOld,
    quiet,
    ciFailingNotLabelOnly,
    blocked,
    staleLabelOutput,
    staleLabelOld,
    quietExpired,
    staleLabel,
    mergeableUnknown,
    staleKept,
  };
}

interface SeededViolation {
  name: string;
  kind: RuleSetViolationKind;
  addBadRule: (valid: ReturnType<typeof validPolicy>) => void;
  // The seeded rule as the error names it.
  ruleInError: string;
}

const SEEDED_VIOLATIONS: readonly SeededViolation[] = [
  {
    name: 'a cycle through a veto',
    kind: 'dependency cycle',
    addBadRule: ({ ciFailingNotLabelOnly, blocked }) => ciFailingNotLabelOnly.unless(blocked),
    ruleInError: 'blocked ⇒ not ci_failing_not_label_only',
  },
  {
    name: 'an output that only time decides',
    kind: 'output that no person can clear',
    addBadRule: ({ policy, monthOld }) => policy.triageHidden.when(monthOld),
    ruleInError: 'month_old ⇒ triage_hidden',
  },
  {
    name: 'a rule that reads a derived fact without a rule',
    kind: 'rule that never holds',
    addBadRule: ({ policy }) => policy.triageHidden.when(policy.derivedFact('needs_issue')),
    ruleInError: 'needs_issue ⇒ triage_hidden',
  },
  {
    name: 'a rule that reads a fact of another policy',
    kind: 'rule that never holds',
    addBadRule: ({ policy }) =>
      policy.triageHidden.when(
        new Policy().baseFact('needs_issue', () => true, { changedBy: 'author', description: '' }),
      ),
    ruleInError: 'needs_issue ⇒ triage_hidden',
  },
  {
    name: 'a reason that reads a label age alone',
    kind: 'rule that reads an output',
    addBadRule: ({ policy, staleLabelOld }) => policy.close.when(staleLabelOld),
    ruleInError: 'stale_label_old ⇒ close',
  },
  {
    name: 'a veto that reads a label age',
    kind: 'rule that reads an output',
    addBadRule: ({ blocked, staleLabelOld, quiet }) => blocked.unless(quiet, staleLabelOld),
    ruleInError: 'quiet ∧ stale_label_old ⇒ not blocked',
  },
  {
    name: 'two exclusive outputs that hold together',
    kind: 'exclusive outputs that both hold',
    addBadRule: ({ policy, quiet }) => policy.label('unapproved-issue').when(quiet),
    ruleInError: 'quiet ⇒ label:unapproved-issue',
  },
  {
    name: 'a deadline that removes the label whose age it reads',
    kind: 'plan that does not converge',
    addBadRule: ({ policy, quietExpired }) => policy.label('stale').unless(quietExpired),
    ruleInError: 'quiet ∧ stale_label_old ⇒ quiet_expired',
  },
  {
    name: 'a deadline that holds after another rule took away the label whose age it reads',
    kind: 'plan that does not converge',
    addBadRule: ({ staleLabelOutput, labelOnlyFailure }) =>
      staleLabelOutput.unless(labelOnlyFailure),
    ruleInError: 'quiet ∧ stale_label_old ⇒ quiet_expired',
  },
  {
    name: 'a veto that names the carried label of its own conclusion',
    kind: 'rule that reads an output',
    addBadRule: ({ staleLabelOutput, staleLabel, mergeableUnknown }) =>
      staleLabelOutput.unless(staleLabel, mergeableUnknown),
    ruleInError: 'stale_label ∧ mergeable_unknown ⇒ not label:stale',
  },
  {
    name: 'a label that its rules add to a quiet pull request and take away once the pull request carries it',
    kind: 'rule that reads an output',
    addBadRule: ({ staleLabelOutput, staleLabel }) => staleLabelOutput.unless(staleLabel),
    ruleInError: 'stale_label ⇒ not label:stale',
  },
  {
    name: 'a reason that reads a carried label alone',
    kind: 'rule that reads an output',
    addBadRule: ({ staleLabelOutput, staleLabel }) => staleLabelOutput.when(staleLabel),
    ruleInError: 'stale_label ⇒ label:stale',
  },
  {
    name: 'a reason that reads a carried label and the age of the same label, and no other fact',
    kind: 'rule that reads an output',
    addBadRule: ({ staleLabelOutput, staleLabel, staleLabelOld }) =>
      staleLabelOutput.when(staleLabel, staleLabelOld),
    ruleInError: 'stale_label ∧ stale_label_old ⇒ label:stale',
  },
  {
    name: 'a reason for another output that reads a carried label',
    kind: 'rule that reads an output',
    addBadRule: ({ policy, staleLabel, mergeableUnknown }) =>
      policy.label('duplicate').when(staleLabel, mergeableUnknown),
    ruleInError: 'stale_label ∧ mergeable_unknown ⇒ label:duplicate',
  },
  {
    name: 'a label that a rule takes away in the run after the one that added it',
    kind: 'plan that does not converge',
    addBadRule: ({ staleLabelOutput, staleKept }) => staleLabelOutput.unless(staleKept),
    ruleInError: 'dco_missing ∧ stale_label ∧ mergeable_unknown ⇒ stale_kept',
  },
  {
    name: 'a rule that holds for no values of the base facts',
    kind: 'rule that never holds',
    addBadRule: ({ policy, ciFailingNotLabelOnly, labelOnlyFailure }) =>
      policy.weeklyDigest.when(ciFailingNotLabelOnly, labelOnlyFailure),
    ruleInError: 'ci_failing_not_label_only ∧ label_only_failure ⇒ weekly_digest',
  },
];

test('the rule-set check accepts a rule set without a violation', () => {
  assertRuleSetIsValid(loadRuleSet(validPolicy().policy));
});

test('the rule-set check accepts a fact that no rule reads', () => {
  const policy = new Policy();
  const quiet = policy.baseFact('quiet', () => true, { changedBy: 'author', description: '' });
  policy.triageHidden.when(quiet);
  policy.baseFact('month_old', () => true, { changedBy: 'time', description: '' });
  policy.derivedFact('blocked').when(quiet);
  assertRuleSetIsValid(loadRuleSet(policy));
});

test('the rule-set check rejects a derived fact that never holds', () => {
  const policy = new Policy();
  const quiet = policy.baseFact('quiet', () => true, { changedBy: 'author', description: '' });
  policy.derivedFact('blocked').when(quiet).unless(quiet);
  assert.throws(
    () => assertRuleSetIsValid(loadRuleSet(policy)),
    (error: unknown) => {
      assert.ok(error instanceof InvalidRuleSetError);
      assert.deepEqual(error.violations, [
        {
          kind: 'rule that never holds',
          rules: ['quiet ⇒ blocked', 'quiet ⇒ not blocked'],
          detail: 'blocked holds for no values of the base facts',
        },
      ]);
      return true;
    },
  );
});

test('the rule-set check rejects an output whose one reason reads only base facts that time changes', () => {
  const policy = new Policy();
  const quiet = policy.baseFact('quiet', () => true, { changedBy: 'time', description: '' });
  const monthOld = policy.baseFact('month_old', () => true, { changedBy: 'time', description: '' });
  policy.triageHidden.when(monthOld, quiet);
  assert.throws(
    () => assertRuleSetIsValid(loadRuleSet(policy)),
    (error: unknown) => {
      assert.ok(error instanceof InvalidRuleSetError);
      assert.deepEqual(
        error.violations.map(({ kind, rules }) => ({ kind, rules })),
        [{ kind: 'output that no person can clear', rules: ['month_old ∧ quiet ⇒ triage_hidden'] }],
      );
      return true;
    },
  );
});

test('the rule-set check reports an output that no person can clear and a rule of the same output that never holds', () => {
  const policy = new Policy();
  const monthOld = policy.baseFact('month_old', () => true, { changedBy: 'time', description: '' });
  const ciFailing = policy.baseFact('ci_failing', () => true, {
    changedBy: 'author',
    description: '',
  });
  const labelOnlyFailure = policy.baseFact('label_only_failure', () => true, {
    changedBy: 'maintainer',
    description: '',
  });
  const ciFailingNotLabelOnly = policy
    .derivedFact('ci_failing_not_label_only')
    .when(ciFailing)
    .unless(labelOnlyFailure);
  policy.triageHidden.when(monthOld).when(ciFailingNotLabelOnly, labelOnlyFailure);
  assert.throws(
    () => assertRuleSetIsValid(loadRuleSet(policy)),
    (error: unknown) => {
      assert.ok(error instanceof InvalidRuleSetError);
      assert.deepEqual(error.violations, [
        {
          kind: 'output that no person can clear',
          rules: ['month_old ⇒ triage_hidden'],
          detail:
            'triage_hidden holds for month_old=yes ci_failing=no label_only_failure=no, and it holds for every value of the base facts that the author or a maintainer can change (ci_failing, label_only_failure)',
        },
        {
          kind: 'rule that never holds',
          rules: ['ci_failing_not_label_only ∧ label_only_failure ⇒ triage_hidden'],
          detail: 'a rule for triage_hidden holds for no values of the base facts',
        },
      ]);
      return true;
    },
  );
});

test('the check of the rules that never hold reuses the verdicts of an output', () => {
  const policy = new Policy();
  const quiet = policy.baseFact('quiet', () => true, { changedBy: 'author', description: '' });
  policy.triageHidden.when(quiet);
  const ruleSet = loadRuleSet(policy);
  let evaluatedCombinationCount = 0;
  assertRuleSetIsValid({
    ...ruleSet,
    evaluateBaseFacts(hypotheticalPullRequests) {
      evaluatedCombinationCount += hypotheticalPullRequests.length;
      return ruleSet.evaluateBaseFacts(hypotheticalPullRequests);
    },
  });
  assert.equal(evaluatedCombinationCount, 2);
});

// The check enumerates `label:stale` and `close` as one group and passes
// every label of the first plan to `planGivenLabels()`. The first plan of a
// quiet pull request has `waiting-for-author`, so the carried label
// `waiting_for_author_label`, which is outside the group, becomes true. The
// expected violation is the one that the same bad rule gives without that
// carried label.
test('the rule-set check reports the same violation for a group when a carried label of another group becomes true', () => {
  const { policy, quiet, mergeableUnknown, staleLabelOutput, staleKept } = validPolicy();
  const waitingLabelOutput = policy.label('waiting-for-author').when(quiet);
  const waitingLabel = policy.labelCarried('waiting_for_author_label', {
    of: waitingLabelOutput,
  });
  waitingLabelOutput.when(waitingLabel, mergeableUnknown);
  staleLabelOutput.unless(staleKept);
  assert.throws(
    () => assertRuleSetIsValid(loadRuleSet(policy)),
    (error: unknown) => {
      assert.ok(error instanceof InvalidRuleSetError);
      assert.deepEqual(
        error.violations.filter(({ kind }) => kind === 'plan that does not converge'),
        [
          {
            kind: 'plan that does not converge',
            rules: ['dco_missing ∧ stale_label ∧ mergeable_unknown ⇒ stale_kept'],
            detail:
              'quiet=yes dco_missing=yes stale_label=no mergeable_unknown=yes stale_label_old=no gives the plan [label:stale], and after the labels of that plan are applied, which gives stale_label=yes, it gives []',
          },
        ],
      );
      return true;
    },
  );
});

for (const seeded of SEEDED_VIOLATIONS) {
  test(`the rule-set check rejects ${seeded.name}`, () => {
    const valid = validPolicy();
    seeded.addBadRule(valid);
    assert.throws(
      () => assertRuleSetIsValid(loadRuleSet(valid.policy)),
      (error: unknown) => {
        assert.ok(error instanceof InvalidRuleSetError);
        const ofSeededKind = error.violations.filter((violation) => violation.kind === seeded.kind);
        assert.ok(
          ofSeededKind.some((violation) => violation.rules.includes(seeded.ruleInError)),
          `no "${seeded.kind}" names ${seeded.ruleInError} in:\n${error.message}`,
        );
        return true;
      },
    );
  });
}
