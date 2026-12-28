import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandTarget, idMatches, mapBounded, parseScope, startsAWord } from '../src/core/targets.ts';
import { ReadQueue } from '../src/core/readQueue.ts';

const core = { name: 'Eidos Core', ids: ['B-N45', 'B-A45'] };
const jira = { name: 'Jira Sync', ids: ['B-N45', 'T-J01'] };
const academy = { name: 'Academy', ids: ['B-N45'] };
const all = [core, jira, academy];

test('a command acts on the item, else the open file, else the focused, else the last used, and asks only when none answers', () => {
  assert.equal(commandTarget({ given: jira, openFile: core, focused: academy, lastUsed: core, all }), jira);
  assert.equal(commandTarget({ openFile: core, focused: academy, lastUsed: jira, all }), core);
  assert.equal(commandTarget({ focused: academy, lastUsed: jira, all }), academy);
  assert.equal(commandTarget({ lastUsed: jira, all }), jira);
  assert.equal(commandTarget({ all }), null);
  assert.equal(commandTarget({ all: [core] }), core);
  assert.equal(commandTarget({ all: [] }), null);
});

test("an id is the near project's when it has it, else every project's that has it", () => {
  const has = (id: string) => (project: { ids: string[] }) => project.ids.includes(id);
  assert.deepEqual(idMatches(core, all, has('B-N45')), [core]);
  assert.deepEqual(idMatches(core, all, has('T-J01')), [jira]);
  assert.deepEqual(idMatches(undefined, all, has('B-N45')), [core, jira, academy]);
  assert.deepEqual(idMatches(jira, all, has('B-A45')), [core]);
  assert.deepEqual(idMatches(undefined, all, has('B-ZZZZ')), []);
});

test("a project's name and a colon narrows the search, matching the start of any word, case aside", () => {
  assert.equal(startsAWord('Jira Sync', 'sync'), true);
  assert.equal(startsAWord('Jira Sync', 'ira'), false);
  assert.equal(startsAWord('Publish to Teams and Slack', 'teams and'), true);
  assert.equal(startsAWord('eidos-jira', 'jira'), true);

  const narrowed = parseScope('jira: sign in', all);
  assert.deepEqual(narrowed, { projects: [jira], words: 'sign in', narrowed: true });
  assert.deepEqual(parseScope('EIDOS:', all), { projects: [core], words: '', narrowed: true });
  assert.deepEqual(parseScope('a:watchlist', all).projects, [academy]);
  // a prefix naming no project is searched as written
  assert.deepEqual(parseScope('note: x', all), { projects: all, words: 'note: x', narrowed: false });
  assert.deepEqual(parseScope('  resume playback ', all), { projects: all, words: 'resume playback', narrowed: false });
});

test('runs at most so many at once, the answers in order', async () => {
  let running = 0;
  let most = 0;
  const answers = await mapBounded([5, 1, 3, 2, 4], 2, async (wait, index) => {
    running++;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, wait * 3));
    running--;
    return index;
  });
  assert.deepEqual(answers, [0, 1, 2, 3, 4]);
  assert.equal(most, 2);
  assert.deepEqual(await mapBounded([], 3, async () => 1), []);
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function queueOf(names: string[], quietMs = 30, onScreen = new Set<string>()) {
  const read = new Set<string>();
  const log: string[] = [];
  let running = 0;
  let most = 0;
  const queue = new ReadQueue<string>({
    read: async (name) => {
      if (read.has(name)) return;
      running++;
      most = Math.max(most, running);
      await sleep(20);
      read.add(name);
      running--;
    },
    needsRead: (name) => !read.has(name),
    inUse: (name) => onScreen.has(name),
    quietMs,
    started: (name, why) => log.push(`${why}:${name}`),
  });
  return { queue, read, log, names, most: () => most };
}

test('a needed project is read at once, and the rest one at a time once the window is quiet', async () => {
  const { queue, read, log, names, most } = queueOf(['a', 'b', 'c', 'd']);
  queue.queue(names);
  await queue.need('b');
  assert.deepEqual([...read], ['b']);
  assert.deepEqual(log, ['need:b']);
  await sleep(10);
  assert.equal(read.size, 1, 'nothing in the background before the window is quiet');
  await sleep(250);
  assert.deepEqual(log, ['need:b', 'background:a', 'background:c', 'background:d']);
  assert.equal(most(), 1);
  queue.dispose();
});

test('being needed reads a project but does not put it in use; in use is what the caller says is on screen', async () => {
  const onScreen = new Set<string>();
  const { queue, names } = queueOf(['a', 'b', 'c'], 30, onScreen);
  queue.queue(names);
  await Promise.all(names.map((name) => queue.need(name)));
  for (const name of names) assert.equal(queue.inUse(name), false, `${name} was only searched`);
  onScreen.add('b');
  assert.equal(queue.inUse('b'), true);
  onScreen.delete('b');
  assert.equal(queue.inUse('b'), false, 'in use ends when it leaves the screen');
  queue.dispose();
});

test('the background passes over a project in use, which its own view reads', async () => {
  const onScreen = new Set(['a']);
  const { queue, log, names } = queueOf(['a', 'b'], 10, onScreen);
  queue.queue(names);
  await sleep(120);
  assert.deepEqual(log, ['background:b']);
  assert.equal(queue.idle, true);
  queue.dispose();
});

test('a need holds the background back, and a project read in the background is not read again when needed', async () => {
  const { queue, read, log, names } = queueOf(['a', 'b', 'c']);
  queue.queue(names);
  const needs = [queue.need('c'), sleep(5).then(() => queue.need('a'))];
  await Promise.all(needs);
  assert.deepEqual(log, ['need:c', 'need:a']);
  await sleep(150);
  assert.deepEqual(log, ['need:c', 'need:a', 'background:b']);
  await queue.need('b');
  assert.deepEqual(log, ['need:c', 'need:a', 'background:b'], 'b was read already');
  assert.equal(read.size, 3);
  assert.equal(queue.idle, true);
  queue.dispose();
});

test('a project forgotten or disposed with the queue is not read', async () => {
  const { queue, log, names } = queueOf(['a', 'b'], 20);
  queue.queue(names);
  queue.forget('a');
  queue.dispose();
  await sleep(80);
  assert.deepEqual(log, []);
});

test('a project changed while nobody looked at it is left for its next need, not read in the background', async () => {
  const read: string[] = [];
  const changed = new Set(['b']);
  const queue = new ReadQueue<string>({
    read: async (name) => {
      read.push(name);
      changed.delete(name);
    },
    needsRead: (name) => changed.has(name) || !read.includes(name),
    readsInBackground: (name) => !read.includes(name) && !changed.has(name),
    quietMs: 10,
  });
  queue.queue(['a', 'b']);
  await sleep(80);
  assert.deepEqual(read, ['a']);
  await queue.need('b');
  assert.deepEqual(read, ['a', 'b']);
  queue.dispose();
});
