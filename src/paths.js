/**
 * Resolve the source tree from both ESM and a bundled CJS function.
 *
 * Vercel bundles Node functions to CJS, where `import.meta.url` is empty. The
 * module-relative lookup is correct for normal ESM and installed packages; the
 * `process.cwd()` fallback is correct for the serverless bundle, whose included
 * files keep their `src/...` paths under the task root.
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function sourceRoot() {
  if (process.env.GST_ROOT) return resolve(process.env.GST_ROOT, 'src');
  const url = import.meta?.url;
  if (typeof url === 'string' && url.startsWith('file:')) {
    return fileURLToPath(new URL('.', url));
  }
  return resolve(process.cwd(), 'src');
}
