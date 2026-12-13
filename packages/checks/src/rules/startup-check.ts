// The startup check rejects a rule set that has a violation. It checks the
// structure of the rules first, and then it enumerates the values of the
// base facts. A dependency cycle is reported earlier, by `derivedFactOrder()`
// when the rule set is loaded, because nothing can be evaluated without an
// order of the derived facts.
//
// `allPossibleBaseFacts()` and `baseFactsAffecting()` are exported for the
// generator of the decision tables, which enumerates the same combinations.

import {
  baseFactsGivenLabels,
  derivedFactNamesWithRule,
  planGivenLabels,
  plannedOutputsOf,
} from './evaluate.js';
import type { BaseFacts, RuleSet, Verdict } from './evaluate.js';
import {
  isSameConclusion,
  labelOutputName,
  OutputName,
  OWNED_LABELS,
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

type OutputEnumeration = { combinations: BaseFacts[]; verdicts: Verdict[] };

function baseFactsText(baseFacts: BaseFacts, names: readonly string[]): string {
  return names.map((name) => `${name}=${baseFacts[name] ? 'yes' : 'no'}`).join(' ');
}

function conclusionHolds(verdict: Verdict, conclusion: Conclusion): boolean {
  return conclusion.kind === 'output'
    ? verdict.outputsThatHold.includes(conclusion.name)
    : verdict.factsThatHold.includes(conclusion.name);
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
// the author or a maintainer. The check takes each combination of base-fact
// values for which the output holds, and it looks for a combination for
// which the output does not hold and which has the same values of the base
// facts that only time changes.
function outputThatNoPersonCanClearViolations(
  ruleSet: RuleSet,
  enumerationOfOutput: (name: OutputName) => OutputEnumeration,
): RuleSetViolation[] {
  const violations: RuleSetViolation[] = [];
  const changeSourceOf = new Map(
    ruleSet.baseFacts.map((baseFact) => [baseFact.name, baseFact.changedBy]),
  );
  const isChangedByPerson = (name: string): boolean => changeSourceOf.get(name) !== 'time';
  for (const name of Object.values(OutputName)) {
    const output = { kind: 'output', name } as const;
    if (!ruleSet.rules.some((rule) => isSameConclusion(rule.conclusion, output))) continue;
    const affectingBaseFactNames = baseFactsAffecting(ruleSet.rules, output);
    const namesChangedByTime = affectingBaseFactNames.filter((name) => !isChangedByPerson(name));
    const { combinations, verdicts } = enumerationOfOutput(name);
    const timeValuesThatAllowClearing = new Set<string>();
    combinations.forEach((baseFacts, index) => {
      if (!verdicts[index]!.outputsThatHold.includes(output.name)) {
        timeValuesThatAllowClearing.add(baseFactsText(baseFacts, namesChangedByTime));
      }
    });
    const index = combinations.findIndex(
      (baseFacts, at) =>
        verdicts[at]!.outputsThatHold.includes(output.name) &&
        !timeValuesThatAllowClearing.has(baseFactsText(baseFacts, namesChangedByTime)),
    );
    if (index >= 0) {
      violations.push({
        kind: 'output that no person can clear',
        rules: heldRuleTexts(ruleSet, verdicts[index]!, output),
        detail: `${output.name} holds for ${baseFactsText(combinations[index]!, affectingBaseFactNames)}, and it holds for every value of the base facts that the author or a maintainer can change (${affectingBaseFactNames.filter(isChangedByPerson).join(', ') || 'none'})`,
      });
    }
  }
  return violations;
}

function exclusiveOutputsThatBothHoldViolations(ruleSet: RuleSet): RuleSetViolation[] {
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
    const combinations = allPossibleBaseFacts(names);
    const verdicts = ruleSet.evaluateBaseFacts(combinations);
    const index = verdicts.findIndex(
      (verdict) =>
        verdict.outputsThatHold.includes(left) && verdict.outputsThatHold.includes(right),
    );
    if (index >= 0) {
      violations.push({
        kind: 'exclusive outputs that both hold',
        rules: [
          ...new Set([
            ...heldRuleTexts(ruleSet, verdicts[index]!, leftOutput),
            ...heldRuleTexts(ruleSet, verdicts[index]!, rightOutput),
          ]),
        ],
        detail: `${left} and ${right} both hold for ${baseFactsText(combinations[index]!, names)}`,
      });
    }
  }
  return violations;
}

// The outputs of the reconciler that can differ between the two plans, in
// groups that the check enumerates one by one, because each base fact that
// it enumerates doubles its time. A base fact that reads a label joins the
// outputs that depend on it and the labels that it reads into one group, so
// the labels of one group change no output of another. An output that is in
// no group reads no label and cannot differ.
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
// check therefore asks `planGivenLabels()` for the plan of each combination
// once the labels of its first plan are on the pull request: a label age
// keeps its value while the plan has one of its labels and does not hold
// otherwise, and a carried label holds exactly when the plan has its label.
function planThatDoesNotConvergeViolations(ruleSet: RuleSet): RuleSetViolation[] {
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
  return outputGroupsJoinedByLabels(labelReadingFacts, baseFactNamesByOutput).flatMap((outputs) => {
    const names = [...new Set(outputs.flatMap((name) => baseFactNamesByOutput.get(name)!))];
    const planText = (outputsThatHold: readonly OutputName[]): string =>
      outputs.filter((name) => outputsThatHold.includes(name)).join(', ');
    const combinations = allPossibleBaseFacts(names);
    const firstVerdicts = ruleSet.evaluateBaseFacts(combinations);
    const labelsOfFirstPlan = (index: number) => {
      const isInFirstPlan = (name: OutputName): boolean =>
        firstVerdicts[index]!.outputsThatHold.includes(name);
      return {
        carriedLabels: plannedOutputsOf(firstVerdicts[index]!).labels,
        labelAgeHolds: ({ name, ageOf }: BaseFact): boolean =>
          combinations[index]![name] === true && ageOf.some(isInFirstPlan),
      };
    };
    const secondPlanText = (index: number): string => {
      const { carriedLabels, labelAgeHolds } = labelsOfFirstPlan(index);
      const plan = planGivenLabels(ruleSet, combinations[index]!, carriedLabels, labelAgeHolds);
      return planText([
        ...plan.labels.map(labelOutputName),
        ...(plan.hasComment ? [OutputName.Comment] : []),
        ...(plan.shouldClose ? [OutputName.Close] : []),
      ]);
    };
    const index = combinations.findIndex(
      (_, at) => planText(firstVerdicts[at]!.outputsThatHold) !== secondPlanText(at),
    );
    if (index < 0) return [];
    const { carriedLabels, labelAgeHolds } = labelsOfFirstPlan(index);
    const baseFactsAfterLabels = baseFactsGivenLabels(
      ruleSet,
      combinations[index]!,
      carriedLabels,
      labelAgeHolds,
    );
    const [secondVerdict] = ruleSet.evaluateBaseFacts([baseFactsAfterLabels]);
    const changedNames = names.filter(
      (name) => combinations[index]![name] !== baseFactsAfterLabels[name],
    );
    return [
      {
        kind: 'plan that does not converge',
        rules: ruleSet.rules
          .filter(
            (rule) =>
              rule.premises.some((name) => changedNames.includes(name)) &&
              (firstVerdicts[index]!.rulesThatHold.includes(rule) ||
                secondVerdict!.rulesThatHold.includes(rule)),
          )
          .map(ruleText),
        detail: `${baseFactsText(combinations[index]!, names)} gives the plan [${planText(firstVerdicts[index]!.outputsThatHold)}], and after the labels of that plan are applied, which gives ${baseFactsText(baseFactsAfterLabels, changedNames)}, it gives [${secondPlanText(index)}]`,
      },
    ];
  });
}

function ruleThatNeverHoldsViolations(
  ruleSet: RuleSet,
  enumerationOfOutput: (name: OutputName) => OutputEnumeration,
): RuleSetViolation[] {
  const violations: RuleSetViolation[] = [];
  for (const conclusion of distinctConclusions(ruleSet.rules)) {
    const verdicts =
      conclusion.kind === 'output'
        ? enumerationOfOutput(conclusion.name).verdicts
        : ruleSet.evaluateBaseFacts(
            allPossibleBaseFacts(baseFactsAffecting(ruleSet.rules, conclusion)),
          );
    const rulesOfConclusion = ruleSet.rules.filter((rule) =>
      isSameConclusion(rule.conclusion, conclusion),
    );
    for (const rule of rulesOfConclusion) {
      if (!verdicts.some((verdict) => verdict.rulesThatHold.includes(rule))) {
        violations.push({
          kind: 'rule that never holds',
          rules: [ruleText(rule)],
          detail: `a rule for ${conclusion.name} holds for no values of the base facts`,
        });
      }
    }
    if (!verdicts.some((verdict) => conclusionHolds(verdict, conclusion))) {
      violations.push({
        kind: 'rule that never holds',
        rules: rulesOfConclusion.map(ruleText),
        detail: `${conclusion.name} holds for no values of the base facts`,
      });
    }
  }
  return violations;
}

// An enumeration evaluates 2^n combinations for a conclusion that
// depends on n base facts, which takes about 1.5 s for 18 base facts and 6 s
// for 20 on a laptop. The convergence check then calls `planGivenLabels()`
// once for each combination, which takes about 1.9 s more for 18 base facts
// and 8 s more for 20. Every consumer pays that time when it starts, so a
// conclusion that depends on about 20 base facts needs another way to be
// checked.
function enumeratedViolations(ruleSet: RuleSet): RuleSetViolation[] {
  const enumerationByOutput = new Map<OutputName, OutputEnumeration>();
  const enumerationOfOutput = (name: OutputName): OutputEnumeration => {
    if (!enumerationByOutput.has(name)) {
      const output = { kind: 'output', name } as const;
      const combinations = allPossibleBaseFacts(baseFactsAffecting(ruleSet.rules, output));
      const verdicts = ruleSet.evaluateBaseFacts(combinations);
      enumerationByOutput.set(name, { combinations, verdicts });
    }
    return enumerationByOutput.get(name)!;
  };
  return [
    ...exclusiveOutputsThatBothHoldViolations(ruleSet),
    ...outputThatNoPersonCanClearViolations(ruleSet, enumerationOfOutput),
    ...planThatDoesNotConvergeViolations(ruleSet),
    ...ruleThatNeverHoldsViolations(ruleSet, enumerationOfOutput),
  ];
}

// The enumeration assumes the structure that the first part checks, so it
// runs only on a rule set that passed it.
export function assertRuleSetIsValid(ruleSet: RuleSet): void {
  const violations = structuralViolations(ruleSet);
  if (violations.length === 0) violations.push(...enumeratedViolations(ruleSet));
  if (violations.length > 0) throw new InvalidRuleSetError(violations);
}
