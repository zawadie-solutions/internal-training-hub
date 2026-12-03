import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MARKER = '.storage-marker';
const STORED_EXTENSIONS = ['pdf', 'docx', 'txt', 'md', 'png', 'jpg', 'webp'];
export const STORED_NAME = /^[a-f0-9]{32}\.(pdf|docx|txt|md|png|jpg|webp)$/;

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

export async function materialsDir(uploadDir) {
  const dir = path.join(uploadDir, 'materials');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export async function uploadTmpDir(uploadDir) {
  const dir = path.join(uploadDir, 'tmp');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Moves an uploaded temp file into the materials folder under a random name. The original name is never used. */
export async function saveUploadedFile(uploadDir, tmpPath, ext) {
  if (!STORED_EXTENSIONS.includes(ext)) throw new Error('Not an allowed file extension.');
  const name = `${randomBytes(16).toString('hex')}.${ext}`;
  await rename(tmpPath, path.join(await materialsDir(uploadDir), name));
  return name;
}

/** Only a name we generated, inside the materials folder. Anything else throws, so a bad database value is never opened. */
export function resolveStoredPath(uploadDir, storedName) {
  if (typeof storedName !== 'string' || !STORED_NAME.test(storedName)) throw new Error('Not a stored file name.');
  const dir = path.resolve(uploadDir, 'materials');
  const file = path.resolve(dir, storedName);
  if (path.dirname(file) !== dir) throw new Error('Not a stored file name.');
  return file;
}

/** A missing file, or a stored name that is not one of ours (never opened), is not an error: there is nothing of ours to delete. */
export async function deleteStoredFile(uploadDir, storedName) {
  let file;
  try { file = resolveStoredPath(uploadDir, storedName); } catch { return; }
  try { await unlink(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
}
