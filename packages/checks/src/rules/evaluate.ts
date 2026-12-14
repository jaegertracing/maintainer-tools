// This file evaluates a policy. It orders the derived facts so that each
// follows the derived facts that its rules read. It decides every derived
// fact in one pass over that order, and then it decides every output.

import type { PullRequest, PredicateContext } from '../types.js';
import {
  isSameConclusion,
  labelOutputName,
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
// The pull request is a real one, or a hypothetical one that the rule-set
// check makes up to enumerate what the rules decide.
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
  // Evaluates the rules once for each element. A base fact that an element
  // leaves out is false.
  evaluateBaseFacts(hypotheticalPullRequests: readonly BaseFacts[]): Verdict[];
  evaluate(pr: PullRequest, context: PredicateContext): Verdict;
}

interface Decision {
  holds: boolean;
  rulesThatHold: Rule[];
}

export function decideConclusion(
  rules: readonly Rule[],
  conclusion: Conclusion,
  factHolds: (name: string) => boolean,
): Decision {
  const rulesThatHold = rules.filter(
    (rule) => isSameConclusion(rule.conclusion, conclusion) && rule.premises.every(factHolds),
  );
  const hasReason = rulesThatHold.some((rule) => !rule.isVeto);
  const hasVeto = rulesThatHold.some((rule) => rule.isVeto);
  return { holds: hasReason && !hasVeto, rulesThatHold };
}

export function derivedFactNamesWithRule(rules: readonly Rule[]): Set<string> {
  return new Set(
    rules
      .filter((rule) => rule.conclusion.kind === 'derived fact')
      .map((rule) => rule.conclusion.name),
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

export function loadRuleSet(policy: Pick<Policy, 'rules' | 'baseFacts' | 'exclusions'>): RuleSet {
  const { rules, baseFacts, exclusions } = policy;
  const derivedFactNames = derivedFactOrder(rules);
  const outputs = new Set(
    rules.flatMap(({ conclusion }) => (conclusion.kind === 'output' ? [conclusion.name] : [])),
  );

  const deriveVerdict = (values: Map<string, boolean>, verdict: Verdict): Verdict => {
    const factHolds = (name: string): boolean => values.get(name) ?? false;
    for (const { name } of baseFacts) {
      if (factHolds(name)) verdict.factsThatHold.push(name);
    }
    for (const name of derivedFactNames) {
      const decision = decideConclusion(rules, { kind: 'derived fact', name }, factHolds);
      values.set(name, decision.holds);
      if (decision.holds) verdict.factsThatHold.push(name);
      verdict.rulesThatHold.push(...decision.rulesThatHold);
    }
    for (const name of outputs) {
      const decision = decideConclusion(rules, { kind: 'output', name }, factHolds);
      if (decision.holds) verdict.outputsThatHold.push(name);
      verdict.rulesThatHold.push(...decision.rulesThatHold);
    }
    return verdict;
  };

  return {
    rules,
    baseFacts,
    exclusions,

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

// Returns the base facts that make `output` hold in a verdict and have a
// summary. A consumer prints their summaries to say why the output holds.
export function supportingFacts(verdict: Verdict, output: OutputName): string[] {
  if (!verdict.outputsThatHold.includes(output)) return [];
  const facts = new Set<string>();
  const visitConclusion = (conclusion: Conclusion): void => {
    for (const rule of verdict.rulesThatHold) {
      if (rule.isVeto || !isSameConclusion(rule.conclusion, conclusion)) continue;
      for (const premise of rule.premises) {
        if (verdict.summary(premise) !== undefined) facts.add(premise);
        visitConclusion({ kind: 'derived fact', name: premise });
      }
    }
  };
  visitConclusion({ kind: 'output', name: output });
  return [...facts];
}
