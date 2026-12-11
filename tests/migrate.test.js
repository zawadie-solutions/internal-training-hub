import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { migrate } from '../server/migrate.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
beforeAll(async () => { scratch = await createScratchDb(); });
afterAll(async () => { await scratch?.drop(); });

describe('migrations (spec sections 10 and 13)', () => {
  test('apply once and are safe to run again', async () => {
    expect(await migrate(scratch.db)).toEqual(['001_jobs.sql', '002_accounts.sql', '003_content.sql', '004_course_materials.sql', '005_review_notes.sql', '006_progress.sql', '007_assignments.sql', '008_app_locks.sql', '009_lesson_kind.sql', '010_quizzes.sql', '011_quiz_draft_notice.sql', '012_ai_cost.sql', '013_knowledge_base.sql', '014_coach.sql', '015_checkpoints.sql', '016_unrecorded_checkpoints.sql']);
    expect(await migrate(scratch.db)).toEqual([]);
  });

  test('create InnoDB utf8mb4 tables', async () => {
    const rows = await scratch.db.query(
      `SELECT TABLE_NAME AS table_name, ENGINE AS engine_name, TABLE_COLLATION AS collation_name
       FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY TABLE_NAME`,
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([
      'ai_budget_alerts', 'ai_usage', 'app_locks', 'assignments', 'audit_log', 'auth_tokens', 'bundle_courses', 'bundles', 'checkpoint_drafts', 'checkpoints', 'coach_messages', 'coach_requests', 'courses', 'escalations', 'jobs', 'lesson_progress', 'lesson_versions',
      'lessons', 'material_chunks', 'material_reads', 'materials', 'quiz_attempts', 'quiz_questions', 'quizzes', 'rate_limits', 'review_notes', 'schema_migrations', 'sessions',
      'team_members', 'teams', 'transcript_segments', 'user_bundles', 'users', 'video_progress', 'videos', 'webhook_events', 'worker_runs',
    ]);
    for (const row of rows) {
      expect(row.engine_name).toBe('InnoDB');
      expect(row.collation_name).toMatch(/^utf8mb4/);
    }
  });

  test('run new files in number order', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ith-mig-'));
    await writeFile(path.join(dir, '010_second.sql'), 'ALTER TABLE t ADD COLUMN b INT;');
    await writeFile(path.join(dir, '009_first.sql'), '-- a comment; with a semicolon\nCREATE TABLE t (a INT) ENGINE=InnoDB;\n');
    await writeFile(path.join(dir, 'notes.txt'), 'ignored');
    expect(await migrate(scratch.db, dir)).toEqual(['009_first.sql', '010_second.sql']);
  });

  test('stop at a broken file and do not record it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ith-mig-'));
    await writeFile(path.join(dir, '020_broken.sql'), 'CREATE TABLE oops (');
    await expect(migrate(scratch.db, dir)).rejects.toThrow(/020_broken\.sql/);
    const rows = await scratch.db.query('SELECT name FROM schema_migrations WHERE name = ?', ['020_broken.sql']);
    expect(rows).toEqual([]);
  });
});
