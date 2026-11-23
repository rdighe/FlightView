// Lets plain `node --test` import the Worker's modules, which import JSON without import attributes (wrangler's
// bundler allows that; Node does not). Registered by the test files before they import the code under test.
import { readFile } from 'node:fs/promises';
export async function load(url, context, next) {
  if (url.endsWith('.json')) return { format: 'module', shortCircuit: true, source: `export default ${await readFile(new URL(url), 'utf8')};` };
  return next(url, context);
}
