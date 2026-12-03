import { mkdtemp, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { deleteStoredFile, materialsDir, resolveStoredPath, saveUploadedFile, STORED_NAME, uploadTmpDir } from '../server/storage.js';

let dir;
beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'ith-files-')); });

describe('stored files (spec section 12: random names, no path traversal)', () => {
  test('a saved file gets a random 32 character name and lands in the materials folder', async () => {
    const tmp = path.join(await uploadTmpDir(dir), 'incoming');
    await writeFile(tmp, 'hello');
    const name = await saveUploadedFile(dir, tmp, 'txt');
    expect(name).toMatch(STORED_NAME);
    expect((await readdir(await materialsDir(dir)))).toContain(name);
    await expect(stat(tmp)).rejects.toThrow();                         // moved, not copied
    const second = path.join(await uploadTmpDir(dir), 'incoming2');
    await writeFile(second, 'again');
    expect(await saveUploadedFile(dir, second, 'txt')).not.toBe(name);
  });

  test.each(['../secret.txt', '..\\secret.txt', '/etc/passwd', 'C:\\Windows\\win.ini', 'a'.repeat(32) + '.exe', 'name.pdf', `${'a'.repeat(32)}.pdf/../x`, `${'a'.repeat(32)}.pdf\0`, '', null, undefined, 42])(
    'resolveStoredPath refuses %j', (name) => {
      expect(() => resolveStoredPath(dir, name)).toThrow();
    });

  test('resolveStoredPath returns a path inside the materials folder for a valid name', async () => {
    const name = `${'ab'.repeat(16)}.pdf`;
    const resolved = resolveStoredPath(dir, name);
    expect(path.dirname(resolved)).toBe(path.resolve(await materialsDir(dir)));
    expect(path.basename(resolved)).toBe(name);
  });

  test('deleting a file that is already gone is not an error', async () => {
    await expect(deleteStoredFile(dir, `${'cd'.repeat(16)}.png`)).resolves.toBeUndefined();
  });
});

describe('review fixes', () => {
  test('M5: deleting a corrupt stored name does not throw', async () => {
    await expect(deleteStoredFile(dir, '../../outside.txt')).resolves.toBeUndefined();
    await expect(deleteStoredFile(dir, null)).resolves.toBeUndefined();
  });

  test('M4: saveUploadedFile refuses an extension that is not allowed and leaves the file where it is', async () => {
    for (const ext of ['exe', 'html', '../x', 'PDF', '']) {
      const tmp = path.join(await uploadTmpDir(dir), `bad-${ext.length}`);
      await writeFile(tmp, 'x');
      await expect(saveUploadedFile(dir, tmp, ext)).rejects.toThrow();
      expect((await stat(tmp)).isFile()).toBe(true);
    }
  });

  test.skipIf(process.platform === 'win32')('M2: the folders are created private (mode 700)', async () => {
    const fresh = await mkdtemp(path.join(os.tmpdir(), 'ith-mode-'));
    expect((await stat(await materialsDir(fresh))).mode & 0o777).toBe(0o700);
    expect((await stat(await uploadTmpDir(fresh))).mode & 0o777).toBe(0o700);
  });
});
