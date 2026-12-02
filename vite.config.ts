import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  base: './',
  // Two pages: the landing page at the root and the planner at plan/.
  build: { rollupOptions: { input: { landing: 'index.html', plan: 'plan/index.html' } } },
  server: { proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true } } },
  test: { include: ['tests/**/*.test.ts'], maxWorkers: 1, fileParallelism: false },
});
