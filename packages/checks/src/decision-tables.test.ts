// The decision tables in `docs/decision-tables/` show which base facts
// lead to each output, and the README beside them says who reads them and
// how. No tool reads the tables, so their generator is in this test and not
// in the package. The test writes the tables and `rules.md` when
// `UPDATE_DECISION_TABLES` is set, as `pnpm run decision-tables` does.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ruleSet as checksRuleSet } from './policy.js';
import type { RuleSet } from './rules/evaluate.js';
import { isSameConclusion, OutputName, premiseText, ruleText } from './rules/model.js';
import type { Conclusion, Rule } from './rules/model.js';
import { allPossibleBaseFacts, baseFactsAffecting } from './rules/rule-set-check.js';

const DECISION_TABLES_DIRECTORY = fileURLToPath(
  new URL('../../../docs/decision-tables/', import.meta.url),
);
const README_FILE = 'README.md';
const RULES_LISTING_FILE = 'rules.md';

// A "merged row" is one row of a decision table. It stands for a set of
// combinations of base-fact values, and it is written with one character for
// each base fact: `1` and `0` fix the value of the base fact, and `-` leaves
// it free.
type MergedRow = string;

const CHARACTERS_OF_MERGED_ROW = '01-';
const FREE_DIGIT = CHARACTERS_OF_MERGED_ROW.indexOf('-');
const OutputValue = { Unknown: 0, No: 1, Yes: 2, Both: 3 };

// `mergedRows()` returns merged rows that together cover every combination,
// and the output has one value within each. It splits a merged row in which
// the output has both values on one base fact, choosing the base fact that
// gives the fewest merged rows.
//
// Inside, a merged row is a number with one digit in base 3 for each base
// fact, and what is known of a merged row is kept in arrays that the number
// indexes. An output of 16 base facts has 3^16 merged rows, which is more
// entries than a Map holds.
function mergedRows(
  baseFactCount: number,
  holdsByCombination: Map<MergedRow, boolean>,
): MergedRow[] {
  const placeValues = Array.from({ length: baseFactCount }, (_, index) => 3 ** index);
  const digitAt = (mergedRowNumber: number, index: number): number =>
    Math.floor(mergedRowNumber / placeValues[index]!) % 3;
  const withBaseFactValue = (mergedRowNumber: number, index: number, value: 0 | 1): number =>
    mergedRowNumber - (FREE_DIGIT - value) * placeValues[index]!;
  const freeBaseFactIndices = (mergedRowNumber: number): number[] =>
    placeValues.flatMap((_, index) =>
      digitAt(mergedRowNumber, index) === FREE_DIGIT ? [index] : [],
    );
  const numberOf = (mergedRow: MergedRow): number =>
    [...mergedRow].reduce(
      (sum, character, index) =>
        sum + CHARACTERS_OF_MERGED_ROW.indexOf(character) * placeValues[index]!,
      0,
    );
  const textOf = (mergedRowNumber: number): MergedRow =>
    placeValues
      .map((_, index) => CHARACTERS_OF_MERGED_ROW[digitAt(mergedRowNumber, index)])
      .join('');

  const mergedRowCount = 3 ** baseFactCount;
  const outputValues = new Uint8Array(mergedRowCount);
  for (const [combination, holds] of holdsByCombination) {
    outputValues[numberOf(combination)] = holds ? OutputValue.Yes : OutputValue.No;
  }
  const outputValueIn = (mergedRowNumber: number): number => {
    if (outputValues[mergedRowNumber] === OutputValue.Unknown) {
      const index = freeBaseFactIndices(mergedRowNumber)[0]!;
      const whenTrue = outputValueIn(withBaseFactValue(mergedRowNumber, index, 1));
      const whenFalse = outputValueIn(withBaseFactValue(mergedRowNumber, index, 0));
      outputValues[mergedRowNumber] = whenTrue === whenFalse ? whenTrue : OutputValue.Both;
    }
    return outputValues[mergedRowNumber]!;
  };
  // `splitCounts` holds the fewest merged rows that a merged row with both
  // output values splits into, and `splitIndices` holds the base fact of
  // that split.
  const splitCounts = new Uint32Array(mergedRowCount);
  const splitIndices = new Uint8Array(mergedRowCount);
  const mergedRowCountOf = (mergedRowNumber: number): number => {
    if (outputValueIn(mergedRowNumber) !== OutputValue.Both) return 1;
    if (splitCounts[mergedRowNumber] === 0) {
      let bestSplit = { count: Infinity, index: -1 };
      for (const index of freeBaseFactIndices(mergedRowNumber)) {
        const count =
          mergedRowCountOf(withBaseFactValue(mergedRowNumber, index, 1)) +
          mergedRowCountOf(withBaseFactValue(mergedRowNumber, index, 0));
        if (count < bestSplit.count) bestSplit = { count, index };
      }
      splitCounts[mergedRowNumber] = bestSplit.count;
      splitIndices[mergedRowNumber] = bestSplit.index;
    }
    return splitCounts[mergedRowNumber]!;
  };
  const mergedRowsOf = (mergedRowNumber: number): number[] => {
    if (mergedRowCountOf(mergedRowNumber) === 1) return [mergedRowNumber];
    const index = splitIndices[mergedRowNumber]!;
    return [
      ...mergedRowsOf(withBaseFactValue(mergedRowNumber, index, 1)),
      ...mergedRowsOf(withBaseFactValue(mergedRowNumber, index, 0)),
    ];
  };
  return mergedRowsOf(mergedRowCount - 1).map(textOf);
}

// Returns the rules of the derived facts among `facts`, and of the derived
// facts that those rules read.
function rulesOfDerivedFacts(ruleSet: RuleSet, facts: readonly string[]): Rule[] {
  const rulesForDerivedFacts = ruleSet.rules.filter(
    (rule) => rule.conclusion.kind === 'derived fact',
  );
  const derivedFacts = new Set<string>();
  const visitFact = (fact: string): void => {
    const rules = rulesForDerivedFacts.filter((rule) => rule.conclusion.name === fact);
    if (rules.length === 0 || derivedFacts.has(fact)) return;
    derivedFacts.add(fact);
    for (const rule of rules) rule.premises.forEach(visitFact);
  };
  facts.forEach(visitFact);
  return rulesForDerivedFacts.filter((rule) => derivedFacts.has(rule.conclusion.name));
}

function decisionTable(ruleSet: RuleSet, output: OutputName): string {
  const conclusion: Conclusion = { kind: 'output', name: output };
  const baseFactNames = baseFactsAffecting(ruleSet.rules, conclusion);
  const combinations = allPossibleBaseFacts(baseFactNames);
  const verdicts = ruleSet.evaluateBaseFacts(combinations);
  const combinationKeys = combinations.map((baseFacts) =>
    baseFactNames.map((name) => (baseFacts[name] ? '1' : '0')).join(''),
  );
  const verdictByCombination = new Map(
    combinationKeys.map((combinationKey, index) => [combinationKey, verdicts[index]!]),
  );
  const holdsByCombination = new Map(
    combinationKeys.map((combinationKey, index) => [
      combinationKey,
      verdicts[index]!.outputsThatHold.includes(output),
    ]),
  );
  const cellOf = { '1': 'yes', '0': 'no', '-': '-' } as Record<string, string>;
  const premiseTextsInTable = new Set<string>();
  const tableLines = mergedRows(baseFactNames.length, holdsByCombination).map((mergedRow) => {
    const verdict = verdictByCombination.get(mergedRow.replaceAll('-', '0'))!;
    const reasons = verdict.reasons(conclusion);
    const vetoes = verdict.vetoes(conclusion);
    for (const text of [...reasons, ...vetoes]) premiseTextsInTable.add(text);
    const cells = [
      ...[...mergedRow].map((character) => cellOf[character]),
      verdict.outputsThatHold.includes(output) ? '**yes**' : 'no',
      reasons.join('<br>'),
      vetoes.join('<br>'),
    ];
    return `| ${cells.join(' | ')} |`;
  });
  const derivedFactRules = rulesOfDerivedFacts(
    ruleSet,
    ruleSet.rules
      .filter(
        (rule) =>
          isSameConclusion(rule.conclusion, conclusion) &&
          premiseTextsInTable.has(premiseText(rule)),
      )
      .flatMap((rule) => rule.premises),
  );
  return [
    `# Decision table of \`${output}\``,
    '',
    `Generated from the rules by \`pnpm run decision-tables\`. Each column but the last three is a base fact. A dash marks a base fact that does not change whether \`${output}\` holds in the row. The last two columns name the reasons and the vetoes for \`${output}\` that hold in the row when every base fact with a dash is false. A row without a reason is a combination about which the rules say nothing.`,
    '',
    `| ${[...baseFactNames, `\`${output}\``, 'reasons that held', 'vetoes that held'].join(' | ')} |`,
    `|${' --- |'.repeat(baseFactNames.length + 3)}`,
    ...tableLines,
    '',
    ...(derivedFactRules.length > 0
      ? [
          'A derived fact that the last two columns name is decided by the rules below. The fact holds when one of its reasons, written `… ⇒ fact`, holds and none of its vetoes, written `… ⇒ not fact`, does.',
          '',
          ...derivedFactRules.map((rule) => `- \`${ruleText(rule)}\``),
          '',
        ]
      : []),
  ].join('\n');
}

// One table for each output that has a rule, by file name.
function decisionTables(ruleSet: RuleSet): Map<string, string> {
  const outputs = Object.values(OutputName).filter((output) =>
    ruleSet.rules.some((rule) =>
      isSameConclusion(rule.conclusion, { kind: 'output', name: output }),
    ),
  );
  return new Map(
    outputs.map((output) => [`${output.replace(':', '-')}.md`, decisionTable(ruleSet, output)]),
  );
}

function rulesGroupedByConclusion(rules: readonly Rule[]): Rule[] {
  const firstRuleOfEachConclusion = rules.filter(
    (rule, index) =>
      rules.findIndex((other) => isSameConclusion(other.conclusion, rule.conclusion)) === index,
  );
  return firstRuleOfEachConclusion.flatMap(({ conclusion }) =>
    rules.filter((rule) => isSameConclusion(rule.conclusion, conclusion)),
  );
}

function rulesListing(ruleSet: RuleSet): string {
  const ruleLinesOf = (kind: Conclusion['kind']): string[] =>
    rulesGroupedByConclusion(ruleSet.rules.filter((rule) => rule.conclusion.kind === kind)).map(
      (rule) => `- \`${ruleText(rule)}\``,
    );
  return [
    '# Facts and rules of the policy',
    '',
    'Generated from [`packages/checks/src/policy.ts`](../../packages/checks/src/policy.ts) by `pnpm run decision-tables`. This file lists every base fact of the policy in the order in which the policy declares the facts. It lists every rule once, with the rules of one derived fact or output together.',
    '',
    '## Base facts',
    '',
    'A predicate reads the pull request and decides whether a base fact holds. The last column says who can change the value of the fact: the author, a maintainer, or time.',
    '',
    '| Base fact | Holds when | Changed by |',
    '| --- | --- | --- |',
    ...ruleSet.baseFacts.map(
      ({ name, description, changedBy }) => `| \`${name}\` | ${description} | ${changedBy} |`,
    ),
    '',
    '## Rules of the derived facts',
    '',
    'A derived fact holds when one of its reasons, written `… ⇒ fact`, holds and none of its vetoes, written `… ⇒ not fact`, does. A rule written `a ∧ b ⇒ fact` holds when both `a` and `b` hold.',
    '',
    ...ruleLinesOf('derived fact'),
    '',
    '## Rules of the outputs',
    '',
    'An output is a decision that one tool acts on, and its rules decide it as the rules of a derived fact do. The [decision table](README.md) of an output shows the result of its rules for each combination of base facts.',
    '',
    ...ruleLinesOf('output'),
    '',
  ].join('\n');
}

test('the committed decision tables and rule listing are the ones that the rules generate', () => {
  const generatedFiles = new Map([
    ...decisionTables(checksRuleSet),
    [RULES_LISTING_FILE, rulesListing(checksRuleSet)],
  ]);
  if (process.env.UPDATE_DECISION_TABLES) {
    for (const [file, content] of generatedFiles) {
      writeFileSync(DECISION_TABLES_DIRECTORY + file, content);
    }
  }
  const committedFiles = new Map(
    readdirSync(DECISION_TABLES_DIRECTORY)
      .filter((file) => file !== README_FILE)
      .sort()
      .map((file) => [file, readFileSync(DECISION_TABLES_DIRECTORY + file, 'utf8')]),
  );
  assert.deepEqual(committedFiles, new Map([...generatedFiles].sort()));
});
