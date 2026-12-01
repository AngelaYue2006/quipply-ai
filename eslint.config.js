import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'data/**', 'src/db/migrations/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Every model call must go through src/llm/ (CLAUDE.md).
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@anthropic-ai/sdk', '@anthropic-ai/sdk/*', '@google/genai', '@google/genai/*'], message: 'Call models through src/llm/ only.' },
          ],
        },
      ],
    },
  },
  {
    files: ['src/llm/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
  // Auto-apply: nothing in the server code may click, tap, check or press keys on a page except
  // src/browser/safe-click.ts (field options only, and the checked submit button), src/browser/keys.ts (typing
  // without Enter) and src/browser/human/ (person-like input: plans refuse newlines, clicks come after safeClick's
  // checks). The dashboard (web/) is excluded: it's our own UI, not a job site.
  {
    files: ['src/**/*.ts', 'scripts/**/*.ts'],
    ignores: ['src/browser/safe-click.ts', 'src/browser/keys.ts', 'src/browser/human/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name=/^(click|dblclick|tap|check|uncheck|setChecked|press|submit|requestSubmit|dispatchEvent)$/]",
          message: 'Clicks and key presses on job sites go through safeClick() / typeText() in src/browser/ only.',
        },
        {
          selector: "CallExpression[callee.object.property.name='keyboard']",
          message: 'Use typeText() in src/browser/keys.ts (it refuses Enter).',
        },
      ],
    },
  },
  // The UI check clicks and types in our own dashboard on localhost only (it blocks every other host).
  {
    files: ['scripts/ui-check.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
);
