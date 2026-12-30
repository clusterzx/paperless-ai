import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backend = `http://localhost:${process.env.PAPERLESS_AI_PORT ?? 3000}`;

/**
 * The files pdf.js loads while it draws a PDF (src/web/components/PdfViewer.tsx): character maps, the
 * standard fonts and the image decoders in JavaScript, with their licenses. The folder has the version in
 * its name, because browsers keep everything below /assets.
 */
function pdfjsAssets(): Plugin {
  const manifest = createRequire(import.meta.url).resolve('pdfjs-dist/package.json');
  const root = path.dirname(manifest);
  const { version } = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string };
  const base = `assets/pdfjs-${version}/`;
  const files = new Map<string, string>();
  for (const dir of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const name of fs.readdirSync(path.join(root, dir))) {
      // GPL: without them pdf.js takes the sans-serif font of the device for text whose font is not in the PDF.
      if (/liberation/i.test(name)) continue;
      if (dir === 'wasm' && !/_nowasm_fallback\.js$|^LICENSE_.*(JBIG2|OPENJPEG)$/.test(name)) continue;
      files.set(`${base}${dir}/${name}`, path.join(root, dir, name));
    }
  }
  return {
    name: 'pdfjs-assets',
    generateBundle() {
      for (const [fileName, file] of files) this.emitFile({ type: 'asset', fileName, source: fs.readFileSync(file) });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get((req.url ?? '').split('?')[0]!.slice(1));
        if (!file) return next();
        if (file.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript');
        res.end(fs.readFileSync(file));
      });
    },
  };
}

export default defineConfig({
  root: 'src/web',
  base: '/',
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  resolve: { alias: { '@shared': path.resolve(import.meta.dirname, 'src/shared') } },
  build: {
    outDir: '../../dist/public',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 800,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: backend, changeOrigin: false },
      '/health': backend,
      '/chat/': backend,
    },
  },
});
