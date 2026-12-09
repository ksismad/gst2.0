/**
 * Local archive for documents fetched through a GSP session.
 *
 * Files are stored as data/gstn/<gstin>/<RETURN_TYPE>/<MMYYYY>.json. The
 * archive is the durable copy of what the provider returned, so a later sync
 * can compare, re-upload or audit without hitting the provider again.
 */

import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const GSTIN_PATTERN = /^[0-9]{2}[A-Z0-9]{13}$/;
const PERIOD_PATTERN = /^\d{6}$/;
const TYPE_PATTERN = /^[A-Z0-9]{2,10}$/;

function checkKey({ gstin, returnType, period }) {
  const type = String(returnType ?? '').toUpperCase();
  if (!GSTIN_PATTERN.test(String(gstin ?? ''))) throw new TypeError('archive key needs a 15-character GSTIN');
  if (!TYPE_PATTERN.test(type)) throw new TypeError('archive key needs a return type');
  if (!PERIOD_PATTERN.test(String(period ?? ''))) throw new TypeError('archive key period must be MMYYYY');
  return { gstin: String(gstin), returnType: type, period: String(period) };
}

/**
 * @param {{ root?: string }} [options]
 */
export function createFileArchive(options = {}) {
  const root = resolve(options.root ?? process.env.GST_ARCHIVE_DIR ?? 'data/gstn');

  function fileOf(key) {
    const safe = checkKey(key);
    return join(root, safe.gstin, safe.returnType, `${safe.period}.json`);
  }

  return {
    root,

    /** @param {{ gstin: string, returnType: string, period: string }} key */
    async write(key, payload) {
      const file = fileOf(key);
      await mkdir(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temp, JSON.stringify(payload, null, 2));
      await rename(temp, file);
      return file;
    },

    /** @param {{ gstin: string, returnType: string, period: string }} key */
    async read(key) {
      try {
        return JSON.parse(await readFile(fileOf(key), 'utf8'));
      } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
      }
    },

    /**
     * List archived documents newest first.
     * @param {{ gstin?: string, limit?: number }} [filter]
     */
    async list(filter = {}) {
      if (filter.gstin && !GSTIN_PATTERN.test(String(filter.gstin))) throw new TypeError('filter.gstin must be a 15-character GSTIN');
      const gstins = filter.gstin ? [String(filter.gstin)] : await safeDirs(root);
      const rows = [];
      for (const gstin of gstins) {
        for (const returnType of await safeDirs(join(root, gstin))) {
          for (const name of await safeFiles(join(root, gstin, returnType))) {
            if (!name.endsWith('.json')) continue;
            const period = name.slice(0, -5);
            if (!PERIOD_PATTERN.test(period)) continue;
            const file = join(root, gstin, returnType, name);
            const info = await stat(file);
            rows.push({ gstin, returnType, period, path: file, bytes: info.size, modifiedAt: info.mtime.toISOString() });
          }
        }
      }
      rows.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
      return filter.limit ? rows.slice(0, filter.limit) : rows;
    },
  };
}

async function safeDirs(path) {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

async function safeFiles(path) {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}
