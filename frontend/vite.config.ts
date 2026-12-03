import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readVexVersion(): string {
  const versionFile = path.resolve(__dirname, '../VERSION');
  if (fs.existsSync(versionFile)) {
    const raw = fs.readFileSync(versionFile, 'utf8').trim();
    if (raw) return raw.replace(/^v/, '');
  }
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
    version?: string;
  };
  return pkg.version ?? '0.0.0-dev';
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __VEX_VERSION__: JSON.stringify(readVexVersion()),
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          recharts: ['recharts'],
          xterm: ['@xterm/xterm', '@xterm/addon-fit'],
          novnc: ['@novnc/novnc'],
          lucide: ['lucide-react'],
        },
      },
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      target: 'esnext',
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
