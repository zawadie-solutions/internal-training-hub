import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const PDFJS = fileURLToPath(new URL('./node_modules/pdfjs-dist/', import.meta.url));
const FOLDERS = ['cmaps', 'standard_fonts', 'wasm'];
// Content types for the dev server (the built app is served by Express, which sets its own).
const TYPES = {
  '.js': 'application/javascript', '.mjs': 'application/javascript', '.wasm': 'application/wasm',
  '.ttf': 'font/ttf', '.pfb': 'application/x-font-type1', '.bcmap': 'application/octet-stream',
};

/** pdf.js loads fonts, character maps and decoders by address: serve them from our own site (the SOP reader, FR-DOC-01). */
function pdfjsFiles() {
  return {
    name: 'pdfjs-files',
    generateBundle() {
      for (const folder of FOLDERS) {
        for (const file of readdirSync(path.join(PDFJS, folder))) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${folder}/${file}`, source: readFileSync(path.join(PDFJS, folder, file)) });
        }
      }
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const [, folder, file] = req.url.split('?')[0].split('/');
        if (!FOLDERS.includes(folder) || !/^[\w-][\w.-]*$/.test(file ?? '')) return next();
        const full = path.join(PDFJS, folder, file);
        if (!existsSync(full)) return next();
        res.setHeader('Content-Type', TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return createReadStream(full)
          .on('error', (err) => {
            if (res.headersSent) res.destroy(err);
            else next(err);
          })
          .pipe(res);
      });
    },
  };
}

export default defineConfig({
  root: 'client',
  plugins: [react(), tailwindcss(), pdfjsFiles()],
  // Never inline assets as data: URIs. The content security policy only allows fonts from our own address.
  build: { assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
