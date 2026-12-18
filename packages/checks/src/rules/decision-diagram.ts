// This file implements reduced ordered binary decision diagrams, the form of
// a Boolean formula that Randal Bryant described in "Graph-Based Algorithms
// for Boolean Function Manipulation" (1986). The file knows variables by
// name and nothing about rules.

// A diagram is the canonical form of one Boolean formula: two diagrams of
// one `DecisionDiagrams` object stand for the same formula exactly when they
// are the same object, so `===` compares two formulas. A decision node reads
// one variable and continues at `whenTrue` or at `whenFalse`, and a terminal
// is the formula that is always true or always false.
export type Diagram = Terminal | DecisionNode;

interface Terminal {
  readonly id: number;
  readonly value: boolean;
}

interface DecisionNode {
  // The number of the node, by which the tables of `DecisionDiagrams` name it.
  readonly id: number;
  // The position of the variable of the node in the order of the variables.
  // Every decision node below this one reads a later variable.
  readonly variableIndex: number;
  readonly whenFalse: Diagram;
  readonly whenTrue: Diagram;
}

// The formula that holds for no values of the variables.
export const ALWAYS_FALSE: Diagram = { id: 0, value: false };
// The formula that holds for all values of the variables.
export const ALWAYS_TRUE: Diagram = { id: 1, value: true };

export function isTerminal(diagram: Diagram): diagram is Terminal {
  return 'value' in diagram;
}

function variableIndexOf(diagram: Diagram): number {
  return isTerminal(diagram) ? Infinity : diagram.variableIndex;
}

// The diagram that `diagram` becomes once the variable at `variableIndex`
// has `value`. No node of `diagram` reads an earlier variable.
function branchOf(diagram: Diagram, variableIndex: number, value: boolean): Diagram {
  if (isTerminal(diagram) || diagram.variableIndex !== variableIndex) return diagram;
  return value ? diagram.whenTrue : diagram.whenFalse;
}

// The diagrams over one ordered list of variables. The object keeps one node
// for each distinct formula that it has built, which is what makes a diagram
// canonical, so a method takes only diagrams that the same object returned.
export class DecisionDiagrams {
  readonly #variableNames: readonly string[];
  readonly #variableIndexByName: ReadonlyMap<string, number>;
  readonly #decisionNodeByBranches = new Map<string, DecisionNode>();
  readonly #ifThenElseResults = new Map<string, Diagram>();

  constructor(variableNames: readonly string[]) {
    this.#variableNames = variableNames;
    this.#variableIndexByName = new Map(variableNames.map((name, index) => [name, index]));
  }

  // The formula that holds exactly when the variable `name` is true.
  variable(name: string): Diagram {
    return this.#decisionNode(this.#variableIndex(name), ALWAYS_FALSE, ALWAYS_TRUE);
  }

  and(left: Diagram, right: Diagram): Diagram {
    return this.ifThenElse(left, right, ALWAYS_FALSE);
  }

  or(left: Diagram, right: Diagram): Diagram {
    return this.ifThenElse(left, ALWAYS_TRUE, right);
  }

  not(diagram: Diagram): Diagram {
    return this.ifThenElse(diagram, ALWAYS_FALSE, ALWAYS_TRUE);
  }

  anyOf(diagrams: readonly Diagram[]): Diagram {
    return diagrams.reduce((left, right) => this.or(left, right), ALWAYS_FALSE);
  }

  // The formula that has the value of `whenTrue` where `condition` holds and
  // the value of `whenFalse` elsewhere.
  ifThenElse(condition: Diagram, whenTrue: Diagram, whenFalse: Diagram): Diagram {
    if (condition === ALWAYS_TRUE) return whenTrue;
    if (condition === ALWAYS_FALSE) return whenFalse;
    if (whenTrue === whenFalse) return whenTrue;
    if (whenTrue === ALWAYS_TRUE && whenFalse === ALWAYS_FALSE) return condition;
    const key = `${condition.id},${whenTrue.id},${whenFalse.id}`;
    const knownResult = this.#ifThenElseResults.get(key);
    if (knownResult !== undefined) return knownResult;
    const variableIndex = Math.min(
      variableIndexOf(condition),
      variableIndexOf(whenTrue),
      variableIndexOf(whenFalse),
    );
    const branch = (value: boolean): Diagram =>
      this.ifThenElse(
        branchOf(condition, variableIndex, value),
        branchOf(whenTrue, variableIndex, value),
        branchOf(whenFalse, variableIndex, value),
      );
    const result = this.#decisionNode(variableIndex, branch(false), branch(true));
    this.#ifThenElseResults.set(key, result);
    return result;
  }

  // The formula of the other variables that holds exactly when `diagram`
  // holds for every combination of values of the variables `variableNames`.
  forAll(diagram: Diagram, variableNames: readonly string[]): Diagram {
    const quantifiedIndexes = new Set(variableNames.map((name) => this.#variableIndex(name)));
    return this.#rebuiltDiagram(diagram, (variableIndex, whenFalse, whenTrue) =>
      quantifiedIndexes.has(variableIndex)
        ? this.and(whenFalse, whenTrue)
        : this.#decisionNode(variableIndex, whenFalse, whenTrue),
    );
  }

  // The formula that `diagram` becomes when each variable that
  // `replacements` names is replaced by its diagram. All variables are
  // replaced at once: a variable inside a replacement is not replaced again.
  substitute(diagram: Diagram, replacements: ReadonlyMap<string, Diagram>): Diagram {
    const replacementByIndex = new Map(
      [...replacements].map(([name, replacement]) => [this.#variableIndex(name), replacement]),
    );
    return this.#rebuiltDiagram(diagram, (variableIndex, whenFalse, whenTrue) =>
      this.ifThenElse(
        replacementByIndex.get(variableIndex) ??
          this.#decisionNode(variableIndex, ALWAYS_FALSE, ALWAYS_TRUE),
        whenTrue,
        whenFalse,
      ),
    );
  }

  // Values of some variables for which `diagram` holds whatever values the
  // other variables take, or undefined when it holds for no values. A
  // variable is true in it only when the formula cannot hold with the
  // variable false, given the values chosen for the earlier variables.
  satisfyingAssignment(diagram: Diagram): Record<string, boolean> | undefined {
    if (diagram === ALWAYS_FALSE) return undefined;
    const assignment: Record<string, boolean> = {};
    let node = diagram;
    while (!isTerminal(node)) {
      // Every diagram but `ALWAYS_FALSE` holds for some values, because a
      // decision node whose two branches are the same node does not exist.
      const value = node.whenFalse === ALWAYS_FALSE;
      assignment[this.#variableNames[node.variableIndex]!] = value;
      node = value ? node.whenTrue : node.whenFalse;
    }
    return assignment;
  }

  #variableIndex(name: string): number {
    const variableIndex = this.#variableIndexByName.get(name);
    if (variableIndex === undefined) throw new Error(`the diagrams have no variable ${name}`);
    return variableIndex;
  }

  #decisionNode(variableIndex: number, whenFalse: Diagram, whenTrue: Diagram): Diagram {
    if (whenFalse === whenTrue) return whenFalse;
    const key = `${variableIndex},${whenFalse.id},${whenTrue.id}`;
    let node = this.#decisionNodeByBranches.get(key);
    if (node === undefined) {
      node = { id: this.#decisionNodeByBranches.size + 2, variableIndex, whenFalse, whenTrue };
      this.#decisionNodeByBranches.set(key, node);
    }
    return node;
  }

  // Rebuilds `diagram` from its terminals upward: `replacementOfNode` returns
  // what replaces a decision node, given its variable and its rebuilt
  // branches.
  #rebuiltDiagram(
    diagram: Diagram,
    replacementOfNode: (variableIndex: number, whenFalse: Diagram, whenTrue: Diagram) => Diagram,
  ): Diagram {
    const rebuiltDiagramByNode = new Map<Diagram, Diagram>();
    const rebuiltDiagramAt = (node: Diagram): Diagram => {
      if (isTerminal(node)) return node;
      let rebuiltDiagram = rebuiltDiagramByNode.get(node);
      if (rebuiltDiagram === undefined) {
        rebuiltDiagram = replacementOfNode(
          node.variableIndex,
          rebuiltDiagramAt(node.whenFalse),
          rebuiltDiagramAt(node.whenTrue),
        );
        rebuiltDiagramByNode.set(node, rebuiltDiagram);
      }
      return rebuiltDiagram;
    };
    return rebuiltDiagramAt(diagram);
  }
}
