import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Package fences (section 12.4). A later block setting `no-restricted-imports` replaces an earlier one
// for the same file, so each area lists everything it may not import, generated below.
const probe = { name: '@watchdog/probe', message: 'Only the worker may request user-supplied URLs.' };
const db = { name: '@watchdog/db', message: 'The web app never touches the database.' };
const core = { name: '@watchdog/core', message: 'core uses Node and the database; it is not browser-safe.' };
const mockTarget = { name: '@watchdog/mock-target', message: 'Test infrastructure; import it only from tests.' };
const nodeBuiltins = { group: ['node:*'], message: 'packages/shared must stay browser-safe.' };

const areas = [
  { dirs: ['apps/api', 'packages/core', 'packages/db'], paths: [probe] },
  { dirs: ['apps/worker', 'packages/probe', 'tools/seed'], paths: [] },
  { dirs: ['apps/web'], paths: [probe, db, core] },
  { dirs: ['packages/shared'], paths: [probe, db, core], patterns: [nodeBuiltins] },
];
const TEST_FILES = ['**/*.test.ts', '**/*.test.tsx', '**/*.e2e.ts', '**/test-helpers.ts', '**/test/**'];

function fence(paths, patterns = []) {
  return { 'no-restricted-imports': ['error', { paths, patterns }] };
}

const fences = areas.flatMap(({ dirs, paths, patterns }) => [
  // Production code: the area's fences plus the mock target.
  { files: dirs.map((d) => `${d}/**`), ignores: TEST_FILES, rules: fence([...paths, mockTarget], patterns) },
  // Tests in the same area may use the mock target.
  { files: dirs.flatMap((d) => TEST_FILES.map((t) => `${d}/${t}`)), rules: fence(paths, patterns) },
]);

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.react-router/**', 'docs/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // `_name` marks a parameter that must exist but isn't used (Express error handlers need all four).
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  ...fences,
  {
    // The service worker (section M13 F) is a plain script in the browser's worker scope.
    files: ['apps/web/public/sw.js'],
    languageOptions: { sourceType: 'script', globals: { self: 'readonly', URL: 'readonly' } },
  },
);
