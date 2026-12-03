import { describe, expect, test } from 'vitest';
import { parseVtt } from '../server/video/vtt.js';

describe('WebVTT parsing', () => {
  test('reads cues with timings and joins multi-line text', () => {
    const vtt = `WEBVTT

1
00:00:01.000 --> 00:00:03.500
Open the loan file
and check the borrower name.

2
00:00:04.000 --> 00:00:06.250 align:start position:0%
Then click <c.highlight>Verify</c>.
`;
    expect(parseVtt(vtt)).toEqual([
      { startMs: 1000, endMs: 3500, text: 'Open the loan file and check the borrower name.' },
      { startMs: 4000, endMs: 6250, text: 'Then click Verify.' },
    ]);
  });

  test('accepts minute-only timestamps, hours over 99, header text, NOTE and STYLE blocks, and CRLF', () => {
    const vtt = 'WEBVTT - generated\r\n\r\nNOTE this is a comment\r\n\r\nSTYLE\r\n::cue { color: red }\r\n\r\n01:02.003 --> 01:04.000\r\nHello &amp; welcome &lt;team&gt;\r\n\r\n100:00:00.000 --> 100:00:01.000\r\nLong\r\n';
    expect(parseVtt(vtt)).toEqual([
      { startMs: 62003, endMs: 64000, text: 'Hello & welcome <team>' },
      { startMs: 360_000_000, endMs: 360_001_000, text: 'Long' },
    ]);
  });

  test('strips voice and styling tags and skips empty cues', () => {
    const vtt = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v Anna>Hi <i>there</i></v>\n\n00:00:02.000 --> 00:00:03.000\n\n';
    expect(parseVtt(vtt)).toEqual([{ startMs: 0, endMs: 1000, text: 'Hi there' }]);
  });

  test('a NOTE block after two or more blank lines is never read as a cue', () => {
    const vtt = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nFirst\n\n\nNOTE\n00:00:09.000 --> 00:00:10.000\nnot a cue\n\n \n\t\nSTYLE\n00:00:11.000 --> 00:00:12.000\nnor this\n';
    expect(parseVtt(vtt)).toEqual([{ startMs: 0, endMs: 1000, text: 'First' }]);
  });

  test('treats a line of only spaces or tabs as a block break', () => {
    const vtt = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nFirst\n \t \n00:00:02.000 --> 00:00:03.000\nSecond\n';
    expect(parseVtt(vtt)).toEqual([{ startMs: 0, endMs: 1000, text: 'First' }, { startMs: 2000, endMs: 3000, text: 'Second' }]);
  });

  test('skips NOTE and STYLE blocks but keeps a cue whose id merely starts with those letters', () => {
    const vtt = 'WEBVTT\n\nNOTE\n00:00:09.000 --> 00:00:10.000\nhidden\n\nSTYLE\n00:00:09.000 --> 00:00:10.000\nhidden\n\nNOTEBOOK\n00:00:00.000 --> 00:00:01.000\nKept\n\nSTYLED\n00:00:02.000 --> 00:00:03.000\nAlso kept\n';
    expect(parseVtt(vtt)).toEqual([{ startMs: 0, endMs: 1000, text: 'Kept' }, { startMs: 2000, endMs: 3000, text: 'Also kept' }]);
  });

  test('returns nothing for an empty or non-VTT text', () => {
    expect(parseVtt('')).toEqual([]);
    expect(parseVtt('not a caption file')).toEqual([]);
  });
});
