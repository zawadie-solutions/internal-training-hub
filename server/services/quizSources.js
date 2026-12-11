import { createHash } from 'node:crypto';
import { QUIZ_LIMITS } from './quizzes.js';

/**
 * The material an AI quiz draft is written from (plan 2026-12-09, Q9): an SOP lesson's extracted document text, a video
 * lesson's transcript. Each source gets an id (S1, S2, ...) and a place a lead can find (page, heading or video time).
 */

// About 60,000 tokens of text: under the 80,000-token mark of spec section 9, so no passage search is needed. Longer
// material is cut at this point (the first part of the lesson is used) and the lead is told (cutNotice).
export const SOURCE_CHAR_BUDGET = 240_000;
export const TRANSCRIPT_BLOCK_CHARS = 1500;

/** A video time as m:ss or h:mm:ss. */
export const clock = (ms) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/** Why no draft can be written from this version's material, in words; null when it can. Cheap: status only. */
export async function draftSourceProblem(db, versionId) {
  const [version] = await db.query('SELECT l.kind FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id WHERE v.id = ?', [versionId]);
  if (!version) return 'This version no longer exists.';
  if (version.kind === 'sop') {
    const [doc] = await db.query("SELECT status FROM materials WHERE lesson_version_id = ? AND type = 'sop' ORDER BY position, id LIMIT 1", [versionId]);
    if (!doc) return 'Upload the SOP document first.';
    if (doc.status === 'processing') return 'Wait until the document has been checked.';
    if (doc.status === 'no_text') return 'No text was found in this document (it may be scanned), so the AI cannot draft questions. Write them by hand.';
    if (doc.status !== 'ready') return 'The document could not be read, so the AI cannot draft questions. Upload it again or write them by hand.';
    return null;
  }
  const [video] = await db.query('SELECT transcript_status FROM videos WHERE lesson_version_id = ?', [versionId]);
  if (!video) return 'Add a video first.';
  if (video.transcript_status !== 'ready') return 'The video needs a ready transcript before the AI can draft questions. Wait for it, or write the questions by hand.';
  return null;
}

/** { kind, sources } for a draft, or { error } in words. */
export async function draftSources(db, versionId) {
  const problem = await draftSourceProblem(db, versionId);
  if (problem) return { error: problem };
  const [{ kind }] = await db.query('SELECT l.kind FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id WHERE v.id = ?', [versionId]);
  const pieces = [];
  if (kind === 'sop') {
    const rows = await db.query(
      `SELECT c.position, c.heading_or_page, c.text FROM material_chunks c
       WHERE c.material_id = (SELECT id FROM materials WHERE lesson_version_id = ? AND type = 'sop' ORDER BY position, id LIMIT 1)
       ORDER BY c.position`, [versionId]);
    for (const r of rows) pieces.push({ ref: r.heading_or_page.trim() || `Part ${r.position}`, text: r.text });
  } else {
    const rows = await db.query(
      `SELECT s.start_ms, s.text FROM transcript_segments s JOIN videos v ON v.id = s.video_id WHERE v.lesson_version_id = ? ORDER BY s.position`, [versionId]);
    let block = null;
    for (const r of rows) {
      if (!block || block.text.length >= TRANSCRIPT_BLOCK_CHARS) { block = { ref: `Video ${clock(r.start_ms)}`, text: '' }; pieces.push(block); }
      block.text = block.text ? `${block.text} ${r.text}` : r.text;
    }
  }
  const sources = [];
  let used = 0;
  let total = 0;
  let cutAt = null;
  for (const p of pieces) {
    const text = p.text.trim();
    if (!text) continue;
    total += text.length;
    if (cutAt || used + text.length > SOURCE_CHAR_BUDGET) { cutAt ??= p.ref.slice(0, QUIZ_LIMITS.sourceRef); continue; }
    used += text.length;
    sources.push({ id: `S${sources.length + 1}`, ref: p.ref.slice(0, QUIZ_LIMITS.sourceRef), text });
  }
  if (!sources.length) return { error: kind === 'sop' ? 'No text was found in this document, so the AI cannot draft questions. Write them by hand.' : 'The transcript is empty, so the AI cannot draft questions. Write them by hand.' };
  return { kind, sources, cut: cutAt ? { used, total, at: cutAt } : null };
}

const thousands = (n) => (Math.max(1, Math.round(n / 1000)) * 1000).toLocaleString('en-US');

/**
 * What the lead is told when the material was cut at SOURCE_CHAR_BUDGET (decision of 10 December): why, about how much
 * was used and where the cut is, so they can check the later part. `cut` comes from draftSources; null when not cut.
 */
export function cutNotice(cut) {
  if (!cut) return null;
  return `The material was too long, so only the first part (about ${thousands(cut.used)} of ${thousands(cut.total)} characters) `
    + `was used to draft these questions. It was cut at ${cut.at}. Check that the part from there on is covered.`;
}

/**
 * A fingerprint of the sources a draft is written from. The draft job carries it from the request, and storeDraft
 * compares it under the version lock, so a document replaced or a transcript corrected meanwhile is noticed.
 */
export const sourceFingerprint = (sources) => createHash('sha256').update(JSON.stringify(sources.map((x) => [x.ref, x.text]))).digest('hex');

/** The fingerprint of what a draft of this version would be written from now, or null when none can be. */
export async function currentFingerprint(db, versionId) {
  const { sources } = await draftSources(db, versionId);
  return sources ? sourceFingerprint(sources) : null;
}
