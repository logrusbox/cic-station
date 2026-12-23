import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connect} from 'node:net';
import {loadConfig, parseInstallations, createBoardService, createServer, renderPage, startFromConfig} from '../packages/board/service.mjs';

const roster = {ships: [{name: 'Web', lead: 'orion', builders: ['lyra']}], contracts: [{status: 'active', sites: ['acme/acme-web']}]};
const emptyRepo = {branches: [], comments: [], reviews: [], issues: [], prs: []};
const NOW = Date.parse('2026-06-01T12:00:00Z');

async function listen(server) {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}

test('config: defaults, errors, installations', () => {
  const c = loadConfig({CIC_GITHUB_TOKEN_FILE: '/run/t', CIC_ROSTER_FILE: 'r.json'});
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 8080);
  assert.equal(c.refreshMinutes, 15);
  assert.equal(c.options.staleHours, 6);
  assert.equal(loadConfig({CIC_GITHUB_TOKEN_FILE: 't', CIC_ROSTER_REPO: 'a/b', CIC_STALE_HOURS: '2'}).options.staleHours, 2);
  assert.throws(() => loadConfig({CIC_ROSTER_FILE: 'r'}), /CIC_GITHUB_TOKEN_FILE/);
  assert.throws(() => loadConfig({CIC_GITHUB_TOKEN_FILE: 't'}), /CIC_ROSTER_FILE or CIC_ROSTER_REPO/);
  assert.throws(() => loadConfig({CIC_GITHUB_TOKEN_FILE: 't', CIC_ROSTER_REPO: 'nope'}), /owner\/repo/);
  assert.throws(() => loadConfig({CIC_GITHUB_TOKEN_FILE: 't', CIC_ROSTER_FILE: 'r', CIC_PORT: '-1'}), /CIC_PORT/);
  assert.throws(() => loadConfig({CIC_APP_ID: '1', CIC_ROSTER_FILE: 'r'}), /CIC_APP_KEY_FILE/);
  const app = loadConfig({CIC_APP_ID: '1', CIC_APP_KEY_FILE: 'k.pem', CIC_APP_INSTALLATIONS: 'acme=11, other=22', CIC_ROSTER_FILE: 'r'});
  assert.deepEqual(app.app, {appId: '1', keyFile: 'k.pem', installations: {acme: '11', other: '22'}});
  assert.throws(() => parseInstallations('acme'), /want org=123/);
  assert.throws(() => parseInstallations('acme=x'), /want org=123/);
});

test('service: builds the board, keeps the last good one on failure, one refresh at a time', async () => {
  let t = NOW, fail = false, calls = 0;
  const collector = {collect: async sites => {
    calls++;
    await new Promise(r => setTimeout(r, 5));
    if (fail) throw new Error('GitHub down');
    return {problems: [], repos: Object.fromEntries(sites.map(s => [s, emptyRepo]))};
  }};
  const svc = createBoardService({readRoster: async () => roster, collector, now: () => t, refreshMs: 60e3});
  assert.equal(svc.state().board, null);
  assert.equal(svc.state().healthy, false);
  await Promise.all([svc.refresh(), svc.refresh()]);
  assert.equal(calls, 1, 'a refresh in progress is shared');
  let st = svc.state();
  assert.equal(st.healthy, true);
  assert.deepEqual(st.board.agents.map(a => a.name), ['lyra', 'orion']);
  assert.equal(st.board.queues[0].label, 'ship:web');
  fail = true; t += 2 * 60e3;
  await svc.refresh();
  st = svc.state();
  assert.ok(st.board, 'last good board kept');
  assert.equal(st.ageMinutes, 2);
  assert.match(st.lastError, /GitHub down/);
  t += 2 * 60e3;
  assert.equal(svc.state().healthy, false, 'stale after three refresh periods');
  fail = false;
  await svc.refresh();
  assert.equal(svc.state().lastError, null);
});

test('service: a bad roster is an error, not a crash', async () => {
  const svc = createBoardService({readRoster: async () => ({ships: 'x'}), collector: {collect: async () => ({repos: {}})}});
  await svc.refresh();
  assert.match(svc.state().lastError, /RosterError: ships must be a list/);
});

test('service: start refreshes now and on a timer; stop clears it', async () => {
  const timers = [];
  let refreshed = 0;
  const svc = createBoardService({readRoster: async () => { refreshed++; return roster; }, collector: {collect: async () => ({repos: {}})},
    refreshMs: 1234, setTimer: (fn, ms) => { timers.push({fn, ms}); return 7; }, clearTimer: id => timers.push({cleared: id})});
  svc.start(); svc.start();
  await svc.refresh();
  assert.equal(refreshed, 1);
  assert.deepEqual(timers.map(x => x.ms), [1234]);
  svc.stop();
  assert.deepEqual(timers[1], {cleared: 7});
});

test('page escapes everything from GitHub', () => {
  const html = renderPage({board: {at: 'x', flags: ['<script>alert(1)</script> `ok`'], agents: [], queues: [],
    prs: [{url: 'javascript:alert(1)', site: 'web', number: 1, title: '<b>t</b>', owner: 'lyra', closes: [], age: '1 h'}], ownerless: []},
    ageMinutes: 0, lastError: '<i>e</i>', lastErrorAt: 'y'});
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<code>ok</code>'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(html.includes('&lt;b&gt;t&lt;/b&gt;'));
  assert.ok(html.includes('&lt;i&gt;e&lt;/i&gt;'));
});

test('HTTP: page, board.json, healthz, 404, and no writes', async () => {
  let healthy = false;
  const svc = {state: () => ({board: null, builtAt: null, ageMinutes: null, lastError: null, lastErrorAt: null, healthy})};
  const server = createServer(svc);
  const base = await listen(server);
  try {
    let r = await fetch(base + '/');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(await r.text(), /No board yet/);
    r = await fetch(base + '/board.json');
    assert.deepEqual((await r.json()).board, null);
    assert.equal((await fetch(base + '/healthz')).status, 503);
    healthy = true;
    assert.equal((await fetch(base + '/healthz')).status, 200);
    assert.equal((await fetch(base + '/nope')).status, 404);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      r = await fetch(base + '/board.json', {method});
      assert.equal(r.status, 405);
      assert.equal(r.headers.get('allow'), 'GET, HEAD');
    }
  } finally { server.close(); }
});

test('HTTP: a malformed request target is a 400, and the server keeps serving', async () => {
  const svc = {state: () => ({board: null, builtAt: null, ageMinutes: null, lastError: null, lastErrorAt: null, healthy: true})};
  const server = createServer(svc);
  const base = await listen(server);
  try {
    const raw = await new Promise((resolve, reject) => {
      const sock = connect(server.address().port, '127.0.0.1', () => sock.write('GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
      let data = '';
      sock.on('data', d => { data += d; }).on('end', () => resolve(data)).on('error', reject);
    });
    assert.match(raw, /^HTTP\/1\.1 400 /);
    assert.equal((await fetch(base + '/healthz')).status, 200);
  } finally { server.close(); }
});

test('end to end: roster file, token file and a fake GitHub, served on localhost', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cic-board-'));
  const asked = [];
  const reply = body => new Response(JSON.stringify(body), {status: 200});
  const fetch = async (url, init) => {
    asked.push([init.method, new URL(url).pathname, init.headers.Authorization]);
    const p = new URL(url).pathname;
    if (p.endsWith('/issues')) return reply([{number: 3, title: 'Do it', html_url: 'https://example.test/3',
      labels: [{name: 'ready'}, {name: 'ship:web'}], created_at: '2026-06-01T00:00:00Z', updated_at: '2026-06-01T00:00:00Z'}]);
    return reply([]);
  };
  try {
    await writeFile(join(dir, 'roster.json'), JSON.stringify(roster));
    await writeFile(join(dir, 'token'), 'fake-read-token\n');
    const cfg = loadConfig({CIC_ROSTER_FILE: join(dir, 'roster.json'), CIC_GITHUB_TOKEN_FILE: join(dir, 'token'), CIC_PORT: '1'});
    cfg.port = 0;
    const {server, service} = await startFromConfig(cfg, {fetch});
    try {
      await service.refresh();
      const st = await (await globalThis.fetch(`http://127.0.0.1:${server.address().port}/board.json`)).json();
      assert.equal(st.lastError, null);
      assert.deepEqual(st.board.queues.map(q => [q.ship, q.ready, q.needed]), [['Web', 1, 6]]);
      assert.ok(asked.every(([m]) => m === 'GET'), 'only GET reaches GitHub');
      assert.ok(asked.every(([, , a]) => a === 'Bearer fake-read-token'));
      assert.equal(server.address().address, '127.0.0.1');
    } finally { service.stop(); server.close(); }
  } finally { await rm(dir, {recursive: true, force: true}); }
});
