import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { checkUploadDir } from '../server/storage.js';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'ith-up-'));

describe('upload folder (spec section 3)', () => {
  test('creates the folder and remembers when', async () => {
    const dir = path.join(await temp(), 'nested', 'uploads');
    const first = await checkUploadDir(dir);
    expect(Number.isNaN(Date.parse(first.createdAt))).toBe(false);
    expect(await checkUploadDir(dir)).toEqual(first);
  });

  test('fails clearly when the path is a file', async () => {
    const file = path.join(await temp(), 'file');
    await writeFile(file, 'x');
    await expect(checkUploadDir(file)).rejects.toThrow(/UPLOAD_DIR/);
  });
});
