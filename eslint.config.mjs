import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import sonarjs from 'eslint-plugin-sonarjs';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'test'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    plugins: { sonarjs },
    languageOptions: {
      // Type-aware linting is required by the S2933 equivalent below.
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // @typescript-eslint rules are NOT part of the SonarQube profile; the equivalent
      // Sonar rules are provided by sonarjs below, so silence the duplicative/style ones.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      // SonarQube rule set (typescript:*)
      ...sonarjs.configs.recommended.rules,
      'sonarjs/cognitive-complexity': ['error', 15], // S3776
      'sonarjs/no-nested-template-literals': 'error', // S4624
      // Sonar rules with no sonarjs implementation - covered by their ESLint equivalents:
      '@typescript-eslint/prefer-readonly': 'error', // S2933
      'max-params': ['error', 7], // S107
      // S6606 (prefer ?? over ||) cannot be checked here: its only ESLint equivalent needs
      // strictNullChecks, which this tsconfig keeps off.
      // S9382 (await inside a loop) is intentionally sequential everywhere it occurs: each iteration
      // writes inside a Prisma transaction using the previous iteration's accumulated totals.
      // Demo credentials shown on the login screen are intentional sample data, not secrets.
      'sonarjs/no-hardcoded-passwords': 'off', // S2068 (documented false positive)
    },
  },
);
