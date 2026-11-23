// Copy the built web app (dist/) into another site's folder, e.g. foodscape.blog's Firebase Hosting:
//   npm run build && node tools/export-web.mjs ../foodscape.blog/public/travel/flightview
// The app works out its folder from the page address (/travel/flightview/ there, / on flightview.rohandighe1.workers.dev)
// and calls the FlightView Worker directly (its CORS list includes foodscape.blog). There is no sign-in page in the
// export: without a session the app goes to /travel/?next=flightview, the shared sign-in for TripBook and FlightView.
import { readdirSync, copyFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), DIST = join(ROOT, 'dist');
const dest = process.argv[2] ? resolve(process.argv[2]) : null;
if (!dest) { console.error('usage: node tools/export-web.mjs <folder>'); process.exit(1); }
if (!existsSync(join(DIST, 'index.html'))) { console.error('Build first: npm run build'); process.exit(1); }
mkdirSync(dest, { recursive: true });
const files = readdirSync(DIST).filter(f => f !== '_headers' && statSync(join(DIST, f)).isFile());
for (const f of files) copyFileSync(join(DIST, f), join(dest, f));
console.log(`Copied ${files.length} files to ${dest}: ${files.join(', ')}`);
