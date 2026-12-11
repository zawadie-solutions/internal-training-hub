import { describe, expect, test } from 'vitest';
import { createWatchReporter, createWatchStore } from '../client/src/watchReporter.js';

function fakeStorage() {
  const items = new Map();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

/** A sender whose answers the test gives one at a time, so that requests can be left in flight. */
function fakeServer() {
  const sent = [];
  return {
    sent,
    post: (body, options) => new Promise((resolve, reject) => {
      sent.push({
        ...body,
        keepalive: options.keepalive,
        ok: (result = { percent: 1, completed: false }) => resolve(result),
        fail: (status) => reject(Object.assign(new Error('refused'), { status })),
      });
    }),
  };
}

function setup({ storage = fakeStorage(), memory = new Map() } = {}) {
  const server = fakeServer();
  const saved = [];
  const store = createWatchStore('watched:1:7', { storage: () => storage, memory });
  const reporter = createWatchReporter({ store, post: server.post, onSaved: (r) => saved.push(r) });
  const player = { currentTime: 0, paused: false, playbackRate: 1, media: { seeking: false } };
  const fire = (name) => reporter.events[name]({ target: player });
  const play = (from, to) => {
    player.paused = false;
    for (let t = from; t <= to + 1e-9; t += 0.25) { player.currentTime = t; fire('onTimeUpdate'); }
  };
  return { server, saved, store, storage, reporter, player, fire, play };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('what the player reports (FR-PRG-01)', () => {
  test('an accepted report is forgotten and its answer passed on', async () => {
    const { server, saved, store, reporter, play } = setup();
    play(0, 15);
    reporter.report();
    expect(server.sent[0]).toMatchObject({ ranges: [[0, 15]], position: 15, keepalive: false });
    server.sent[0].ok({ percent: 25, completed: false });
    await settle();
    expect(saved).toEqual([{ percent: 25, completed: false }]);
    expect(store.read().ranges).toEqual([]);
    reporter.report();
    expect(server.sent).toHaveLength(1);
  });

  test('pause sends at once and includes the last moment played', async () => {
    const { server, player, fire, play } = setup();
    play(0, 4);
    player.currentTime = 4.2;
    player.paused = true;
    fire('onPause');
    expect(server.sent[0]).toMatchObject({ ranges: [[0, 4.2]], position: 4.2 });
  });

  test('nothing is counted while paused or seeking, and a jump counts nothing in between', async () => {
    const { server, player, fire, play, reporter } = setup();
    play(0, 3);
    fire('onSeeking');
    player.media.seeking = true;
    player.currentTime = 50;
    fire('onTimeUpdate');
    player.media.seeking = false;
    play(50, 52);
    player.paused = true;
    player.currentTime = 80;
    fire('onSeeking');
    fire('onTimeUpdate');
    reporter.report();
    expect(server.sent[0]).toMatchObject({ ranges: [[0, 3], [50, 52]], position: 80 });
  });

  test.each([422, 429, 500, 502, 0])('a report answered %i is kept and sent with the next one', async (status) => {
    const { server, store, reporter, play } = setup();
    play(0, 15);
    reporter.report();
    server.sent[0].fail(status);
    await settle();
    expect(store.read().ranges).toEqual([[0, 15]]);
    play(15.25, 30);
    reporter.report();
    expect(server.sent[1].ranges).toEqual([[0, 30]]);
  });

  test.each([400, 401, 403, 404, 409])('a report answered %i is dropped', async (status) => {
    const { server, store, reporter, play } = setup();
    play(0, 15);
    reporter.report();
    server.sent[0].fail(status);
    await settle();
    expect(store.read().ranges).toEqual([]);
  });

  test('never more than 100 ranges in one report; the rest go later', async () => {
    const { server, store, reporter, fire, play } = setup();
    for (let i = 0; i < 130; i += 1) { play(i * 10, i * 10 + 1); fire('onSeeking'); }
    reporter.report();
    expect(server.sent[0].ranges).toHaveLength(100);
    expect(store.read().ranges).toHaveLength(130);
    server.sent[0].ok();
    await settle();
    reporter.report();
    expect(server.sent[1].ranges).toHaveLength(30);
    expect(server.sent[1].ranges[0]).toEqual([1000, 1001]);
  });

  test('a report asked for while another is in flight is sent after it, with only the new part', async () => {
    const { server, store, reporter, play } = setup();
    play(0, 5);
    reporter.report();
    play(5.25, 8);
    reporter.report();
    expect(server.sent).toHaveLength(1);
    server.sent[0].ok();
    await settle();
    expect(server.sent[1].ranges).toEqual([[5, 8]]);
    server.sent[1].ok();
    await settle();
    expect(store.read().ranges).toEqual([]);
  });

  test('leaving the page does not wait for a report in flight', async () => {
    const { server, store, reporter, play } = setup();
    play(0, 5);
    reporter.report();
    play(5.25, 8);
    reporter.report({ closing: true });
    expect(server.sent[1]).toMatchObject({ ranges: [[0, 8]], keepalive: true });
    server.sent[1].fail(0);
    server.sent[0].ok();
    await settle();
    expect(store.read().ranges).toEqual([[5, 8]]);
  });

  test('a drop only removes what that report carried', async () => {
    const { server, store, reporter, play } = setup();
    play(0, 5);
    reporter.report();
    play(20, 22);
    reporter.report();
    server.sent[0].fail(409);
    await settle();
    expect(store.read().ranges).toEqual([[20, 22]]);
  });
});

describe('ranges the server has not accepted yet (FR-PRG-01)', () => {
  test('survive a reload and are sent when the lesson opens again; only numbers are stored', async () => {
    const first = setup();
    first.play(0, 6);
    first.reporter.report({ closing: true });
    expect(JSON.parse(first.storage.items.get('watched:1:7'))).toEqual({ ranges: [[0, 6]], position: 6 });

    const again = setup({ storage: first.storage });
    again.reporter.report();
    expect(again.server.sent[0]).toMatchObject({ ranges: [[0, 6]], position: 6 });
    again.server.sent[0].ok();
    await settle();
    expect(first.storage.items.size).toBe(0);
  });

  test('are shared by a reopened lesson in the same page, so neither overwrites the other', async () => {
    const storage = fakeStorage();
    const memory = new Map();
    const old = setup({ storage, memory });
    old.play(0, 5);
    old.reporter.report({ closing: true });
    const reopened = setup({ storage, memory });
    reopened.play(30, 33);
    reopened.reporter.report();
    old.server.sent[0].ok();
    await settle();
    expect(reopened.store.read().ranges).toEqual([[30, 33]]);
  });

  test('work without session storage', async () => {
    const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } };
    const { server, store, reporter, play } = setup({ storage: broken });
    play(0, 5);
    reporter.report();
    server.sent[0].fail(500);
    await settle();
    expect(store.read().ranges).toEqual([[0, 5]]);
    reporter.report();
    expect(server.sent[1].ranges).toEqual([[0, 5]]);
  });

  test.each(['not json', 'null', '{"ranges":"x"}', '{"ranges":[[5,1],[-3,2],["a",4],[1]],"position":-1}'])(
    'ignore stored text that is not ranges: %s', (text) => {
      const storage = fakeStorage();
      storage.setItem('watched:1:7', text);
      const { server, reporter } = setup({ storage });
      reporter.report();
      expect(server.sent).toHaveLength(0);
    });
});

describe('flush before a coach question (D2, FR-AI-04)', () => {
  test('sends what was played and resolves only once the server has answered', async () => {
    const { server, store, reporter, play } = setup();
    play(0, 8);
    let done = false;
    const flushing = reporter.flush().then(() => { done = true; });
    expect(server.sent[0]).toMatchObject({ ranges: [[0, 8]] });
    await settle();
    expect(done).toBe(false);
    server.sent[0].ok();
    await flushing;
    expect(store.read().ranges).toEqual([]);
  });

  test('waits for a send under way, then sends what was played since', async () => {
    const { server, reporter, play } = setup();
    play(0, 4);
    reporter.report();
    play(4, 9);
    let done = false;
    const flushing = reporter.flush().then(() => { done = true; });
    server.sent[0].ok();
    await settle();
    await settle();
    expect(server.sent[1]?.ranges).toEqual([[4, 9]]);
    expect(done).toBe(false);
    server.sent[1].ok();
    await flushing;
  });

  test('resolves after a refusal too, keeping the seconds for later', async () => {
    const { server, store, reporter, play } = setup();
    play(0, 5);
    const flushing = reporter.flush();
    server.sent[0].fail(500);
    await flushing;
    expect(store.read().ranges).toEqual([[0, 5]]);
  });

  test('keeps going until nothing is in flight: seconds played during its own send are sent too', async () => {
    const { server, store, reporter, play } = setup();
    play(0, 3);
    let done = false;
    const flushing = reporter.flush().then(() => { done = true; });
    expect(server.sent).toHaveLength(1);
    play(3, 7);
    server.sent[0].ok();
    for (let i = 0; i < 5; i += 1) await settle();
    expect(server.sent[1]?.ranges).toEqual([[3, 7]]);
    expect(done).toBe(false);
    server.sent[1].ok();
    await flushing;
    expect(store.read().ranges).toEqual([]);
  });

  test('stops after its own send fails, rather than trying again and again', async () => {
    const { server, reporter, play } = setup();
    play(0, 3);
    reporter.report();
    play(3, 6);
    const flushing = reporter.flush();
    server.sent[0].fail(500);
    for (let i = 0; i < 5; i += 1) await settle();
    expect(server.sent).toHaveLength(2);
    server.sent[1].fail(500);
    await flushing;
    expect(server.sent).toHaveLength(2);
  });

  test('resolves at once with nothing to send', async () => {
    const { server, reporter } = setup();
    await reporter.flush();
    expect(server.sent).toHaveLength(0);
  });
});
