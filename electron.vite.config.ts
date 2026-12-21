import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

/**
 * 构建时读取 `.secrets/relay.json`（不提交到仓库），把内置 AI 中转的地址与
 * 中转访问口令注入主进程。未提供该文件时保持空配置，应用会使用本地模板降级。
 */
function loadBuiltinAi(): { baseUrl: string; appToken: string; model: string; visionModel: string } {
  const fallback = { baseUrl: '', appToken: '', model: 'deepseek-flash', visionModel: 'deepseek-flash' };
  try {
    const file = resolve(__dirname, '.secrets/relay.json');
    if (!existsSync(file)) return fallback;
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const rawUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim().replace(/\/+$/, '') : '';
    const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : 'deepseek-flash';
    const visionModel =
      typeof raw.visionModel === 'string' && raw.visionModel.trim() ? raw.visionModel.trim() : model;
    return {
      baseUrl: rawUrl && !/\/v1$/i.test(rawUrl) ? `${rawUrl}/v1` : rawUrl,
      appToken: typeof raw.appToken === 'string' ? raw.appToken.trim() : '',
      model,
      visionModel,
    };
  } catch {
    return fallback;
  }
}

const builtinAi = loadBuiltinAi();

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: {
      __WR_BUILTIN_AI__: JSON.stringify(builtinAi),
    },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared') },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared') },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    base: './',
    plugins: [react()],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        '@shared': resolve(__dirname, 'src/shared'),
      },
    },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
  },
});
