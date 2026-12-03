import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { designTokens } from './tokens-plugin.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

export default defineConfig({
  plugins: [
    designTokens({
      tokensPath: path.join(repoRoot, 'design/tokens.json'),
      outFile: path.join(here, 'src/styles/tokens.generated.css'),
    }),
    react(),
    tailwindcss(),
  ],
  server: { host: true, port: 5173, fs: { allow: [repoRoot] } },
  preview: { host: true, port: 4173 },
  build: { target: 'es2022', sourcemap: false },
});
