import { openLesson } from './learning.js';
import { clock, TRANSCRIPT_BLOCK_CHARS } from './quizSources.js';

/**
 * The coach's knowledge base (FR-AI-01, plan 2026-12-10 C1 and C2): the published version of one lesson only, as
 * sources with an id (S1, S2, ...), a label a person can read, the text sent to the model and a link the browser can
 * follow (a video time, an SOP page or heading, a screenshot). Screenshots are sent as their caption and the
 * description a lead wrote, never as images. Drafts, versions in review and archived versions never reach it.
 * A fixed number of queries, whatever the size of the lesson.
 *
 * Coach scope by progress (plan 2026-12-11, D2): in a video lesson only the transcript the person has watched is a
 * source; the rest is kept apart as `later`, so the coach can say a question is covered later in the video without
 * answering from it. Screenshots always count. In an SOP lesson the whole document counts; `scope.read` says whether
 * the person has marked it read (the coach refuses to answer before that). The same for every role.
 */

// Spec section 9: over 80,000 tokens, passages are chosen with MySQL full-text search on the question. Tokens are
// estimated as characters / 4.
export const KB_TOKEN_LIMIT = 80_000;
export const KB_CHAR_BUDGET = KB_TOKEN_LIMIT * 4;
const QUESTION_CHARS = 1000;
/** A transcript segment counts as watched when at most this many of its seconds were not watched (and at least half was). */
export const WATCH_TOLERANCE_SECONDS = 2;

/**
 * True when the person watched the segment from startMs to endMs: at least half of it, and all of it but
 * WATCH_TOLERANCE_SECONDS, lies in the watched ranges ([start, end] seconds, merged as stored). Time updates are not
 * exact and cues overlap the speech a little, so a learner who stops a moment before a cue ends has still heard it; a
 * cue they stopped before, or skipped past, is not watched. A segment without length counts when its moment was watched.
 */
export function segmentWatched(startMs, endMs, ranges) {
  const start = startMs / 1000;
  const end = Math.max(start, endMs / 1000);
  if (end === start) return ranges.some(([a, b]) => a <= start && start <= b);
  let covered = 0;
  for (const [a, b] of ranges) covered += Math.max(0, Math.min(b, end) - Math.max(a, start));
  const missing = end - start - covered;
  return covered * 2 >= end - start && missing <= WATCH_TOLERANCE_SECONDS + 1e-9;
}

const pageOf = (heading) => {
  const match = /^Page (\d+)$/.exec(heading);
  return match ? Number(match[1]) : null;
};

/**
 * Every passage of the version, in lesson order, with its full-text score against the question. `watchedRanges` (a
 * video lesson) marks each transcript block watched or not; a block never mixes the two.
 */
async function passages(db, versionId, question, watchedRanges) {
  // Words only: InnoDB parses some operators (a lone ") even in natural language mode, and fails on them.
  const q = String(question ?? '').slice(0, QUESTION_CHARS).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const segments = await db.query(
    `SELECT s.start_ms, s.end_ms, s.text, MATCH(s.text) AGAINST(? IN NATURAL LANGUAGE MODE) AS score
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
    const watched = watchedRanges ? segmentWatched(Number(s.start_ms), Number(s.end_ms), watchedRanges) : true;
    if (!block || block.text.length >= TRANSCRIPT_BLOCK_CHARS || block.watched !== watched) {
      block = { type: 'video', label: `Video ${clock(s.start_ms)}`, text: '', score: 0, watched, link: { type: 'video', seconds: Math.floor(s.start_ms / 1000) } };
      list.push(block);
    }
    block.text = block.text ? `${block.text} ${s.text.trim()}` : s.text.trim();
    block.score = Math.max(block.score, Number(s.score) || 0);     // its best segment: many weak matches do not add up
  }
  for (const c of chunks) {
    const heading = c.heading_or_page.trim();
    const page = pageOf(heading);
    list.push({
      type: 'sop',
      label: `SOP, ${page ? `page ${page}` : heading || `part ${c.position}`}`,
      text: c.text.trim(),
      score: Number(c.score) || 0,
      watched: true,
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
      watched: true,                         // screenshots always count (D2)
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

/**
 * How far this person is in the lesson (D2): for a video lesson the watched ranges of its video (by Mux asset, as
 * progress is kept) and the stored percent; for an SOP lesson whether they marked its SOP read. One query.
 */
/** What this person has watched of a version's video (by Mux asset, as progress is kept): ranges and percent. One query. */
export async function watchedOf(db, userId, versionId) {
  const [p] = await db.query(
    `SELECT vp.watched_ranges, vp.percent FROM videos vd
     JOIN video_progress vp ON vp.mux_asset_id = vd.mux_asset_id AND vp.user_id = ?
     WHERE vd.lesson_version_id = ?`, [userId, versionId]);
  let ranges = [];
  try { ranges = p ? JSON.parse(p.watched_ranges) : []; } catch { ranges = []; }
  return { ranges: Array.isArray(ranges) ? ranges : [], percent: Number(p?.percent ?? 0) };
}

async function personScope(db, userId, row) {
  if (row.kind === 'video') {
    const { ranges, percent } = await watchedOf(db, userId, row.version_id);
    return { kind: 'video', watchedPercent: percent, ranges };
  }
  // As learning.js: a material that also claims a course is not trusted. Every SOP of the version must be read.
  const [r] = await db.query(
    `SELECT COUNT(*) AS total, COUNT(mr.user_id) AS done FROM materials m
     LEFT JOIN material_reads mr ON mr.stored_name = m.stored_name AND mr.user_id = ?
     WHERE m.lesson_version_id = ? AND m.course_id IS NULL AND m.type = 'sop'`, [userId, row.version_id]);
  return { kind: 'sop', read: Number(r.done) === Number(r.total) };
}

/** The scope as the browser is told it: never the ranges. */
export const publicScope = (scope) => (scope.kind === 'video'
  ? { kind: 'video', watchedPercent: scope.watchedPercent }
  : { kind: 'sop', read: scope.read });

async function build(db, row, userId, question, { charBudget = KB_CHAR_BUDGET } = {}) {
  const scope = await personScope(db, userId, row);
  const { chosen, selected, totalChars } = choose(await passages(db, row.version_id, question, scope.ranges ?? null), charBudget);
  // One numbering for both kinds, in lesson order, so an id names one passage whichever block it is in.
  const numbered = chosen.map((p, i) => ({ watched: p.watched, score: p.score, source: { id: `S${i + 1}`, type: p.type, label: p.label, text: p.text, link: p.link } }));
  const sources = numbered.filter((p) => p.watched).map((p) => p.source);
  // Unwatched passages keep their full-text score, so the prompt can send only the most relevant few (laterForPrompt).
  const later = numbered.filter((p) => !p.watched).map((p) => ({ ...p.source, score: p.score }));
  return {
    lessonId: row.lesson_id, versionId: row.version_id, kind: row.kind, selected, totalChars,
    usedChars: numbered.reduce((n, p) => n + p.source.text.length, 0), sources, later, scope: publicScope(scope),
  };
}

/** GET /api/coach: how far this person is in a lesson they can open (`row` from openLesson), as publicScope. */
export async function coachScope(db, userId, row) {
  return publicScope(await personScope(db, userId, row));
}

/**
 * The knowledge base of a lesson this person can open (the learner rule in learning.js, which also covers admins and
 * the leads of the course's team, who are its members), or null. There is no other way in. `question` chooses
 * the passages when the lesson is over the limit (watched and unwatched alike). `sources` may be used and cited;
 * `later` (unwatched video, D2) may only be recognised, never used. opts.charBudget is for tests.
 */
export async function lessonKnowledge(db, user, rawLessonId, question, opts) {
  const row = await openLesson(db, user, rawLessonId);
  return row ? build(db, row, user.id, question, opts) : null;
}

// The unwatched passages sent to the model: only enough to recognise that the answer comes later, never to answer from.
export const LATER_PROMPT_BLOCKS = 5;
export const LATER_PROMPT_CHARS = 300;

/**
 * The few unwatched passages that go in NOT_YET_WATCHED: the LATER_PROMPT_BLOCKS best by full-text score (earliest
 * first on a tie), each cut to about LATER_PROMPT_CHARS characters, back in lesson order. Less unwatched text sent
 * means less that a reworded answer could carry.
 */
export function laterForPrompt(later, { blocks = LATER_PROMPT_BLOCKS, chars = LATER_PROMPT_CHARS } = {}) {
  const order = new Map(later.map((p, i) => [p.id, i]));
  return [...later]
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || order.get(a.id) - order.get(b.id))
    .slice(0, blocks)
    .sort((a, b) => order.get(a.id) - order.get(b.id))
    .map((p) => ({ ...p, text: p.text.length <= chars ? p.text : `${p.text.slice(0, chars).trimEnd()} …` }));
}

const words = (text) => String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const GRAM = 5;
function grams(text) {
  const w = words(text);
  const found = new Set();
  for (let i = 0; i + GRAM <= w.length; i += 1) found.add(w.slice(i, i + GRAM).join(' '));
  return found;
}

/**
 * True when an answer repeats unwatched material (D2): it shares a run of 5 words (lowercase letters and numbers) with
 * an unwatched passage that no source the person may use, and not their own question, also contains. Catches an
 * answer copied or lightly reworded from a part not yet watched; a full paraphrase can still slip through.
 */
export function leaksLater(answer, knowledge, question = '') {
  const said = grams(answer);
  if (!said.size || !knowledge.later?.length) return false;
  const allowed = grams(question);
  for (const s of knowledge.sources) for (const g of grams(s.text)) allowed.add(g);
  return knowledge.later.some((p) => [...grams(p.text)].some((g) => said.has(g) && !allowed.has(g)));
}

const escapeXml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The sources as the model reads them. Text is escaped, so no passage can close its source or forge another. */
export const sourcesForPrompt = (sources) => sources
  .map((s) => `<source id="${s.id}" label="${escapeXml(s.label)}">\n${escapeXml(s.text)}\n</source>`)
  .join('\n');

/** What the browser is told about each source: never the text. React escapes the label where it is shown. */
export const publicSources = (sources) => sources.map(({ id, type, label, link }) => ({ id, type, label, link }));

/** The source ids the model returned that were supplied as `sources`, once each, in its order (spec section 9). */
export function keepKnownSources(knowledge, ids) {
  if (!Array.isArray(ids)) return [];
  const known = new Set(knowledge.sources.map((s) => s.id));
  return [...new Set(ids.filter((id) => typeof id === 'string' && known.has(id)))];
}
