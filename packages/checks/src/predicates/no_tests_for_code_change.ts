import type { BaseFactValue } from '../rules/model.js';
import type { PullRequest } from '../types.js';

// The list is limited to the languages that the Jaeger org ships.
const CODE_EXTENSIONS = new Set(['go', 'ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'java', 'rb']);

function isTestFile(path: string): boolean {
  const lower = path.toLowerCase();
  const basename = path.split('/').pop() ?? '';

  if (
    lower.endsWith('_test.go') ||
    /\.(test|spec)\.(ts|tsx|js|jsx)$/.test(lower) ||
    /^test_.*\.py$/.test(basename.toLowerCase()) ||
    /_test\.py$/.test(lower) ||
    /_test\.rs$/.test(lower)
  ) {
    return true;
  }

  // JUnit names a test `TestFoo.java`, `FooTest.java`, `FooTests.java` or
  // `FooIT.java`. The basename is matched with its case, because in lower
  // case `Contest.java` ends with `test.java` and is not a test.
  if (basename.endsWith('.java') && isJavaTest(basename)) return true;

  // Match path segments rather than substrings so `tests/foo.go` (no
  // leading slash, at the repo root) and `pkg/tests/foo.go` are both
  // recognised.
  const segments = lower.split('/');
  return (
    segments.includes('test') ||
    segments.includes('tests') ||
    segments.includes('__tests__') ||
    segments.includes('spec')
  );
}

function isJavaTest(basename: string): boolean {
  return (
    /[a-z0-9_]Test\.java$/.test(basename) ||
    /[a-z0-9_]Tests\.java$/.test(basename) ||
    /[a-z0-9_]IT\.java$/.test(basename) ||
    /^Test[A-Z]/.test(basename) ||
    basename === 'Test.java' ||
    basename === 'Tests.java'
  );
}

function isCodeFile(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase();
  return ext !== undefined && CODE_EXTENSIONS.has(ext);
}

const EXEMPT_LABELS = new Set(['docs', 'documentation', 'ci', 'trivial', 'chore']);

export function noTestsForCodeChangePredicate(pr: PullRequest): BaseFactValue {
  if (pr.labels.some((l) => EXEMPT_LABELS.has(l.toLowerCase()))) {
    return {
      holds: false,
      summary: 'Test-coverage check skipped (PR labelled docs/ci/trivial)',
    };
  }
  const codeFiles = pr.files.filter(isCodeFile).filter((f) => !isTestFile(f));
  if (codeFiles.length === 0) {
    return { holds: false, summary: 'No source files changed' };
  }
  const touchedTests = pr.files.some(isTestFile);
  const triggered = !touchedTests;
  return {
    holds: triggered,
    summary: triggered
      ? `${codeFiles.length} source file(s) changed but no tests were added or modified`
      : 'Tests were added or modified alongside the source changes',
    details: triggered
      ? 'Add or update tests covering the change. If the change genuinely doesn’t need tests (refactor, dep bump, etc.), apply a `trivial` or `chore` label to skip this check.'
      : undefined,
  };
}
