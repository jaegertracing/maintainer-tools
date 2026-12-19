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
import { ALWAYS_FALSE, ALWAYS_TRUE, isTerminal } from './rules/decision-diagram.js';
import type { DecisionDiagrams, Diagram } from './rules/decision-diagram.js';
import { loadRuleSet } from './rules/evaluate.js';
import type { BaseFacts, RuleSet } from './rules/evaluate.js';
import { isSameConclusion, OutputName, Policy, premiseText, ruleText } from './rules/model.js';
import type { Conclusion, Rule } from './rules/model.js';
import { baseFactsAffecting, RuleSetDiagrams } from './rules/rule-set-check.js';

const DECISION_TABLES_DIRECTORY = fileURLToPath(
  new URL('../../../docs/decision-tables/', import.meta.url),
);
const README_FILE = 'README.md';
const RULES_LISTING_FILE = 'rules.md';
const TABLE_OF_23_BASE_FACTS_SNAPSHOT_PATH = fileURLToPath(
  new URL('../testdata/decision-tables/output-of-23-base-facts.md', import.meta.url),
);
// To choose a split, `tableRows()` tries every sequence of this many further
// splits, and for a diagram that remains after them it counts one row more
// than the base facts that the diagram depends on. Four is the smallest
// number that gives the tables with the fewest rows for `policy.ts`.
const SPLIT_LOOKAHEAD = 4;

// A split of a diagram on one base fact: the diagrams that it becomes when
// the base fact is true and when it is false.
interface Split {
  baseFactName: string;
  whenTrue: Diagram;
  whenFalse: Diagram;
}

// The split that `tableRows()` takes at a diagram, with the count of rows
// that the lookahead expects of it.
interface ChosenSplit {
  split: Split;
  expectedRowCount: number;
}

// A row of a decision table is a `BaseFacts` object that holds the base
// facts whose value the row fixes. It stands for every combination of
// base-fact values that agrees with it, and the output has one value for all
// of them.
//
// Of the splits that it expects to give the fewest rows, `tableRows()` takes
// the split on the first base fact of `baseFactNames`.
function tableRows(
  decisionDiagrams: DecisionDiagrams,
  outputDiagram: Diagram,
  baseFactNames: readonly string[],
): BaseFacts[] {
  const diagramGiven = (diagram: Diagram, baseFactName: string, value: boolean): Diagram =>
    decisionDiagrams.substitute(
      diagram,
      new Map([[baseFactName, value ? ALWAYS_TRUE : ALWAYS_FALSE]]),
    );
  const splitsByDiagram = new Map<Diagram, Split[]>();
  const splitsOf = (diagram: Diagram): Split[] => {
    let splits = splitsByDiagram.get(diagram);
    if (splits === undefined) {
      splits = baseFactNames.flatMap((baseFactName) => {
        const whenTrue = diagramGiven(diagram, baseFactName, true);
        const whenFalse = diagramGiven(diagram, baseFactName, false);
        return whenTrue === whenFalse ? [] : [{ baseFactName, whenTrue, whenFalse }];
      });
      splitsByDiagram.set(diagram, splits);
    }
    return splits;
  };

  const chosenSplitsByLookahead = Array.from(
    { length: SPLIT_LOOKAHEAD + 1 },
    () => new Map<Diagram, ChosenSplit>(),
  );
  const expectedRowCountOf = (diagram: Diagram, lookahead: number): number => {
    if (isTerminal(diagram)) return 1;
    // A table has at least one row more than the base facts that its diagram
    // depends on.
    if (lookahead === 0) return splitsOf(diagram).length + 1;
    return chosenSplitOf(diagram, lookahead).expectedRowCount;
  };
  const chosenSplitOf = (diagram: Diagram, lookahead: number): ChosenSplit => {
    let chosenSplit = chosenSplitsByLookahead[lookahead]!.get(diagram);
    if (chosenSplit === undefined) {
      const splits = splitsOf(diagram);
      // No split gives fewer rows than a split with a terminal side, so the
      // search tries no other split and does not count this one against the
      // lookahead. Every table of the diagram has a row that fixes the base
      // fact at the value that leads to the terminal, and its other rows are
      // a table of the other side.
      const splitWithTerminalSide = splits.find(
        ({ whenTrue, whenFalse }) => isTerminal(whenTrue) || isTerminal(whenFalse),
      );
      const lookaheadOfSides = splitWithTerminalSide ? lookahead : lookahead - 1;
      chosenSplit = (splitWithTerminalSide ? [splitWithTerminalSide] : splits)
        .map((split) => ({
          split,
          expectedRowCount:
            expectedRowCountOf(split.whenTrue, lookaheadOfSides) +
            expectedRowCountOf(split.whenFalse, lookaheadOfSides),
        }))
        .reduce((splitWithFewestRows, candidate) =>
          candidate.expectedRowCount < splitWithFewestRows.expectedRowCount
            ? candidate
            : splitWithFewestRows,
        );
      chosenSplitsByLookahead[lookahead]!.set(diagram, chosenSplit);
    }
    return chosenSplit;
  };
  const rowsOf = (diagram: Diagram, fixedBaseFacts: BaseFacts): BaseFacts[] => {
    if (isTerminal(diagram)) return [fixedBaseFacts];
    const { baseFactName, whenTrue, whenFalse } = chosenSplitOf(diagram, SPLIT_LOOKAHEAD).split;
    return [
      ...rowsOf(whenTrue, { ...fixedBaseFacts, [baseFactName]: true }),
      ...rowsOf(whenFalse, { ...fixedBaseFacts, [baseFactName]: false }),
    ];
  };
  return rowsOf(outputDiagram, {});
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
  const ruleSetDiagrams = new RuleSetDiagrams(ruleSet);
  const rows = tableRows(
    ruleSetDiagrams.decisionDiagrams,
    ruleSetDiagrams.diagramOfOutput(output),
    baseFactNames,
  );
  // The evaluator takes a base fact that a row leaves out as false.
  const verdicts = ruleSet.evaluateBaseFacts(rows);
  const cellOf = (value: boolean | undefined): string =>
    value === undefined ? '-' : value ? 'yes' : 'no';
  const premiseTextsInTable = new Set<string>();
  const tableLines = rows.map((row, index) => {
    const verdict = verdicts[index]!;
    const reasons = verdict.reasons(conclusion);
    const vetoes = verdict.vetoes(conclusion);
    for (const text of [...reasons, ...vetoes]) premiseTextsInTable.add(text);
    const cells = [
      ...baseFactNames.map((name) => cellOf(row[name])),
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
    `GitHub does not notify the author when one of the following facts starts to hold while the head commit of the pull request stays. Only the comment of the reconciler announces such a fact, so a run posts a new comment for one that its newest comment does not name: ${ruleSet.namesOfFactsAnnouncedOnlyByComment
      .map((name) => `\`${name}\``)
      .join(', ')}.`,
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

// The output depends on 23 base facts, which have 2^23 combinations of
// values, and a generator that evaluates each of them runs out of memory.
test('the generator writes the table of an output that 23 base facts affect', () => {
  const policy = new Policy();
  const baseFact = (name: string) =>
    policy.baseFact(name, () => true, { changedBy: 'author', description: '' });
  const blocked = policy.derivedFact('blocked').unless(baseFact('exempt'));
  for (let index = 0; index < 20; index++) blocked.when(baseFact(`blocker_${index}`));
  policy.triageHidden.when(blocked).when(baseFact('quiet'), baseFact('old'));

  const table = decisionTable(loadRuleSet(policy), OutputName.TriageHidden);

  if (process.env.UPDATE_DECISION_TABLES) {
    writeFileSync(TABLE_OF_23_BASE_FACTS_SNAPSHOT_PATH, table);
  }
  assert.equal(table, readFileSync(TABLE_OF_23_BASE_FACTS_SNAPSHOT_PATH, 'utf8'));
});
