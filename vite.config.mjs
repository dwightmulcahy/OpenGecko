// Vite config. Modes: "web" (multi-file, CSP-friendly: worker in its own file),
// "offline" (one self-contained index.html with the worker inlined, works from file://).
// `npm run dev` uses mode "development", which behaves like "web".
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const root = fileURLToPath(new URL('./src', import.meta.url));

export default defineConfig(({ mode }) => ({
  root,
  base: './',
  publicDir: 'public',
  plugins: mode === 'offline' ? [viteSingleFile()] : [],
  build: {
    target: 'es2022',
    outDir: fileURLToPath(new URL(`./dist/${mode === 'offline' ? 'offline' : 'web'}`, import.meta.url)),
    emptyOutDir: true,
  },
  worker: { format: 'iife' },
}));
