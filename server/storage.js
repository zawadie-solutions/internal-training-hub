import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MARKER = '.storage-marker';

export async function checkUploadDir(dir) {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const marker = path.join(dir, MARKER);
    try {
      await writeFile(marker, new Date().toISOString(), { flag: 'wx' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    return { createdAt: (await readFile(marker, 'utf8')).trim() };
  } catch (err) {
    throw new Error(`UPLOAD_DIR is not a writable folder: ${err.message}`);
  }
}
