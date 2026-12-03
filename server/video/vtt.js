const TIMING = /^(?:(\d+):)?(\d{1,2}):(\d{2})\.(\d{3})\s+-->\s+(?:(\d+):)?(\d{1,2}):(\d{2})\.(\d{3})/;
const toMs = (h, m, s, ms) => ((Number(h ?? 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

const clean = (line) => line.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e]);

/** Reads WebVTT into timed text. Anything that is not a cue (header, NOTE, STYLE, ids) is skipped. */
export function parseVtt(text) {
  const segments = [];
  for (const block of String(text).replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((line) => TIMING.test(line));
    if (at === -1 || lines[0].startsWith('NOTE') || lines[0].startsWith('STYLE')) continue;
    const m = TIMING.exec(lines[at]);
    const cue = lines.slice(at + 1).map(clean).join(' ').replace(/\s+/g, ' ').trim();
    if (cue) segments.push({ startMs: toMs(m[1], m[2], m[3], m[4]), endMs: toMs(m[5], m[6], m[7], m[8]), text: cue });
  }
  return segments;
}
