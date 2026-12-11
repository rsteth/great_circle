import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
export default defineConfig(({mode}) => ({
  plugins: [react()],
  base: './',
  // Two pages: the landing page at the root and the planner at plan/.
  build: { rollupOptions: { input: mode === 'workbench' ? 'workbench/index.html' : { landing: 'index.html', plan: 'plan/index.html' } } },
  server: mode === 'workbench'
    ? { cors: { origin: ['null', /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/] } }
    : { proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true } } },
  test: { include: ['tests/**/*.test.ts'], maxWorkers: 1, fileParallelism: false },
}));
