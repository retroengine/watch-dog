import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Package fences (section 12.4). Each block lists everything its packages may not import,
// because a later block setting `no-restricted-imports` replaces an earlier one for the same file.
const probe = { name: '@watchdog/probe', message: 'Only the worker may request user-supplied URLs.' };
const db = { name: '@watchdog/db', message: 'The web app never touches the database.' };
const core = { name: '@watchdog/core', message: 'core uses Node and the database; it is not browser-safe.' };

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
  {
    files: ['apps/api/**', 'packages/core/**', 'packages/db/**'],
    rules: { 'no-restricted-imports': ['error', { paths: [probe] }] },
  },
  {
    files: ['apps/web/**'],
    rules: { 'no-restricted-imports': ['error', { paths: [probe, db, core] }] },
  },
  {
    files: ['packages/shared/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [probe, db, core],
          patterns: [{ group: ['node:*'], message: 'packages/shared must stay browser-safe.' }],
        },
      ],
    },
  },
);
