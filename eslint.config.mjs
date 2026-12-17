import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      'out/**',
      'dist/**',
      'release/**',
      'node_modules/**',
      'coverage/**',
      'resources/**',
      'docs/**',
      '_work/**',
      'tests/e2e/fixtures/**',
      '*.log',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/main/**/*.ts', 'src/preload/**/*.ts', '*.{ts,mjs,js}', 'scripts/**/*.{mjs,js}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['src/renderer/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['src/renderer/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'electron', message: '渲染层不得直接访问 Electron；请通过 window.windowRecipe API。' },
            { name: 'better-sqlite3', message: '渲染层不得访问数据库。' },
            { name: 'uiohook-napi', message: '渲染层不得访问系统输入钩子。' },
          ],
          patterns: [
            { group: ['node:*'], message: '渲染层不得导入 Node 内置模块。' },
            { group: ['**/main/**', '@main/*'], message: '渲染层不得导入主进程代码。' },
          ],
        },
      ],
    },
  },
  {
    files: ['src/shared/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'electron', message: 'shared 必须保持纯 TypeScript，可在主进程、渲染层与测试中复用。' },
            { name: 'better-sqlite3', message: 'shared 不得访问数据库。' },
            { name: 'uiohook-napi', message: 'shared 不得访问系统输入钩子。' },
          ],
          patterns: [{ group: ['node:*'], message: 'shared 不得导入 Node 内置模块。' }],
        },
      ],
    },
  },
  {
    files: ['src/main/**/*.ts', 'src/preload/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['tests/**/*.{ts,mjs,js}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
);
