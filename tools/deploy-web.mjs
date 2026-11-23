// Upload the built web app (dist/) to the FlightView Worker's SITE KV namespace.
//   node tools/deploy-web.mjs           -> Cloudflare (needs wrangler and a token with Workers KV edit access)
//   node tools/deploy-web.mjs --local   -> the local store `wrangler dev` reads, for testing against a dev server
import { readFileSync, readdirSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), DIST = join(ROOT, 'dist');
const local = process.argv.includes('--local');
const walk = d => readdirSync(d).flatMap(f => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);
const items = walk(DIST).filter(f => !f.endsWith('_headers')).map(f => ({ key: relative(DIST, f).split('\\').join('/'), value: readFileSync(f).toString('base64'), base64: true }));
if (!items.length) throw new Error('dist/ is empty: run npm run build first');
const file = join(tmpdir(), `flightview-kv-${Date.now()}.json`);
writeFileSync(file, JSON.stringify(items));
const wrangler = process.env.WRANGLER || 'wrangler';
try {
  execFileSync(wrangler, ['kv', 'bulk', 'put', file, '--binding', 'SITE', local ? '--local' : '--remote'], { cwd: join(ROOT, 'server'), stdio: ['ignore', 'inherit', 'inherit'] });
} finally { unlinkSync(file); }
console.log(`Uploaded ${items.length} files${local ? ' (local)' : ''}: ${items.map(i => i.key).join(', ')}`);
