import fs from 'node:fs';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  root: fileURLToPath(new URL('./web-src/', import.meta.url)),
  base: './', publicDir: false,
  build: { outDir: fileURLToPath(new URL('./ios/Resources/', import.meta.url)), emptyOutDir: true, target: 'safari16.4',
    rollupOptions: { output: { manualChunks: undefined, banner: '/*!\n' + ['three/LICENSE', '@pixiv/three-vrm/LICENSE'].map(name => fs.readFileSync(new URL('./node_modules/' + name, import.meta.url), 'utf8')).join('\n') + '\nCMU motion capture: The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217. Commercial-product use permitted; do not resell the motion data as clips. BVH conversion: Bruce Hahne; no additional restrictions.\n*/' } } }
});
