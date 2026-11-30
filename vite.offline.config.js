import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * Offline distribution build: `pnpm build:offline`
 * Produces dist-offline/index.html with all JS, CSS and fonts inlined, so the
 * board can be opened directly from disk (file://) with no server at all.
 */
export default defineConfig({
  plugins: [tailwindcss(), viteSingleFile()],
  publicDir: false,
  build: {
    target: 'es2022',
    outDir: 'dist-offline',
    emptyOutDir: true,
    cssCodeSplit: false,
  },
});
