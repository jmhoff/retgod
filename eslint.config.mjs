import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';

export default [
  { ignores: ['public/**', 'node_modules/**', '.wrangler/**'] },
  {
    files: ['frontend/**/*.ts', 'sw/**/*.ts', 'src/**/*.ts', 'shared/**/*.ts', 'test/**/*.ts'],
    languageOptions: { parser: tsParser },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
];
