import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function copyPdfJsAssets(): Plugin {
  const copyDir = (src: string, dst: string) => {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(dst, { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  };
  return {
    name: 'copy-pdfjs-assets',
    closeBundle() {
      const pdfRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
      const outPdf = path.resolve(__dirname, '../web/pdfjs');
      copyDir(path.join(pdfRoot, 'cmaps'), path.join(outPdf, 'cmaps'));
      copyDir(path.join(pdfRoot, 'standard_fonts'), path.join(outPdf, 'standard_fonts'));
      const workerSrc = path.join(pdfRoot, 'build/pdf.worker.min.mjs');
      if (fs.existsSync(workerSrc)) {
        fs.mkdirSync(outPdf, { recursive: true });
        fs.copyFileSync(workerSrc, path.join(outPdf, 'pdf.worker.min.mjs'));
      }
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss(), copyPdfJsAssets()],
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://127.0.0.1:11020',
    },
  },
  build: {
    outDir: '../web',
    emptyOutDir: true,
    sourcemap: false,
  },
});
