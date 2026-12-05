import type { GateCategory } from '../core/contracts';

/**
 * How the engine obtains a result for a gate:
 * - `project-command`: runs the project's own command (known script name, stack default or config);
 * - `built-in`: the engine performs the check itself (secret scan, coverage threshold, audit parse);
 * - `composite`: derived from other gates of the same run.
 */
export type GateSupport = 'project-command' | 'built-in' | 'composite';

/**
 * Stack keys for default commands: a language or build tool, or a tool the project declares (test
 * runner, linter, type checker), so a gate runs only what the project actually uses.
 */
export type Ecosystem =
  | 'node'
  | 'go'
  | 'maven'
  | 'gradle'
  | 'python'
  | 'dotnet'
  | 'rust'
  | 'bundler'
  | 'composer'
  | 'swiftpm'
  | 'flutter'
  | 'dart'
  | 'cmake'
  | 'ctest'
  | 'android'
  | 'rspec'
  | 'minitest'
  | 'rubocop'
  | 'phpunit'
  | 'pest'
  | 'phpstan'
  | 'ruff'
  | 'mypy'
  | 'swiftlint'
  | 'ktlint'
  | 'detekt'
  | 'pytest-cov'
  | 'jacoco-gradle'
  | 'jacoco-maven'
  | 'coverlet'
  | 'simplecov-rspec'
  | 'simplecov-minitest';

const CMAKE_BUILD = 'cmake -S . -B build && cmake --build build';

/** Coverage command per stack; the report each writes is in COVERAGE_ARTIFACTS. */
const COVERAGE_DEFAULTS: Partial<Record<Ecosystem, string>> = {
  go: 'go test ./... -coverprofile=coverage.out',
  'pytest-cov': 'pytest -q --cov --cov-report=xml:coverage.xml',
  rust: 'cargo llvm-cov --lcov --output-path lcov.info',
  flutter: 'flutter test --coverage',
  swiftpm: 'swift test --enable-code-coverage',
  'jacoco-gradle': './gradlew test jacocoTestReport',
  'jacoco-maven': 'mvn -q test jacoco:report',
  coverlet: 'dotnet test --collect:"XPlat Code Coverage" --results-directory coverage',
  phpunit: 'vendor/bin/phpunit --coverage-cobertura coverage.xml',
  pest: 'vendor/bin/pest --coverage-cobertura coverage.xml',
  'simplecov-rspec': 'bundle exec rspec',
  'simplecov-minitest': 'bundle exec rake test',
};

/** Where each stack's coverage command writes its report (`*` matches one path segment). */
export const COVERAGE_ARTIFACTS: Partial<Record<Ecosystem, string>> = {
  go: 'coverage.out',
  'pytest-cov': 'coverage.xml',
  rust: 'lcov.info',
  flutter: 'coverage/lcov.info',
  swiftpm: '.build/debug/codecov/*.json',
  'jacoco-gradle': 'build/reports/jacoco/test/jacocoTestReport.xml',
  'jacoco-maven': 'target/site/jacoco/jacoco.xml',
  coverlet: 'coverage/*/coverage.cobertura.xml',
  phpunit: 'coverage.xml',
  pest: 'coverage.xml',
  'simplecov-rspec': 'coverage/.last_run.json',
  'simplecov-minitest': 'coverage/.last_run.json',
};

/**
 * Test command per stack that writes a per-test report (regression gates); the report is under
 * REPORT_DIR unless the tool has a fixed place. Node test scripts are handled in resolve.ts.
 */
export const TEST_REPORT_DEFAULTS: Partial<Record<Ecosystem, { command: string; artifact: string }>> = {
  go: { command: 'go test -json ./... > .ai-agent-setup/reports/go-test.json', artifact: '.ai-agent-setup/reports/go-test.json' },
  rust: { command: 'cargo test --no-fail-fast > .ai-agent-setup/reports/cargo-test.txt', artifact: '.ai-agent-setup/reports/cargo-test.txt' },
  python: { command: 'pytest -q --junitxml=.ai-agent-setup/reports/junit.xml', artifact: '.ai-agent-setup/reports/junit.xml' },
  maven: { command: 'mvn -q test -Dmaven.test.failure.ignore=true', artifact: 'target/surefire-reports/TEST-*.xml' },
  gradle: { command: './gradlew cleanTest test --continue', artifact: 'build/test-results/test/*.xml' },
  dotnet: { command: 'dotnet test --logger "trx;LogFileName=test.trx" --results-directory .ai-agent-setup/reports', artifact: '.ai-agent-setup/reports/test.trx' },
  rspec: { command: 'bundle exec rspec --format progress --format json --out .ai-agent-setup/reports/rspec.json', artifact: '.ai-agent-setup/reports/rspec.json' },
  phpunit: { command: 'vendor/bin/phpunit --log-junit .ai-agent-setup/reports/junit.xml', artifact: '.ai-agent-setup/reports/junit.xml' },
  pest: { command: 'vendor/bin/pest --log-junit .ai-agent-setup/reports/junit.xml', artifact: '.ai-agent-setup/reports/junit.xml' },
  swiftpm: { command: 'swift test --parallel --xunit-output .ai-agent-setup/reports/junit.xml', artifact: '.ai-agent-setup/reports/junit.xml' },
  flutter: { command: 'flutter test --machine > .ai-agent-setup/reports/flutter-test.json', artifact: '.ai-agent-setup/reports/flutter-test.json' },
  dart: { command: 'dart test --reporter json > .ai-agent-setup/reports/dart-test.json', artifact: '.ai-agent-setup/reports/dart-test.json' },
  ctest: { command: `${CMAKE_BUILD} && ctest --test-dir build --output-junit junit.xml`, artifact: 'build/junit.xml' },
};

/** The Istanbul json-summary that Node coverage scripts write. */
export const NODE_COVERAGE_ARTIFACT = 'coverage/coverage-summary.json';

/** Checks that compare the working tree with the base commit it starts from. */
export const BASE_CHECKS = ['no-regression', 'regression-proof', 'coverage-drop'] as const;
/** Checks of Spec Core and Design Core (ADR-018/019 drafts); opt-in, no profile requires them. */
export const SPEC_DESIGN_CHECKS = ['spec-trace', 'design-system', 'design-render', 'design-slop'] as const;
export type GateCheck = 'secret-scan' | 'coverage' | 'dependency-audit' | (typeof BASE_CHECKS)[number] | (typeof SPEC_DESIGN_CHECKS)[number];

export interface GateDefinition {
  id: string;
  version: string;
  category: GateCategory;
  title: string;
  support: GateSupport;
  /** package.json scripts tried in order. */
  scripts: string[];
  /** Stack defaults when no script matches. */
  defaults: Partial<Record<Ecosystem, string>>;
  timeoutMs: number;
  /** Built-in check applied after (or instead of) the command. */
  check?: GateCheck;
  /** Coverage: the minimum percentage; coverage-drop: the largest drop allowed, in points. */
  threshold?: number;
  /** Composite gates: the gates that must PASS. */
  requires?: string[];
}

const MINUTE = 60_000;

function gate(definition: Omit<GateDefinition, 'version' | 'scripts' | 'defaults' | 'timeoutMs'> & Partial<GateDefinition>): GateDefinition {
  return { version: '1.0.0', scripts: [], defaults: {}, timeoutMs: 10 * MINUTE, ...definition };
}

/** Gate registry (V2.2). Every category has at least one gate with an explicit support status. */
export const GATES: readonly GateDefinition[] = [
  gate({
    id: 'gate.build',
    category: 'build',
    title: 'Build',
    support: 'project-command',
    scripts: ['build'],
    defaults: { go: 'go build ./...', maven: 'mvn -q -DskipTests package', gradle: './gradlew assemble', dotnet: 'dotnet build', rust: 'cargo build', swiftpm: 'swift build', cmake: CMAKE_BUILD },
  }),
  gate({
    id: 'gate.unit-tests',
    category: 'unit',
    title: 'Unit tests',
    support: 'project-command',
    scripts: ['test:unit', 'test'],
    defaults: { go: 'go test ./...', maven: 'mvn -q test', gradle: './gradlew test', python: 'pytest -q', dotnet: 'dotnet test', rust: 'cargo test', rspec: 'bundle exec rspec', minitest: 'bundle exec rake test', phpunit: 'vendor/bin/phpunit', pest: 'vendor/bin/pest', swiftpm: 'swift test', flutter: 'flutter test', dart: 'dart test', ctest: `${CMAKE_BUILD} && ctest --test-dir build --output-on-failure` },
  }),
  gate({ id: 'gate.integration-tests', category: 'integration', title: 'Integration tests', support: 'project-command', scripts: ['test:integration', 'test:int'] }),
  gate({ id: 'gate.e2e-tests', category: 'e2e', title: 'End-to-end tests', support: 'project-command', scripts: ['test:e2e', 'e2e'], timeoutMs: 20 * MINUTE }),
  gate({
    id: 'gate.lint',
    category: 'static-analysis',
    title: 'Lint',
    support: 'project-command',
    scripts: ['lint'],
    defaults: {
      go: 'go vet ./...',
      rust: 'cargo clippy -- -D warnings',
      dotnet: 'dotnet format --verify-no-changes',
      rubocop: 'bundle exec rubocop',
      phpstan: 'vendor/bin/phpstan analyse --no-progress',
      ruff: 'ruff check .',
      swiftlint: 'swiftlint lint --strict',
      flutter: 'flutter analyze',
      dart: 'dart analyze',
      ktlint: './gradlew ktlintCheck',
      detekt: './gradlew detekt',
      android: './gradlew lint',
    },
  }),
  gate({ id: 'gate.typecheck', category: 'static-analysis', title: 'Type check', support: 'project-command', scripts: ['typecheck', 'type-check', 'tsc'], defaults: { mypy: 'mypy .', rust: 'cargo check' } }),
  gate({ id: 'gate.security-scan', category: 'security', title: 'Secret scan of uncommitted and untracked changes', support: 'built-in', defaults: {}, check: 'secret-scan', timeoutMs: MINUTE }),
  gate({
    id: 'gate.dependency-audit',
    version: '1.1.0',
    category: 'dependency-audit',
    title: 'Dependency audit (npm: high and critical; other stacks: any known vulnerability)',
    support: 'built-in',
    check: 'dependency-audit',
    timeoutMs: 2 * MINUTE,
  }),
  // 1.1.0: every metric (statements, branches, functions, lines) must meet the threshold; 1.0.0 checked lines only.
  gate({ id: 'gate.coverage-80', version: '1.1.0', category: 'unit', title: 'Coverage >= 80% (statements, branches, functions, lines)', support: 'built-in', scripts: ['test:coverage', 'coverage'], defaults: COVERAGE_DEFAULTS, check: 'coverage', threshold: 80 }),
  gate({ id: 'gate.coverage-95', version: '1.1.0', category: 'unit', title: 'Coverage >= 95% (statements, branches, functions, lines)', support: 'built-in', scripts: ['test:coverage', 'coverage'], defaults: COVERAGE_DEFAULTS, check: 'coverage', threshold: 95 }),
  gate({
    id: 'gate.no-regression',
    category: 'unit',
    title: 'No regression: every test that passed on the base branch still passes',
    support: 'built-in',
    check: 'no-regression',
    timeoutMs: 20 * MINUTE,
  }),
  gate({
    id: 'gate.regression-proof',
    category: 'unit',
    title: 'Regression proof: a test fails on the code before the fix and passes after it',
    support: 'built-in',
    check: 'regression-proof',
    timeoutMs: 20 * MINUTE,
  }),
  gate({
    id: 'gate.coverage-no-drop',
    category: 'unit',
    title: 'Coverage does not drop more than 0.5 points below the base branch',
    support: 'built-in',
    scripts: ['test:coverage', 'coverage'],
    defaults: COVERAGE_DEFAULTS,
    check: 'coverage-drop',
    threshold: 0.5,
    timeoutMs: 20 * MINUTE,
  }),
  gate({ id: 'gate.performance', category: 'performance', title: 'Performance budget', support: 'project-command', scripts: ['test:perf', 'perf', 'bench'] }),
  gate({ id: 'gate.accessibility', category: 'accessibility', title: 'Accessibility check', support: 'project-command', scripts: ['test:a11y', 'a11y'] }),
  gate({ id: 'gate.documentation', category: 'documentation', title: 'Documentation check', support: 'project-command', scripts: ['docs:check', 'lint:docs'] }),
  gate({
    id: 'gate.spec-trace',
    category: 'unit',
    title: 'Spec traceability: every scenario of every locked spec is proved by a named test that passes',
    support: 'built-in',
    check: 'spec-trace',
    timeoutMs: 20 * MINUTE,
  }),
  gate({
    id: 'gate.design-system',
    category: 'accessibility',
    title: 'Design tokens: text contrast at least 4.5:1, body text 16px, fonts cover the content language, no colour outside the tokens',
    support: 'built-in',
    check: 'design-system',
    timeoutMs: MINUTE,
  }),
  gate({
    id: 'gate.design-render',
    category: 'accessibility',
    title: 'Rendered pages: no horizontal overflow at 320, 768 and 1280 px in a headless browser, with screenshots',
    support: 'built-in',
    check: 'design-render',
    timeoutMs: 2 * MINUTE,
  }),
  gate({
    id: 'gate.design-slop',
    category: 'accessibility',
    title: 'Design source checks: no generic generated-UI patterns (P2) and no accessibility barriers in source (P1); P3 findings reported as advice',
    support: 'built-in',
    check: 'design-slop',
    timeoutMs: MINUTE,
  }),
  gate({
    id: 'gate.deployment-readiness',
    category: 'deployment-readiness',
    title: 'Deployment readiness',
    support: 'composite',
    requires: ['gate.build', 'gate.unit-tests', 'gate.security-scan'],
    timeoutMs: 0,
  }),
  // Spec intelligence gates (src/quality/spec-gates.ts): read files only, opt-in, routed by id.
  gate({ id: 'gate.spec-quality', category: 'documentation', title: 'Spec quality: every locked spec scores at least 80 on the readiness checks, with no contradiction', support: 'built-in', threshold: 80, timeoutMs: MINUTE }),
  gate({ id: 'gate.spec-contracts', category: 'documentation', title: 'Spec contracts: every contract a locked spec names exists and parses (OpenAPI, JSON Schema, GraphQL, protobuf)', support: 'built-in', timeoutMs: MINUTE }),
  gate({ id: 'gate.spec-tasks', category: 'documentation', title: 'Spec tasks: every task is recorded done with its files present; a blocked task fails', support: 'built-in', timeoutMs: MINUTE }),
  // Runtime verification gates (src/quality/runtime-gates.ts, P2): opt-in, routed by id.
  gate({ id: 'gate.contract-compat', category: 'integration', title: 'Contract compatibility: no breaking change to an OpenAPI, JSON Schema or GraphQL contract since the base commit', support: 'built-in', timeoutMs: 2 * MINUTE }),
  gate({ id: 'gate.runtime-journey', category: 'e2e', title: 'User journeys in a headless browser: every step passes, with no console error, uncaught exception or failed request', support: 'built-in', timeoutMs: 5 * MINUTE }),
  // Engineering Foundation gates (src/quality/foundation-gates.ts): opt-in, routed by id.
  gate({ id: 'gate.foundation-standards', category: 'static-analysis', title: 'Foundation standards: the machine checks of every adopted standard pass (boundaries, forbidden patterns, required files)', support: 'built-in', timeoutMs: 2 * MINUTE }),
  gate({ id: 'gate.foundation-provenance', category: 'security', title: 'Foundation provenance: applied code has an allowed license and passing test evidence at its registry version; edits since apply are listed', support: 'built-in', timeoutMs: MINUTE }),
  gate({ id: 'gate.license-compliance', category: 'dependency-audit', title: 'License compliance: no shipped npm package under a denied license, read offline from the lockfile', support: 'built-in', timeoutMs: MINUTE }),
  gate({ id: 'gate.spec-change', category: 'documentation', title: 'Spec changes: every active change proposal passes review and its lock still matches the change and the living spec', support: 'built-in', timeoutMs: MINUTE }),
];

export function gateById(id: string): GateDefinition | undefined {
  return GATES.find((definition) => definition.id === id);
}
