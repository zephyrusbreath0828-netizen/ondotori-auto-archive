import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// ローカル開発時のみ `/api` を `vercel dev`（既定ポート3000）へ転送します。
// 本番（Vercel）では同一オリジンの Serverless Functions が応答します。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.API_DEV_ORIGIN ?? 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
