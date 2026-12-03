import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
});
afterAll(async () => { await scratch?.drop(); });

const TABLES = ['courses', 'lessons', 'lesson_versions', 'videos', 'transcript_segments', 'materials', 'material_chunks', 'webhook_events'];
const q = (sql, params) => scratch.db.query(sql, params);

async function seedLesson() {
  const team = await q("INSERT INTO teams (name) VALUES (?)", [`T${Math.random()}`]);
  const course = await q("INSERT INTO courses (team_id, title) VALUES (?, 'C')", [team.insertId]);
  const lesson = await q('INSERT INTO lessons (course_id, position) VALUES (?, 1)', [course.insertId]);
  const version = await q("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 1, 'L')", [lesson.insertId]);
  return { team: team.insertId, course: course.insertId, lesson: lesson.insertId, version: version.insertId };
}

describe('content migration (spec section 10)', () => {
  test('creates every content table as InnoDB utf8mb4', async () => {
    const rows = await q(
      `SELECT table_name AS name, engine AS engine, table_collation AS collation FROM information_schema.tables
       WHERE table_schema = DATABASE() AND table_name IN (${TABLES.map(() => '?').join(',')})`, TABLES);
    expect(rows.map((r) => r.name).sort()).toEqual([...TABLES].sort());
    for (const row of rows) {
      expect(row.engine).toBe('InnoDB');
      expect(row.collation).toMatch(/^utf8mb4/);
    }
  });

  test('videos keep when a lead last corrected the transcript', async () => {
    const [col] = await q("SELECT is_nullable AS nullable, data_type AS type FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'videos' AND column_name = 'transcript_edited_at'");
    expect(col).toEqual({ nullable: 'YES', type: 'datetime' });
  });

  test('a new version is a draft; a new video is uploading; a new material is processing', async () => {
    const ids = await seedLesson();
    const [version] = await q('SELECT status FROM lesson_versions WHERE id = ?', [ids.version]);
    expect(version.status).toBe('draft');
    const video = await q('INSERT INTO videos (lesson_version_id) VALUES (?)', [ids.version]);
    const [v] = await q('SELECT status, transcript_status FROM videos WHERE id = ?', [video.insertId]);
    expect(v).toEqual({ status: 'uploading', transcript_status: 'none' });
    const material = await q(
      "INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position) VALUES (?, 'sop', 'a.pdf', 'a.pdf', 'application/pdf', 1, 1)",
      [ids.version]);
    const [m] = await q('SELECT status FROM materials WHERE id = ?', [material.insertId]);
    expect(m.status).toBe('processing');
  });

  test('a version number is unique within a lesson, and a version has at most one video', async () => {
    const ids = await seedLesson();
    await expect(q("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 1, 'dup')", [ids.lesson])).rejects.toThrow(/Duplicate/);
    await q('INSERT INTO videos (lesson_version_id) VALUES (?)', [ids.version]);
    await expect(q('INSERT INTO videos (lesson_version_id) VALUES (?)', [ids.version])).rejects.toThrow(/Duplicate/);
  });

  test('a webhook event ID is stored once per provider', async () => {
    await q("INSERT INTO webhook_events (provider, event_id) VALUES ('mux', 'evt_1')");
    await expect(q("INSERT INTO webhook_events (provider, event_id) VALUES ('mux', 'evt_1')")).rejects.toThrow(/Duplicate/);
    await q("INSERT INTO webhook_events (provider, event_id) VALUES ('other', 'evt_1')");
  });

  test('deleting a version removes its video, transcript, materials and chunks', async () => {
    const ids = await seedLesson();
    const video = await q('INSERT INTO videos (lesson_version_id) VALUES (?)', [ids.version]);
    await q("INSERT INTO transcript_segments (video_id, position, start_ms, end_ms, text) VALUES (?, 1, 0, 1000, 'hi')", [video.insertId]);
    const material = await q(
      "INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position) VALUES (?, 'sop', 'b.txt', 'b.txt', 'text/plain', 1, 1)",
      [ids.version]);
    await q("INSERT INTO material_chunks (material_id, position, text) VALUES (?, 1, 'step one')", [material.insertId]);
    await q('DELETE FROM lesson_versions WHERE id = ?', [ids.version]);
    for (const [table, col, id] of [['videos', 'lesson_version_id', ids.version], ['transcript_segments', 'video_id', video.insertId],
      ['materials', 'lesson_version_id', ids.version], ['material_chunks', 'material_id', material.insertId]]) {
      expect(await q(`SELECT 1 FROM ${table} WHERE ${col} = ?`, [id])).toHaveLength(0);
    }
  });

  test('chunk text can be searched with the full-text index', async () => {
    const ids = await seedLesson();
    const material = await q(
      "INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position) VALUES (?, 'sop', 'c.txt', 'c.txt', 'text/plain', 1, 1)",
      [ids.version]);
    await q("INSERT INTO material_chunks (material_id, position, text) VALUES (?, 1, 'verify the mortgage statement before closing')", [material.insertId]);
    const rows = await q("SELECT id FROM material_chunks WHERE MATCH(text) AGAINST ('mortgage' IN NATURAL LANGUAGE MODE)");
    expect(rows.length).toBeGreaterThan(0);
  });

  test('running the migrations again changes nothing', async () => {
    expect(await migrate(scratch.db)).toEqual([]);
  });
});
