// Put the built website on foodscape.blog/travel/flightview/: update the foodscape.blog repo, copy dist/ into it,
// commit and push the change, and deploy its Firebase Hosting (project foodscape-af74a; the whole site goes out from
// that repo, so the rest of foodscape.blog stays as it is). Run `npm run build` first (`npm run deploy:foodscape` does).
// The repo is expected at ~/Documents/GitHub/foodscape.blog; set FOODSCAPE_DIR to use another checkout.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = process.env.FOODSCAPE_DIR || join(homedir(), 'Documents/GitHub/foodscape.blog'), DEST = 'public/travel/flightview';
if (!existsSync(join(SITE, 'firebase.json'))) { console.error(`No foodscape.blog checkout at ${SITE}. Clone github.com/rdighe/foodscape.blog there or set FOODSCAPE_DIR.`); process.exit(1); }
const run = (cmd, args, cwd = SITE) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const quiet = (cmd, args) => { try { execFileSync(cmd, args, { cwd: SITE, stdio: 'ignore' }); return true; } catch { return false; } };

run('git', ['pull', '--rebase', '--quiet']);                       // the repo's FlightView sync commits every 15 minutes
run('node', [join(ROOT, 'tools/export-web.mjs'), join(SITE, DEST)], ROOT);
run('git', ['add', DEST]);
if (!quiet('git', ['diff', '--cached', '--quiet'])) {
  const rev = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim();
  run('git', ['commit', '--quiet', '-m', `Travel: FlightView (${rev})`]);
  run('git', ['push', '--quiet']);
} else console.log('foodscape.blog already has this version of FlightView; deploying anyway.');
run('firebase', ['deploy', '--only', 'hosting', '--project', 'foodscape-af74a']);
