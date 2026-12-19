// This file evaluates a policy. It orders the derived facts so that each
// follows the derived facts that its rules read. It decides every derived
// fact in one pass over that order, and then it decides every output.

import type { PullRequest, PredicateContext } from '../types.js';
import {
  isSameConclusion,
  labelOutputName,
  labelsOfLabelAge,
  OutputName,
  OWNED_LABELS,
  premiseText,
  ruleText,
} from './model.js';
import type {
  BaseFact,
  BaseFactValue,
  Conclusion,
  Fact,
  OwnedLabel,
  Policy,
  Rule,
} from './model.js';
import { InvalidRuleSetError } from './violations.js';

// The values of the base facts of one pull request, by the name of the fact.
// The pull request is a real one, or a hypothetical one: the rule-set check
// makes one up to show a violation, and the generator of the decision tables
// makes up one for each row.
export type BaseFacts = Record<string, boolean>;

// A verdict is the result of a rule set for one pull request. It names the
// facts that hold and the outputs that hold, and it lists the rules that
// hold. `reasons()` and `vetoes()` return the premise texts of the reasons
// and of the vetoes that held for a conclusion.
export class Verdict {
  readonly factsThatHold: string[] = [];
  readonly outputsThatHold: OutputName[] = [];
  readonly rulesThatHold: Rule[] = [];

  constructor(
    private readonly printedValues: ReadonlyMap<string, Exclude<BaseFactValue, boolean>>,
  ) {}

  // `holds()` takes a fact object and not a name, so that a misspelled name
  // does not compile. It compares by name, so the fact must belong to the
  // policy of this verdict. A caller finds an output by its `OutputName` in
  // `outputsThatHold`.
  holds(fact: Fact): boolean {
    return this.factsThatHold.includes(fact.name);
  }

  reasons(conclusion: Conclusion): string[] {
    return this.rulesThatHold
      .filter((rule) => !rule.isVeto && isSameConclusion(rule.conclusion, conclusion))
      .map(premiseText);
  }

  vetoes(conclusion: Conclusion): string[] {
    return this.rulesThatHold
      .filter((rule) => rule.isVeto && isSameConclusion(rule.conclusion, conclusion))
      .map(premiseText);
  }

  // The summary of a base fact whose predicate returned one, whether the
  // fact holds or not. A hypothetical pull request has none.
  summary(factName: string): string | undefined {
    return this.printedValues.get(factName)?.summary;
  }

  details(factName: string): string | undefined {
    return this.printedValues.get(factName)?.details;
  }
}

// A rule set is a policy that `loadRuleSet()` has loaded for evaluation.
export interface RuleSet {
  readonly rules: readonly Rule[];
  readonly baseFacts: readonly BaseFact[];
  readonly exclusions: readonly (readonly [OutputName, OutputName])[];
  readonly namesOfFactsAnnouncedOnlyByComment: readonly string[];
  // Evaluates the rules once for each element. A base fact that an element
  // leaves out is false.
  evaluateBaseFacts(hypotheticalPullRequests: readonly BaseFacts[]): Verdict[];
  evaluate(pr: PullRequest, context: PredicateContext): Verdict;
}

// The Boolean operations of a type of values. `decideConclusion()` is written
// once over them, so that the evaluator decides a conclusion with booleans
// and the rule-set check decides it with decision diagrams.
export interface BooleanOperations<T> {
  readonly alwaysTrue: T;
  readonly alwaysFalse: T;
  and(left: T, right: T): T;
  or(left: T, right: T): T;
  not(value: T): T;
}

const BOOLEAN_OPERATIONS: BooleanOperations<boolean> = {
  alwaysTrue: true,
  alwaysFalse: false,
  and: (left, right) => left && right,
  or: (left, right) => left || right,
  not: (value) => !value,
};

export interface Decision<T> {
  holds: T;
  rulesOfConclusion: Rule[];
  // Whether every premise holds, for the rule at the same index of
  // `rulesOfConclusion`.
  premisesOfRuleHold: T[];
}

export function decideConclusion<T>(
  rules: readonly Rule[],
  conclusion: Conclusion,
  valueOfFact: (name: string) => T,
  operations: BooleanOperations<T>,
): Decision<T> {
  const rulesOfConclusion: Rule[] = [];
  const premisesOfRuleHold: T[] = [];
  let someReasonHolds = operations.alwaysFalse;
  let someVetoHolds = operations.alwaysFalse;
  for (const rule of rules) {
    if (!isSameConclusion(rule.conclusion, conclusion)) continue;
    let allPremisesHold = operations.alwaysTrue;
    for (const name of rule.premises) {
      allPremisesHold = operations.and(allPremisesHold, valueOfFact(name));
    }
    rulesOfConclusion.push(rule);
    premisesOfRuleHold.push(allPremisesHold);
    if (rule.isVeto) {
      someVetoHolds = operations.or(someVetoHolds, allPremisesHold);
    } else {
      someReasonHolds = operations.or(someReasonHolds, allPremisesHold);
    }
  }
  return {
    holds: operations.and(someReasonHolds, operations.not(someVetoHolds)),
    rulesOfConclusion,
    premisesOfRuleHold,
  };
}

export function derivedFactNamesWithRule(rules: readonly Rule[]): Set<string> {
  return new Set(
    rules
      .filter((rule) => rule.conclusion.kind === 'derived fact')
      .map((rule) => rule.conclusion.name),
  );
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

// The labels that start a notice period: the closing depends on the age of
// such a label, and no rule of a label reads that age. When a rule of a
// label reads a label age, that age only brings the label whose rule reads
// the age, and the label whose age is read starts no notice period.
export function labelsWithNoticePeriodOf({
  rules,
  baseFacts,
}: Pick<RuleSet, 'rules' | 'baseFacts'>): ReadonlySet<OwnedLabel> {
  const namesAffecting = (name: OutputName): string[] =>
    baseFactsAffecting(rules, { kind: 'output', name });
  const namesAffectingClosing = namesAffecting(OutputName.Close);
  const namesAffectingLabel = OWNED_LABELS.flatMap((label) =>
    namesAffecting(labelOutputName(label)),
  );
  return new Set(
    baseFacts
      .filter(
        ({ name }) => namesAffectingClosing.includes(name) && !namesAffectingLabel.includes(name),
      )
      .flatMap(labelsOfLabelAge),
  );
}

// The derived facts that the rules of the derived fact `name` read, each
// with the rules that read it.
function derivedFactsReadBy(rules: readonly Rule[], name: string): Map<string, Rule[]> {
  const derivedFactNames = derivedFactNamesWithRule(rules);
  const readDerivedFactNames = new Map<string, Rule[]>();
  for (const rule of rules.filter((candidate) =>
    isSameConclusion(candidate.conclusion, { kind: 'derived fact', name }),
  )) {
    for (const premise of rule.premises.filter((premise) => derivedFactNames.has(premise))) {
      readDerivedFactNames.set(premise, [...(readDerivedFactNames.get(premise) ?? []), rule]);
    }
  }
  return readDerivedFactNames;
}

// Orders the derived facts so that each follows the derived facts that its
// rules read, and throws an `InvalidRuleSetError` when no such order exists.
// The outputs need no order, because no rule reads one.
export function derivedFactOrder(rules: readonly Rule[]): string[] {
  const order: string[] = [];
  const orderedDerivedFactNames = new Set<string>();
  const path: string[] = [];
  const visitDerivedFact = (name: string): void => {
    if (orderedDerivedFactNames.has(name)) return;
    if (path.includes(name)) {
      const cycle = [...path.slice(path.indexOf(name)), name];
      const rulesOnCycle = cycle
        .slice(0, -1)
        .flatMap((from, index) => derivedFactsReadBy(rules, from).get(cycle[index + 1]!) ?? []);
      throw new InvalidRuleSetError([
        {
          kind: 'dependency cycle',
          rules: [...new Set(rulesOnCycle.map(ruleText))],
          detail: cycle.join(' reads '),
        },
      ]);
    }
    path.push(name);
    for (const readDerivedFact of derivedFactsReadBy(rules, name).keys()) {
      visitDerivedFact(readDerivedFact);
    }
    path.pop();
    orderedDerivedFactNames.add(name);
    order.push(name);
  };
  for (const name of derivedFactNamesWithRule(rules)) visitDerivedFact(name);
  return order;
}

export function loadRuleSet(
  policy: Pick<Policy, 'rules' | 'baseFacts' | 'exclusions' | 'namesOfFactsAnnouncedOnlyByComment'>,
): RuleSet {
  const { rules, baseFacts, exclusions, namesOfFactsAnnouncedOnlyByComment } = policy;
  const derivedFactNames = derivedFactOrder(rules);
  const outputs = new Set(
    rules.flatMap(({ conclusion }) => (conclusion.kind === 'output' ? [conclusion.name] : [])),
  );

  const deriveVerdict = (values: Map<string, boolean>, verdict: Verdict): Verdict => {
    const factHolds = (name: string): boolean => values.get(name) ?? false;
    for (const { name } of baseFacts) {
      if (factHolds(name)) verdict.factsThatHold.push(name);
    }
    const decideAndRecordRules = (conclusion: Conclusion): boolean => {
      const decision = decideConclusion(rules, conclusion, factHolds, BOOLEAN_OPERATIONS);
      for (const [index, rule] of decision.rulesOfConclusion.entries()) {
        if (decision.premisesOfRuleHold[index]) verdict.rulesThatHold.push(rule);
      }
      return decision.holds;
    };
    for (const name of derivedFactNames) {
      const holds = decideAndRecordRules({ kind: 'derived fact', name });
      values.set(name, holds);
      if (holds) verdict.factsThatHold.push(name);
    }
    for (const name of outputs) {
      if (decideAndRecordRules({ kind: 'output', name })) verdict.outputsThatHold.push(name);
    }
    return verdict;
  };

  return {
    rules,
    baseFacts,
    exclusions,
    namesOfFactsAnnouncedOnlyByComment,

    evaluateBaseFacts(hypotheticalPullRequests: readonly BaseFacts[]): Verdict[] {
      return hypotheticalPullRequests.map((values) =>
        deriveVerdict(new Map(Object.entries(values)), new Verdict(new Map())),
      );
    },

    evaluate(pr: PullRequest, context: PredicateContext): Verdict {
      const values = new Map<string, boolean>();
      const printedValues = new Map<string, Exclude<BaseFactValue, boolean>>();
      for (const { name, predicate } of baseFacts) {
        const value = predicate(pr, context);
        if (typeof value === 'boolean') {
          values.set(name, value);
        } else {
          values.set(name, value.holds);
          printedValues.set(name, value);
        }
      }
      return deriveVerdict(values, new Verdict(printedValues));
    },
  };
}

export interface PlannedOutputs {
  labels: OwnedLabel[];
  hasComment: boolean;
  shouldClose: boolean;
}

export function plannedOutputsOf(verdict: Verdict): PlannedOutputs {
  const holds = (name: OutputName): boolean => verdict.outputsThatHold.includes(name);
  return {
    labels: OWNED_LABELS.filter((label) => holds(labelOutputName(label))),
    hasComment: holds(OutputName.Comment),
    shouldClose: holds(OutputName.Close),
  };
}

// The base facts of a pull request once the labels `carriedLabels` are on
// it. A base fact that reads no label keeps its value. `labelAgeHolds`
// decides each label age, because how long a label has been on the pull
// request is known to the caller only.
export function baseFactsGivenLabels(
  ruleSet: RuleSet,
  baseFacts: BaseFacts,
  carriedLabels: readonly OwnedLabel[],
  labelAgeHolds: (labelAge: BaseFact) => boolean,
): BaseFacts {
  const carriedOutputs = carriedLabels.map(labelOutputName);
  const baseFactsWithLabels = { ...baseFacts };
  for (const baseFact of ruleSet.baseFacts) {
    if (baseFact.carriedLabelOutput) {
      baseFactsWithLabels[baseFact.name] = carriedOutputs.includes(baseFact.carriedLabelOutput);
    } else if (baseFact.ageOf.length > 0) {
      baseFactsWithLabels[baseFact.name] = labelAgeHolds(baseFact);
    }
  }
  return baseFactsWithLabels;
}

// What the rule set plans for a pull request once the labels
// `carriedLabels` are on it. A run in shadow mode applies no label, so its
// plan does not show what the rules plan once the labels are on the pull
// request, and this function derives that.
export function planGivenLabels(
  ruleSet: RuleSet,
  baseFacts: BaseFacts,
  carriedLabels: readonly OwnedLabel[],
  labelAgeHolds: (labelAge: BaseFact) => boolean,
): PlannedOutputs {
  return plannedOutputsOf(verdictGivenLabels(ruleSet, baseFacts, carriedLabels, labelAgeHolds));
}

// The verdict behind `planGivenLabels()`, for a caller that also reads a
// fact that is no output.
export function verdictGivenLabels(
  ruleSet: RuleSet,
  baseFacts: BaseFacts,
  carriedLabels: readonly OwnedLabel[],
  labelAgeHolds: (labelAge: BaseFact) => boolean,
): Verdict {
  const [verdict] = ruleSet.evaluateBaseFacts([
    baseFactsGivenLabels(ruleSet, baseFacts, carriedLabels, labelAgeHolds),
  ]);
  return verdict!;
}

// Returns the facts that make `output` hold in a verdict: the premises of
// its reasons that hold, and of the reasons of the derived facts among them.
export function factsLeadingTo(verdict: Verdict, output: OutputName): string[] {
  if (!verdict.outputsThatHold.includes(output)) return [];
  const facts = new Set<string>();
  const visitConclusion = (conclusion: Conclusion): void => {
    for (const rule of verdict.rulesThatHold) {
      if (rule.isVeto || !isSameConclusion(rule.conclusion, conclusion)) continue;
      for (const premise of rule.premises) {
        facts.add(premise);
        visitConclusion({ kind: 'derived fact', name: premise });
      }
    }
  };
  visitConclusion({ kind: 'output', name: output });
  return [...facts];
}

// Returns the base facts that make `output` hold in a verdict and have a
// summary. A consumer prints their summaries to say why the output holds.
export function supportingFacts(verdict: Verdict, output: OutputName): string[] {
  return factsLeadingTo(verdict, output).filter((fact) => verdict.summary(fact) !== undefined);
}
