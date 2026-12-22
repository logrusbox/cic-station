import test from 'node:test';
import assert from 'node:assert/strict';
import {createCollector} from '../packages/board/collect.mjs';

const NOW = Date.parse('2026-06-01T12:00:00Z');
class Fail extends Error { constructor(status) { super(`status ${status}`); this.status = status; } }

/** Fake read-only client: routes path prefixes to data; records every path asked. */
function fakeClient(routes) {
  const asked = [];
  const find = path => {
    asked.push(path);
    const key = Object.keys(routes).find(k => path === k || path.startsWith(k + '?'));
    if (!key) throw new Fail(404);
    const v = routes[key];
    if (v instanceof Error) throw v;
    return typeof v === 'function' ? v(path) : v;
  };
  return {asked, get: async p => find(p), pages: async (p, max) => { const v = find(p); return max ? v.slice(0, max * 100) : v; }};
}

const site = 'acme/web';
const base = {
  [`/repos/${site}/branches`]: [
    {name: 'main', commit: {sha: 'm1'}},
    {name: 'claude/lyra-fix', commit: {sha: 'c1'}},
  ],
  [`/repos/${site}/commits/c1`]: {commit: {committer: {date: '2026-06-01T10:00:00Z'}}},
  [`/repos/${site}/issues/comments`]: [{body: '**From:** Lyra. Claimed.', updated_at: '2026-06-01T09:00:00Z',
    issue_url: 'https://api.test/repos/acme/web/issues/5'}],
  [`/repos/${site}/pulls/comments`]: [{body: '**From:** Rigel. nit', created_at: '2026-06-01T08:00:00Z',
    pull_request_url: 'https://api.test/repos/acme/web/pulls/9'}],
  [`/repos/${site}/events`]: [
    {type: 'PushEvent', created_at: '2026-06-01T07:00:00Z'},
    {type: 'PullRequestReviewEvent', created_at: '2026-06-01T07:30:00Z',
      payload: {review: {body: '**From:** Rigel. REVIEW-CLEAN', submitted_at: '2026-06-01T07:29:00Z'}, pull_request: {number: 9}}},
  ],
  [`/repos/${site}/issues`]: [
    {number: 5, title: 'claimed one', html_url: 'u5', labels: [{name: 'Claimed'}, {name: 'agent:lyra'}],
      created_at: '2026-05-30T00:00:00Z', updated_at: '2026-06-01T09:00:00Z'},
    {number: 6, title: 'ready one', html_url: 'u6', labels: [{name: 'ready'}, {name: 'ship:web'}], created_at: 'c', updated_at: 'u'},
    {number: 9, title: 'a PR', pull_request: {}, labels: []},
  ],
  [`/repos/${site}/issues/5/events`]: [
    {event: 'labeled', label: {name: 'claimed'}, created_at: '2026-06-01T08:59:00Z'},
    {event: 'labeled', label: {name: 'agent:lyra'}, created_at: '2026-06-01T09:00:00Z'},
    {event: 'assigned', created_at: '2026-06-01T09:01:00Z'},
  ],
  [`/repos/${site}/pulls`]: [{number: 9, title: 'fix', html_url: 'u9', head: {ref: 'claude/lyra-fix'}, body: 'Closes #5',
    draft: false, user: {login: 'bot'}, created_at: '2026-06-01T10:00:00Z'}],
};

test('reads a site into the snapshot shape the board model reads', async () => {
  const gh = fakeClient(base);
  const snap = await createCollector({github: gh, now: () => NOW}).collect([site]);
  assert.equal(snap.at, '2026-06-01T12:00:00.000Z');
  assert.deepEqual(snap.problems, []);
  const r = snap.repos[site];
  assert.deepEqual(r.branches, [{name: 'claude/lyra-fix', committedAt: '2026-06-01T10:00:00Z'}]);
  assert.deepEqual(r.comments, [
    {body: '**From:** Lyra. Claimed.', at: '2026-06-01T09:00:00Z', number: 5},
    {body: '**From:** Rigel. nit', at: '2026-06-01T08:00:00Z', number: 9},
  ]);
  assert.deepEqual(r.reviews, [{body: '**From:** Rigel. REVIEW-CLEAN', at: '2026-06-01T07:29:00Z', number: 9}]);
  assert.deepEqual(r.issues.map(i => [i.number, i.labels, i.agentEvents.length]), [[5, ['claimed', 'agent:lyra'], 1], [6, ['ready', 'ship:web'], 0]]);
  assert.deepEqual(r.issues[0].agentEvents, [{event: 'labeled', label: 'agent:lyra', at: '2026-06-01T09:00:00Z'}]);
  assert.deepEqual(r.prs, [{number: 9, title: 'fix', url: 'u9', branch: 'claude/lyra-fix', body: 'Closes #5', draft: false,
    author: 'bot', createdAt: '2026-06-01T10:00:00Z'}]);
  assert.ok(gh.asked.includes(`/repos/${site}/issues/comments?since=2026-05-30T12:00:00.000Z&sort=updated`), 'comments since a 48 h window');
  assert.ok(!gh.asked.includes(`/repos/${site}/issues/6/events`), 'events only for claimed issues');
  assert.ok(!gh.asked.some(p => p.includes('/commits/m1')), 'only claude/* branch heads are looked up');
});

test('branch head commit times are cached by SHA between runs', async () => {
  const gh = fakeClient(base);
  const c = createCollector({github: gh, now: () => NOW});
  await c.collect([site]);
  await c.collect([site]);
  assert.equal(gh.asked.filter(p => p.endsWith('/commits/c1')).length, 1);
});

test('a site that cannot be read is left out and named', async () => {
  const gh = fakeClient({...base, '/repos/other/x/branches': new Fail(403)});
  const snap = await createCollector({github: gh, now: () => NOW}).collect(['other/x', site]);
  assert.deepEqual(Object.keys(snap.repos), [site]);
  assert.deepEqual(snap.problems, ['other/x not read (GitHub 403); it is left off this board.']);
});

test('unreadable label events fall back and are named', async () => {
  const gh = fakeClient({...base, [`/repos/${site}/issues/5/events`]: new Fail(502)});
  const snap = await createCollector({github: gh, now: () => NOW}).collect([site]);
  assert.deepEqual(snap.repos[site].issues[0].agentEvents, []);
  assert.deepEqual(snap.problems, [`${site} #5: label events unreadable (502); claim time falls back to the last update.`]);
});

test('needs a client', () => {
  assert.throws(() => createCollector({}), /read-only GitHub client/);
});
