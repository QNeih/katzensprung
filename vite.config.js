import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Version dieses Builds (Commit auf GitHub, sonst Zeitstempel): steckt im Code und in dist/version.json.
// Die App vergleicht beide und bietet „Aktualisieren“ an, sobald eine neuere Version online ist.
const BUILD = (process.env.GITHUB_SHA || '').slice(0, 7) || String(Date.now());

// base './': die Seite liegt unter qneih.github.io/katzensprung/, alle Pfade relativ.
export default defineConfig({
  base: './',
  define: { __BUILD__: JSON.stringify(BUILD) },
  plugins: [react(), { name: 'version-json', apply: 'build', generateBundle() { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ v: BUILD }) }); } }],
});
