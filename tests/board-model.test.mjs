import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBoard, agentOfBranch, closesOf, signers, age, DEFAULTS} from '../packages/board/board.mjs';

// Made-up crew: ship Web (lead orion, builders lyra, vega), ship Api (lead draco), reviewer rigel.
const roster = {
  agents: ['draco', 'lyra', 'orion', 'primary', 'rigel', 'vega'],
  coordinators: new Set(['primary']),
  shipOf: new Map([['orion', 'Web'], ['draco', 'Api'], ['lyra', 'Web'], ['vega', 'Web'], ['rigel', 'Review']]),
  leadOf: new Map([['Web', 'orion'], ['Api', 'draco']]),
  labelOf: new Map([['Web', 'ship:web'], ['Api', 'ship:api']]),
};
const NOW = Date.parse('2026-06-01T12:00:00Z');
const ago = h => new Date(NOW - h * 3600e3).toISOString();
const REPO = 'acme/acme-web';
const issue = (number, labels, extra = {}) => ({number, title: `issue ${number}`, url: `https://example.test/${number}`,
  labels, createdAt: ago(1), updatedAt: ago(1), agentEvents: [], ...extra});
const board = (repo, extra = {}, opts = {}) =>
  buildBoard(roster, {repos: {[REPO]: {branches: [], comments: [], reviews: [], issues: [], prs: [], ...repo}}, ...extra},
    {now: NOW, short: new Map([[REPO, 'web']]), ...opts});
const flagsMatching = (b, re) => b.flags.filter(f => re.test(f));

test('helpers', () => {
  assert.equal(agentOfBranch('claude/lyra-fix-thing', roster.agents), 'lyra');
  assert.equal(agentOfBranch('claude/lyra', roster.agents), 'lyra');
  assert.equal(agentOfBranch('claude/lyrax-thing', roster.agents), null);
  assert.equal(agentOfBranch('feature/lyra-x', roster.agents), null);
  assert.equal(agentOfBranch('claude/a-b', ['a', 'a-b']), 'a-b');
  assert.deepEqual([...closesOf('Closes #3, fixes #4 and resolved #5; see #6')], [3, 4, 5]);
  assert.deepEqual([...signers('**From:** Lyra. and **From:** orion.')], ['lyra', 'orion']);
  assert.equal(age(null, NOW), 'never seen');
  assert.equal(age(NOW - 5 * 60e3, NOW), '5 min');
  assert.equal(age(NOW - 30 * 3600e3, NOW), '30 h');
  assert.equal(age(NOW - 72 * 3600e3, NOW), '3 d');
  assert.throws(() => buildBoard(roster, {repos: {}}, {}), /needs now/);
});

test('agent status from signatures, reviews and branch pushes', () => {
  const b = board({
    comments: [{body: '**From:** Lyra. Claimed.', at: ago(1), number: 7}],
    reviews: [{body: '**From:** Rigel. REVIEW-CLEAN', at: ago(8), number: 9}],
    branches: [{name: 'claude/vega-x', committedAt: ago(30)}, {name: 'main', committedAt: ago(0)}],
  });
  const row = n => b.agents.find(a => a.name === n);
  assert.equal(row('lyra').status, 'active');
  assert.equal(row('lyra').where, 'comment web #7');
  assert.equal(row('rigel').status, 'quiet');
  assert.equal(row('rigel').where, 'review web #9');
  assert.equal(row('vega').status, 'reserve');
  assert.equal(row('vega').where, 'push web claude/vega-x');
  assert.equal(row('orion').status, 'reserve');
  assert.equal(row('orion').age, 'never seen');
  assert.equal(row('orion').lead, true);
  assert.equal(b.agents.some(a => a.name === 'primary'), false, 'coordinators are not on the table');
  assert.deepEqual(b.agents.map(a => a.name), ['draco', 'rigel', 'lyra', 'orion', 'vega'], 'sorted by ship, then name');
});

test('thresholds are options', () => {
  const b = board({comments: [{body: '**From:** Lyra.', at: ago(2), number: 1}]}, {}, {staleHours: 1});
  assert.equal(b.agents.find(a => a.name === 'lyra').status, 'quiet');
  assert.equal(DEFAULTS.staleHours, 6);
});

test('claimer is the earliest agent: label; later claimers must release', () => {
  const b = board({issues: [issue(5, ['claimed', 'agent:vega', 'agent:lyra'], {agentEvents: [
    {event: 'labeled', label: 'agent:vega', at: ago(2)},
    {event: 'labeled', label: 'agent:lyra', at: ago(4)},
    {event: 'unlabeled', label: 'agent:lyra', at: ago(3.5)},
    {event: 'labeled', label: 'agent:lyra', at: ago(3)},
  ]})]});
  const c = b.claims[0];
  assert.equal(c.agent, 'lyra');
  assert.equal(c.since, ago(3));
  assert.deepEqual(c.others, ['vega']);
  assert.equal(flagsMatching(b, /web #5 claimed by Lyra first, also by Vega; Vega must release/).length, 1);
  assert.deepEqual(b.agents.find(a => a.name === 'lyra').claims.map(x => x.number), [5]);
});

test('a claim is in flight with a branch pushed since the claim, an open PR, or `review`', () => {
  const claim = (n, who, h) => issue(n, ['claimed', `agent:${who}`], {agentEvents: [{event: 'labeled', label: `agent:${who}`, at: ago(h)}]});
  const b = board({
    issues: [claim(1, 'lyra', 10), claim(2, 'vega', 10), claim(3, 'draco', 10), issue(4, ['claimed', 'agent:orion', 'review'],
      {agentEvents: [{event: 'labeled', label: 'agent:orion', at: ago(10)}]}), claim(6, 'rigel', 10)],
    branches: [{name: 'claude/lyra-one', committedAt: ago(8)}, {name: 'claude/rigel-old', committedAt: ago(20)}],
    prs: [{number: 50, url: 'u50', branch: 'feature/x', body: 'Closes #2', createdAt: ago(9)},
      {number: 51, url: 'u51', branch: 'claude/draco-y', body: '', createdAt: ago(9)}],
  });
  const by = n => b.claims.find(c => c.number === n);
  assert.equal(by(1).branch, true);
  assert.equal(by(1).inFlight, true);
  assert.equal(by(1).active, ago(8));
  assert.deepEqual(by(2).prs, ['u50']);
  assert.deepEqual(by(3).prs, ['u51']);
  assert.equal(by(4).inFlight, true);
  assert.equal(by(6).branch, false, 'a branch pushed before the claim does not count');
  assert.equal(by(6).inFlight, false);
  assert.deepEqual(flagsMatching(b, /^Claim /), ['Claim web #6 by Rigel: no activity for 10 h.']);
});

test('a comment by the claimer on the issue keeps the claim active', () => {
  const b = board({
    issues: [issue(1, ['claimed', 'agent:lyra'], {agentEvents: [{event: 'labeled', label: 'agent:lyra', at: ago(10)}]})],
    comments: [{body: '**From:** Lyra. Progress.', at: ago(2), number: 1}, {body: '**From:** Vega.', at: ago(1), number: 1}],
  });
  assert.equal(b.claims[0].active, ago(2));
  assert.equal(flagsMatching(b, /^Claim /).length, 0);
});

test('more than one claim being built is flagged', () => {
  const c = n => issue(n, ['claimed', 'agent:lyra'], {agentEvents: [{event: 'labeled', label: 'agent:lyra', at: ago(1)}]});
  const b = board({issues: [c(1), c(2), {...c(3), labels: ['claimed', 'agent:lyra', 'review']}]});
  assert.deepEqual(flagsMatching(b, /building on/), ['Lyra is building on 2 claims (at most one).']);
});

test('label problems: claimed without agent, unknown agent, agent without claimed', () => {
  const b = board({issues: [issue(1, ['claimed']), issue(2, ['claimed', 'agent:ghost']), issue(3, ['agent:lyra'])]});
  assert.ok(b.flags.includes('web #1 is labeled `claimed` but has no `agent:` label.'));
  assert.ok(b.flags.includes('web #2: `agent:ghost` is not on the roster.'));
  assert.ok(b.flags.includes('web #3 has `agent:lyra` but no `claimed`.'));
  assert.equal(b.claims.find(c => c.number === 1).since, ago(1), 'no agent label: since falls back to updatedAt');
});

test('queues: ready per ship against 3 per crew member; old proposed and unlabeled ready are flagged', () => {
  const b = board({issues: [
    issue(1, ['ready', 'ship:web']), issue(2, ['ready', 'ship:web', 'claimed', 'agent:lyra']), issue(3, ['ready', 'ship:web', 'blocked']),
    issue(4, ['ready', 'ship:api']), issue(5, ['ready', 'ship:api']), issue(6, ['ready', 'ship:api']),
    issue(7, ['proposed', 'ship:api'], {createdAt: ago(20)}), issue(8, ['proposed', 'ship:api'], {createdAt: ago(2)}),
    issue(9, ['ready']),
  ]});
  assert.deepEqual(b.queues, [
    {ship: 'Api', label: 'ship:api', ready: 3, needed: 3, proposed: 2, owner: 'Draco'},
    {ship: 'Web', label: 'ship:web', ready: 1, needed: 9, proposed: 0, owner: 'Orion'},
  ]);
  assert.ok(b.flags.includes('Queue low: Web has 1 `ready` (`ship:web`), needs 9 for one day; Orion fills it.'));
  assert.equal(flagsMatching(b, /Queue low: Api/).length, 0);
  assert.ok(b.flags.includes('1 `proposed` for Api waiting over 12 h (web #7); Draco promotes or closes them.'));
  assert.ok(b.flags.includes('1 `ready` issue(s) have no `ship:` label; no queue sees them.'));
});

test('PRs: owned by an agent branch, or ownerless; drafts are left out', () => {
  const b = board({prs: [
    {number: 1, title: 'a', url: 'u1', branch: 'claude/vega-a', body: 'Closes #4', createdAt: ago(3), author: 'bot'},
    {number: 2, title: 'b', url: 'u2', branch: 'feature/b', body: '', createdAt: ago(50), author: 'someone'},
    {number: 3, title: 'c', url: 'u3', branch: 'claude/vega-c', body: '', draft: true, createdAt: ago(1)},
  ]});
  assert.deepEqual(b.prs.map(p => [p.number, p.owner, p.age, p.closes]), [[1, 'vega', '3 h', [4]]]);
  assert.deepEqual(b.ownerless.map(p => [p.number, p.author, p.age, p.site]), [[2, 'someone', '2 d', 'web']]);
});

test('a silent lead is flagged with the most active crew member', () => {
  const b = board({comments: [{body: '**From:** Vega.', at: ago(1), number: 1}, {body: '**From:** Lyra.', at: ago(3), number: 1},
    {body: '**From:** Draco.', at: ago(1), number: 2}]});
  assert.deepEqual(flagsMatching(b, /^Lead /), ['Lead Orion (Web) silent never seen: most active on that ship is Vega.']);
});

test('snapshot problems become flags', () => {
  const b = board({}, {problems: ['other/repo could not be read (403).']});
  assert.ok(b.flags.includes('other/repo could not be read (403).'));
});

test('a mixed-case ship label in the roster still matches its issues', () => {
  const r = {...roster, labelOf: new Map([['Web', 'ship:Web'], ['Api', 'ship:api']])};
  const b = buildBoard(r, {repos: {[REPO]: {issues: [issue(1, ['ready', 'ship:web']), issue(2, ['proposed', 'Ship:Web'])]}}}, {now: NOW});
  const web = b.queues.find(q => q.ship === 'Web');
  assert.equal(web.label, 'ship:Web');
  assert.equal(web.ready, 1);
  assert.equal(web.proposed, 1);
});
