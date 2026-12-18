// The rule-set check rejects a rule set that has a violation. It checks the
// structure of the rules first. It then builds a decision diagram of each
// rule and of each conclusion, and the diagrams say what holds for every
// combination of values of the base facts, so the check evaluates no
// combination to find a violation. A dependency cycle is reported earlier,
// by `derivedFactOrder()` when the rule set is loaded, because nothing can
// be evaluated without an order of the derived facts.
//
// `allPossibleBaseFacts()` and `baseFactsAffecting()` are exported for the
// generator of the decision tables, which evaluates every combination of the
// base facts that affect one output.

import { ALWAYS_FALSE, ALWAYS_TRUE, DecisionDiagrams } from './decision-diagram.js';
import type { Diagram } from './decision-diagram.js';
import {
  baseFactsGivenLabels,
  decideConclusion,
  derivedFactNamesWithRule,
  planGivenLabels,
  plannedOutputsOf,
} from './evaluate.js';
import type { BaseFacts, BooleanOperations, Decision, RuleSet, Verdict } from './evaluate.js';
import {
  isSameConclusion,
  labelOutputName,
  OutputName,
  RECONCILER_OUTPUT_NAMES,
  ruleText,
} from './model.js';
import type { BaseFact, Conclusion, Rule } from './model.js';
import { InvalidRuleSetError } from './violations.js';
import type { RuleSetViolation } from './violations.js';

// Every combination of values of the named base facts.
export function allPossibleBaseFacts(names: readonly string[]): BaseFacts[] {
  let combinations: BaseFacts[] = [{}];
  for (const name of names) {
    combinations = combinations.flatMap((baseFacts) => [
      { ...baseFacts, [name]: false },
      { ...baseFacts, [name]: true },
    ]);
  }
  return combinations;
}

function distinctConclusions(rules: readonly Rule[]): Conclusion[] {
  const conclusions: Conclusion[] = [];
  for (const { conclusion } of rules) {
    if (!conclusions.some((listedConclusion) => isSameConclusion(listedConclusion, conclusion))) {
      conclusions.push(conclusion);
    }
  }
  return conclusions;
}

// The base facts that a conclusion depends on through its rules and the
// rules of the derived facts that they read.
export function baseFactsAffecting(rules: readonly Rule[], conclusion: Conclusion): string[] {
  const derivedFactNames = derivedFactNamesWithRule(rules);
  const baseFactNames = new Set<string>();
  const visitedDerivedFactNames = new Set<string>();
  const visitConclusion = (conclusionToVisit: Conclusion): void => {
    for (const rule of rules.filter((candidate) =>
      isSameConclusion(candidate.conclusion, conclusionToVisit),
    )) {
      for (const premise of rule.premises) {
        if (!derivedFactNames.has(premise)) {
          baseFactNames.add(premise);
        } else if (!visitedDerivedFactNames.has(premise)) {
          visitedDerivedFactNames.add(premise);
          visitConclusion({ kind: 'derived fact', name: premise });
        }
      }
    }
  };
  visitConclusion(conclusion);
  return [...baseFactNames];
}

// The label outputs that a base fact reads: the outputs whose age a label
// age measures, or the output whose label a carried label reports.
function labelsReadBy(baseFact: BaseFact): readonly OutputName[] {
  return baseFact.carriedLabelOutput ? [baseFact.carriedLabelOutput] : baseFact.ageOf;
}

// A premise has no value when it is a derived fact without a rule or a fact
// of another policy.
function structuralViolations(ruleSet: RuleSet): RuleSetViolation[] {
  const violations: RuleSetViolation[] = [];
  const derivedFactNames = derivedFactNamesWithRule(ruleSet.rules);
  const baseFactsByName = new Map(ruleSet.baseFacts.map((baseFact) => [baseFact.name, baseFact]));
  const readsLabel = (name: string): boolean => {
    const baseFact = baseFactsByName.get(name);
    return baseFact !== undefined && labelsReadBy(baseFact).length > 0;
  };

  for (const rule of ruleSet.rules) {
    // A label age and a carried label are what the reconciler wrote, read
    // back. A reason that named only such facts would hold on what the
    // reconciler wrote alone, and a veto that named a carried label would take
    // the label away in the run after the one that added it; a veto that
    // named a label age would withdraw its conclusion because of how long
    // the pull request has carried a label, also when a fact that reads no
    // label stands beside the age.
    const isReasonWithPremiseThatReadsNoLabel =
      !rule.isVeto && rule.premises.some((name) => !readsLabel(name));
    for (const name of rule.premises) {
      const baseFact = baseFactsByName.get(name);
      if (baseFact && readsLabel(name) && !isReasonWithPremiseThatReadsNoLabel) {
        violations.push({
          kind: 'rule that reads an output',
          rules: [ruleText(rule)],
          detail: baseFact.carriedLabelOutput
            ? `a rule reads whether the pull request carries the label of ${baseFact.carriedLabelOutput} through ${name} outside the form of the carried label, which is a reason with a fact beside it that reads no label`
            : `a rule reads the age of ${baseFact.ageOf.join(' or ')} through ${name} outside the notice form, which is a reason with a fact beside it that reads no label`,
        });
      }
      if (!baseFactsByName.has(name) && !derivedFactNames.has(name)) {
        violations.push({
          kind: 'rule that never holds',
          rules: [ruleText(rule)],
          detail: `a rule reads ${name}, which is not a base fact and has no rule`,
        });
      }
    }
  }

  // Only the reasons of its own label read a carried label, so that no
  // other output of the rule set changes when the reconciler applies that
  // label. `changesOf()` also decides the comments from
  // `resolved_comment_withheld`, which depends on a carried label, and the
  // check does not cover that.
  for (const { name, carriedLabelOutput } of ruleSet.baseFacts) {
    if (!carriedLabelOutput) continue;
    for (const outputName of Object.values(OutputName)) {
      if (outputName === carriedLabelOutput) continue;
      if (!baseFactsAffecting(ruleSet.rules, { kind: 'output', name: outputName }).includes(name)) {
        continue;
      }
      violations.push({
        kind: 'rule that reads an output',
        rules: ruleSet.rules.filter((rule) => rule.premises.includes(name)).map(ruleText),
        detail: `${outputName} depends on ${name}, which says whether the pull request carries the label of ${carriedLabelOutput}, and only a reason for ${carriedLabelOutput} reads it`,
      });
    }
  }
  return violations;
}

// The decision diagrams of one rule set, whose variables are the base facts.
// The diagram of a rule holds for the combinations of base-fact values for
// which every premise of the rule holds, and the diagram of a conclusion
// holds for those for which the conclusion holds.
class RuleSetDiagrams {
  readonly decisionDiagrams: DecisionDiagrams;
  readonly #rules: readonly Rule[];
  readonly #derivedFactNames: ReadonlySet<string>;
  readonly #diagramOperations: BooleanOperations<Diagram>;
  readonly #decisionByConclusion = new Map<string, Decision<Diagram>>();

  constructor({ rules, baseFacts }: Pick<RuleSet, 'rules' | 'baseFacts'>) {
    this.#rules = rules;
    this.#derivedFactNames = derivedFactNamesWithRule(rules);
    const decisionDiagrams = new DecisionDiagrams(baseFacts.map(({ name }) => name));
    this.decisionDiagrams = decisionDiagrams;
    this.#diagramOperations = {
      alwaysTrue: ALWAYS_TRUE,
      alwaysFalse: ALWAYS_FALSE,
      and: (left, right) => decisionDiagrams.and(left, right),
      or: (left, right) => decisionDiagrams.or(left, right),
      not: (diagram) => decisionDiagrams.not(diagram),
    };
  }

  diagramOfRule(rule: Rule): Diagram {
    const { rulesOfConclusion, premisesOfRuleHold } = this.#decisionOf(rule.conclusion);
    return premisesOfRuleHold[rulesOfConclusion.indexOf(rule)]!;
  }

  diagramOfConclusion(conclusion: Conclusion): Diagram {
    return this.#decisionOf(conclusion).holds;
  }

  diagramOfOutput(name: OutputName): Diagram {
    return this.diagramOfConclusion({ kind: 'output', name });
  }

  #decisionOf(conclusion: Conclusion): Decision<Diagram> {
    const key = `${conclusion.kind}:${conclusion.name}`;
    let decision = this.#decisionByConclusion.get(key);
    if (decision === undefined) {
      decision = decideConclusion(
        this.#rules,
        conclusion,
        (name) =>
          this.#derivedFactNames.has(name)
            ? this.diagramOfConclusion({ kind: 'derived fact', name })
            : this.decisionDiagrams.variable(name),
        this.#diagramOperations,
      );
      this.#decisionByConclusion.set(key, decision);
    }
    return decision;
  }
}

function baseFactsText(baseFacts: BaseFacts, names: readonly string[]): string {
  return names.map((name) => `${name}=${baseFacts[name] ? 'yes' : 'no'}`).join(' ');
}

// One combination of values of the base facts `names` for which `diagram`
// holds, or undefined when it holds for none. A base fact that the
// satisfying assignment leaves out does not change whether the diagram
// holds, and the combination gives it the value "no".
function combinationThatSatisfies(
  { decisionDiagrams }: RuleSetDiagrams,
  diagram: Diagram,
  names: readonly string[],
): BaseFacts | undefined {
  const assignment = decisionDiagrams.satisfyingAssignment(diagram);
  if (assignment === undefined) return undefined;
  return { ...Object.fromEntries(names.map((name) => [name, false])), ...assignment };
}

// The rules that held in a verdict, for the given conclusion and every
// derived fact that it depends on.
function heldRuleTexts(ruleSet: RuleSet, verdict: Verdict, conclusion: Conclusion): string[] {
  const ruleTexts: string[] = [];
  const visitedFactNames = new Set<string>();
  const visitConclusion = (conclusionToVisit: Conclusion): void => {
    for (const rule of ruleSet.rules.filter((candidate) =>
      isSameConclusion(candidate.conclusion, conclusionToVisit),
    )) {
      if (verdict.rulesThatHold.includes(rule)) ruleTexts.push(ruleText(rule));
      for (const premise of rule.premises) {
        if (visitedFactNames.has(premise)) continue;
        visitedFactNames.add(premise);
        visitConclusion({ kind: 'derived fact', name: premise });
      }
    }
  };
  visitConclusion(conclusion);
  return ruleTexts;
}

// A person clears an output by changing base facts whose change source is
// the author or a maintainer. An output that holds for some values of the
// base facts that only time changes, whatever values the other base facts
// take, is one that no person can clear.
function outputThatNoPersonCanClearViolations(
  ruleSet: RuleSet,
  ruleSetDiagrams: RuleSetDiagrams,
): RuleSetViolation[] {
  const violations: RuleSetViolation[] = [];
  const changeSourceOf = new Map(
    ruleSet.baseFacts.map((baseFact) => [baseFact.name, baseFact.changedBy]),
  );
  const isChangedByPerson = (name: string): boolean => changeSourceOf.get(name) !== 'time';
  for (const name of Object.values(OutputName)) {
    const output = { kind: 'output', name } as const;
    const affectingBaseFactNames = baseFactsAffecting(ruleSet.rules, output);
    const namesChangedByPerson = affectingBaseFactNames.filter(isChangedByPerson);
    const baseFacts = combinationThatSatisfies(
      ruleSetDiagrams,
      ruleSetDiagrams.decisionDiagrams.forAll(
        ruleSetDiagrams.diagramOfOutput(name),
        namesChangedByPerson,
      ),
      affectingBaseFactNames,
    );
    if (baseFacts === undefined) continue;
    const [verdict] = ruleSet.evaluateBaseFacts([baseFacts]);
    violations.push({
      kind: 'output that no person can clear',
      rules: heldRuleTexts(ruleSet, verdict!, output),
      detail: `${name} holds for ${baseFactsText(baseFacts, affectingBaseFactNames)}, and it holds for every value of the base facts that the author or a maintainer can change (${namesChangedByPerson.join(', ') || 'none'})`,
    });
  }
  return violations;
}

function exclusiveOutputsThatBothHoldViolations(
  ruleSet: RuleSet,
  ruleSetDiagrams: RuleSetDiagrams,
): RuleSetViolation[] {
  const violations: RuleSetViolation[] = [];
  for (const [left, right] of ruleSet.exclusions) {
    const leftOutput = { kind: 'output', name: left } as const;
    const rightOutput = { kind: 'output', name: right } as const;
    const names = [
      ...new Set([
        ...baseFactsAffecting(ruleSet.rules, leftOutput),
        ...baseFactsAffecting(ruleSet.rules, rightOutput),
      ]),
    ];
    const baseFacts = combinationThatSatisfies(
      ruleSetDiagrams,
      ruleSetDiagrams.decisionDiagrams.and(
        ruleSetDiagrams.diagramOfOutput(left),
        ruleSetDiagrams.diagramOfOutput(right),
      ),
      names,
    );
    if (baseFacts === undefined) continue;
    const [verdict] = ruleSet.evaluateBaseFacts([baseFacts]);
    violations.push({
      kind: 'exclusive outputs that both hold',
      rules: [
        ...new Set([
          ...heldRuleTexts(ruleSet, verdict!, leftOutput),
          ...heldRuleTexts(ruleSet, verdict!, rightOutput),
        ]),
      ],
      detail: `${left} and ${right} both hold for ${baseFactsText(baseFacts, names)}`,
    });
  }
  return violations;
}

// The outputs of the reconciler that can differ between the two plans, in
// groups, and the check reports one violation for a group. A base fact that
// reads a label joins the outputs that depend on it and the labels that it
// reads into one group, so the labels of one group change no output of
// another.
function outputGroupsJoinedByLabels(
  labelReadingFacts: readonly BaseFact[],
  baseFactNamesByOutput: ReadonlyMap<OutputName, readonly string[]>,
): OutputName[][] {
  let groups: OutputName[][] = [];
  for (const labelReadingFact of labelReadingFacts) {
    const joinedOutputs = RECONCILER_OUTPUT_NAMES.filter(
      (name) =>
        baseFactNamesByOutput.get(name)!.includes(labelReadingFact.name) ||
        labelsReadBy(labelReadingFact).includes(name),
    );
    const overlappingGroups = groups.filter((group) =>
      group.some((name) => joinedOutputs.includes(name)),
    );
    groups = [
      ...groups.filter((group) => !overlappingGroups.includes(group)),
      [...new Set([...overlappingGroups.flat(), ...joinedOutputs])],
    ];
  }
  return groups;
}

// A run can stop after it changed the labels and before it closed the pull
// request, and the next run must derive the same plan from that state. The
// check therefore replaces each base fact that reads a label by the value
// that `baseFactsGivenLabels()` gives it once the labels of the first plan
// are on the pull request, and it rejects an output whose diagram changes.
function planThatDoesNotConvergeViolations(
  ruleSet: RuleSet,
  ruleSetDiagrams: RuleSetDiagrams,
): RuleSetViolation[] {
  const { decisionDiagrams } = ruleSetDiagrams;
  const baseFactNamesByOutput = new Map(
    RECONCILER_OUTPUT_NAMES.map((name) => [
      name,
      baseFactsAffecting(ruleSet.rules, { kind: 'output', name }),
    ]),
  );
  const labelReadingFacts = ruleSet.baseFacts.filter(
    (baseFact) =>
      labelsReadBy(baseFact).length > 0 &&
      [...baseFactNamesByOutput.values()].some((names) => names.includes(baseFact.name)),
  );
  const diagramAfterLabelsByBaseFact = new Map(
    labelReadingFacts.map((baseFact) => {
      const firstPlanHasLabel = decisionDiagrams.anyOf(
        labelsReadBy(baseFact).map((name) => ruleSetDiagrams.diagramOfOutput(name)),
      );
      return [
        baseFact.name,
        baseFact.carriedLabelOutput
          ? firstPlanHasLabel
          : decisionDiagrams.and(decisionDiagrams.variable(baseFact.name), firstPlanHasLabel),
      ];
    }),
  );
  return outputGroupsJoinedByLabels(labelReadingFacts, baseFactNamesByOutput).flatMap((outputs) => {
    const names = [...new Set(outputs.flatMap((name) => baseFactNamesByOutput.get(name)!))];
    const planText = (outputsThatHold: readonly OutputName[]): string =>
      outputs.filter((name) => outputsThatHold.includes(name)).join(', ');
    const someOutputDiffers = decisionDiagrams.anyOf(
      outputs.map((name) => {
        const firstDiagram = ruleSetDiagrams.diagramOfOutput(name);
        const secondDiagram = decisionDiagrams.substitute(
          firstDiagram,
          diagramAfterLabelsByBaseFact,
        );
        return decisionDiagrams.ifThenElse(
          firstDiagram,
          decisionDiagrams.not(secondDiagram),
          secondDiagram,
        );
      }),
    );
    const baseFacts = combinationThatSatisfies(ruleSetDiagrams, someOutputDiffers, names);
    if (baseFacts === undefined) return [];
    const [firstVerdict] = ruleSet.evaluateBaseFacts([baseFacts]);
    const carriedLabels = plannedOutputsOf(firstVerdict!).labels;
    const labelAgeHolds = ({ name, ageOf }: BaseFact): boolean =>
      baseFacts[name] === true &&
      ageOf.some((label) => firstVerdict!.outputsThatHold.includes(label));
    const secondPlan = planGivenLabels(ruleSet, baseFacts, carriedLabels, labelAgeHolds);
    const firstPlanText = planText(firstVerdict!.outputsThatHold);
    const secondPlanText = planText([
      ...secondPlan.labels.map(labelOutputName),
      ...(secondPlan.hasComment ? [OutputName.Comment] : []),
      ...(secondPlan.shouldClose ? [OutputName.Close] : []),
    ]);
    // `diagramAfterLabelsByBaseFact` and the arguments of `planGivenLabels()`
    // each say what a base fact that reads a label becomes after the first
    // plan. Two equal plans mean that the two disagree, which is a defect of
    // the check and not of the rule set.
    if (firstPlanText === secondPlanText) {
      throw new Error(
        `the evaluator derives the plan [${firstPlanText}] twice for ${JSON.stringify(baseFacts)}, for which the decision diagrams found a plan that does not converge`,
      );
    }
    const baseFactsAfterLabels = baseFactsGivenLabels(
      ruleSet,
      baseFacts,
      carriedLabels,
      labelAgeHolds,
    );
    const [secondVerdict] = ruleSet.evaluateBaseFacts([baseFactsAfterLabels]);
    const changedNames = names.filter((name) => baseFacts[name] !== baseFactsAfterLabels[name]);
    return [
      {
        kind: 'plan that does not converge',
        rules: ruleSet.rules
          .filter(
            (rule) =>
              rule.premises.some((name) => changedNames.includes(name)) &&
              (firstVerdict!.rulesThatHold.includes(rule) ||
                secondVerdict!.rulesThatHold.includes(rule)),
          )
          .map(ruleText),
        detail: `${baseFactsText(baseFacts, names)} gives the plan [${firstPlanText}], and after the labels of that plan are applied, which gives ${baseFactsText(baseFactsAfterLabels, changedNames)}, it gives [${secondPlanText}]`,
      },
    ];
  });
}

function ruleThatNeverHoldsViolations(
  ruleSet: RuleSet,
  ruleSetDiagrams: RuleSetDiagrams,
): RuleSetViolation[] {
  const violations: RuleSetViolation[] = [];
  for (const conclusion of distinctConclusions(ruleSet.rules)) {
    const rulesOfConclusion = ruleSet.rules.filter((rule) =>
      isSameConclusion(rule.conclusion, conclusion),
    );
    for (const rule of rulesOfConclusion) {
      if (ruleSetDiagrams.diagramOfRule(rule) === ALWAYS_FALSE) {
        violations.push({
          kind: 'rule that never holds',
          rules: [ruleText(rule)],
          detail: `a rule for ${conclusion.name} holds for no values of the base facts`,
        });
      }
    }
    if (ruleSetDiagrams.diagramOfConclusion(conclusion) === ALWAYS_FALSE) {
      violations.push({
        kind: 'rule that never holds',
        rules: rulesOfConclusion.map(ruleText),
        detail: `${conclusion.name} holds for no values of the base facts`,
      });
    }
  }
  return violations;
}

function diagramViolations(ruleSet: RuleSet): RuleSetViolation[] {
  const ruleSetDiagrams = new RuleSetDiagrams(ruleSet);
  return [
    ...exclusiveOutputsThatBothHoldViolations(ruleSet, ruleSetDiagrams),
    ...outputThatNoPersonCanClearViolations(ruleSet, ruleSetDiagrams),
    ...planThatDoesNotConvergeViolations(ruleSet, ruleSetDiagrams),
    ...ruleThatNeverHoldsViolations(ruleSet, ruleSetDiagrams),
  ];
}

// The diagrams assume the structure that the first part checks, so the
// second part runs only on a rule set that passed it.
export function assertRuleSetIsValid(ruleSet: RuleSet): void {
  const violations = structuralViolations(ruleSet);
  if (violations.length === 0) violations.push(...diagramViolations(ruleSet));
  if (violations.length > 0) throw new InvalidRuleSetError(violations);
}
