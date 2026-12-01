import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

// Modules that must stay unit-testable without the VS Code host.
const vscodeFreeGlobs = [
  'src/api/**/*.ts',
  'src/state/**/*.ts',
  'src/poll/**/*.ts',
  'src/discovery/**/*.ts',
  'src/diagnose/**/*.ts',
  'src/session/**/*.ts',
  'src/git/remoteParser.ts',
  'src/config/parse.ts',
  'src/views/treeModel.ts',
  'src/util/redact.ts',
  'src/util/logger.ts',
];

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', '.vscode-test/**', '*.vsix'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'error',
    },
  },
  {
    files: vscodeFreeGlobs,
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'vscode', message: 'This module must not depend on the VS Code API.' }] },
      ],
    },
  },
  {
    files: ['esbuild.mjs'],
    languageOptions: { globals: { process: 'readonly' } },
  },
  prettier,
);
