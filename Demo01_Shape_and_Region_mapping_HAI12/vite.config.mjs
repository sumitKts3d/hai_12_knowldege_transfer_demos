import { defineConfig } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { resolve } from 'node:path';

// base:'./' keeps dist/ relocatable. Two pages: the shell (index.html) and a single-viewer page (viewer.html)
// the shell loads in iframes. The WASM engine is not imported by JS, so it is copied as a static file.
export default defineConfig({
  base: './',
  build: { rollupOptions: { input: { main: resolve(__dirname, 'index.html'), viewer: resolve(__dirname, 'viewer.html') } } },
  plugins: [viteStaticCopy({ targets: [{ src: './@ts3d-hoops/sc-engine/engine.esm.wasm', dest: 'engine' }] })],
});
