// The `build` script of the package runs this file before it compiles, so
// that no action bundle is built from a rule set with a violation. The file
// holds no other test, so that no other failure stops the build.

import test from 'node:test';

import { ruleSet } from './policy.js';
import { assertRuleSetIsValid } from './rules/rule-set-check.js';

test('the rule set of the policy has no violation', () => {
  assertRuleSetIsValid(ruleSet);
});
