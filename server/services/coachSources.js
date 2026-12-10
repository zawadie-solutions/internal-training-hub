import { toId } from '../validate.js';
import { openLesson } from './learning.js';
import { clock, TRANSCRIPT_BLOCK_CHARS } from './quizSources.js';

/**
 * The coach's knowledge base (FR-AI-01, plan 2026-12-10 C1 and C2): the published version of one lesson only, as
 * sources with an id (S1, S2, ...), a label a person can read, the text sent to the model and a link the browser can
 * follow (a video time, an SOP page or heading, a screenshot). Screenshots are sent as their caption and the
 * description a lead wrote, never as images. Drafts, versions in review and archived versions never reach it.
 * A fixed number of queries, whatever the size of the lesson.
 */

// Spec section 9: over 80,000 tokens, passages are chosen with MySQL full-text search on the question. Tokens are
// estimated as characters / 4.
export const KB_TOKEN_LIMIT = 80_000;
export const KB_CHAR_BUDGET = KB_TOKEN_LIMIT * 4;
const QUESTION_CHARS = 1000;

const pageOf = (heading) => {
  const match = /^Page (\d+)$/.exec(heading);
  return match ? Number(match[1]) : null;
};

/** Every passage of the version, in lesson order, with its full-text score against the question. */
async function passages(db, versionId, question) {
  const q = String(question ?? '').slice(0, QUESTION_CHARS);
  const segments = await db.query(
    `SELECT s.start_ms, s.text, MATCH(s.text) AGAINST(? IN NATURAL LANGUAGE MODE) AS score
     FROM transcript_segments s JOIN videos v ON v.id = s.video_id
     WHERE v.lesson_version_id = ? AND v.transcript_status = 'ready' ORDER BY s.position, s.id`, [q, versionId]);
  // A material has exactly one owner: a row that also claims a course is not trusted (as in learning.js).
  const chunks = await db.query(
    `SELECT c.material_id, c.position, c.heading_or_page, c.text, MATCH(c.text) AGAINST(? IN NATURAL LANGUAGE MODE) AS score
     FROM material_chunks c JOIN materials m ON m.id = c.material_id
     WHERE m.lesson_version_id = ? AND m.course_id IS NULL AND m.type = 'sop' AND m.status = 'ready'
     ORDER BY m.position, m.id, c.position, c.id`, [q, versionId]);
  const shots = await db.query(
    `SELECT id, caption, description FROM materials
     WHERE lesson_version_id = ? AND course_id IS NULL AND type = 'screenshot' ORDER BY position, id`, [versionId]);

  const list = [];
  let block = null;
  for (const s of segments) {
    if (!block || block.text.length >= TRANSCRIPT_BLOCK_CHARS) {
      block = { type: 'video', label: `Video ${clock(s.start_ms)}`, text: '', score: 0, link: { type: 'video', seconds: Math.floor(s.start_ms / 1000) } };
      list.push(block);
    }
    block.text = block.text ? `${block.text} ${s.text.trim()}` : s.text.trim();
    block.score += Number(s.score) || 0;
  }
  for (const c of chunks) {
    const heading = c.heading_or_page.trim();
    const page = pageOf(heading);
    list.push({
      type: 'sop',
      label: `SOP, ${page ? `page ${page}` : heading || `part ${c.position}`}`,
      text: c.text.trim(),
      score: Number(c.score) || 0,
      link: { type: 'sop', materialId: c.material_id, page, heading: page || !heading ? null : heading },
    });
  }
  for (const [i, m] of shots.entries()) {
    const description = m.description.trim();
    list.push({
      type: 'screenshot',
      label: `Screenshot ${i + 1}: ${m.caption}`,
      text: description ? `Caption: ${m.caption}\nDescription: ${description}` : `Caption: ${m.caption}`,
      score: Infinity,                       // short, and the only way the coach knows what the images show: always kept
      link: { type: 'screenshot', materialId: m.id },
    });
  }
  return list.filter((p) => p.text).map((p, order) => ({ ...p, order }));
}

/** Everything when it fits; otherwise the best-scoring passages that fit, back in lesson order. */
function choose(list, charBudget) {
  const totalChars = list.reduce((n, p) => n + p.text.length, 0);
  if (totalChars <= charBudget) return { chosen: list, selected: false, totalChars };
  const ranked = [...list].sort((a, b) => b.score - a.score || a.order - b.order);
  const chosen = [];
  let used = 0;
  for (const p of ranked) {
    if (used + p.text.length > charBudget) continue;
    chosen.push(p);
    used += p.text.length;
  }
  return { chosen: chosen.sort((a, b) => a.order - b.order), selected: true, totalChars };
}

async function build(db, row, question, { charBudget = KB_CHAR_BUDGET } = {}) {
  const { chosen, selected, totalChars } = choose(await passages(db, row.version_id, question), charBudget);
  const sources = chosen.map((p, i) => ({ id: `S${i + 1}`, type: p.type, label: p.label, text: p.text, link: p.link }));
  return {
    lessonId: row.lesson_id, versionId: row.version_id, kind: row.kind, selected, totalChars,
    usedChars: sources.reduce((n, s) => n + s.text.length, 0), sources,
  };
}

/**
 * The knowledge base of a lesson this person can open (the learner rule in learning.js), or null. `question` chooses
 * the passages when the lesson is over the limit. opts.charBudget is for tests.
 */
export async function lessonKnowledge(db, user, rawLessonId, question, opts) {
  const row = await openLesson(db, user, rawLessonId);
  return row ? build(db, row, question, opts) : null;
}

/**
 * The knowledge base of a lesson's published version, or null when it has none. No permission check: call it only
 * after the caller has checked the person may manage the lesson (permissions.js).
 */
export async function publishedKnowledge(db, rawLessonId, question, opts) {
  const id = toId(rawLessonId);
  if (!id) return null;
  const [row] = await db.query(
    `SELECT l.id AS lesson_id, l.kind, v.id AS version_id FROM lessons l
     JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id
     WHERE l.id = ? AND v.status = 'published'`, [id]);
  return row ? build(db, row, question, opts) : null;
}

const escapeXml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The sources as the model reads them. Text is escaped, so no passage can close its source or forge another. */
export const sourcesForPrompt = (sources) => sources
  .map((s) => `<source id="${s.id}" label="${escapeXml(s.label)}">\n${escapeXml(s.text)}\n</source>`)
  .join('\n');

/** What the browser is told about each source: never the text. React escapes the label where it is shown. */
export const publicSources = (sources) => sources.map(({ id, type, label, link }) => ({ id, type, label, link }));

/** The source ids the model returned that were supplied, once each, in its order (spec section 9). */
export function keepKnownSources(knowledge, ids) {
  if (!Array.isArray(ids)) return [];
  const known = new Set(knowledge.sources.map((s) => s.id));
  return [...new Set(ids.filter((id) => typeof id === 'string' && known.has(id)))];
}
