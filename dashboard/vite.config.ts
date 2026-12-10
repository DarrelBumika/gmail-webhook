import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const target = process.env.API_PROXY_TARGET ?? 'http://localhost:3000';
const apiPrefixes = [
  '/dashboard/api',
  '/auth/google',
  '/stats',
  '/mailboxes',
  '/messages',
  '/deliveries',
  '/settings',
  '/ai',
  '/discord',
  '/auth',
  '/health',
];

export default defineConfig({
  base: '/dashboard/',
  plugins: [react()],
  server: {
    port: 3001,
    strictPort: true,
    proxy: Object.fromEntries(
      apiPrefixes.map((prefix) => [prefix, { target }]),
    ),
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
