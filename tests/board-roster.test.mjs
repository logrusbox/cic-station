import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadRoster, activeSites, shortNames, defaultLabel, RosterError} from '../packages/board/roster.mjs';

const example = JSON.parse(readFileSync(new URL('../examples/roster.example.json', import.meta.url)));

test('example roster: agents, ships, leads, labels and sites', () => {
  const r = loadRoster(example);
  assert.deepEqual(r.agents, ['altair', 'draco', 'lyra', 'mira', 'orion', 'primary', 'rigel', 'sirius', 'vega']);
  assert.equal(r.shipOf.get('orion'), 'Web');
  assert.equal(r.shipOf.get('vega'), 'Web');
  assert.equal(r.shipOf.get('rigel'), 'Review');
  assert.equal(r.shipOf.get('mira'), 'released');
  assert.equal(r.shipOf.has('primary'), false);
  assert.ok(r.coordinators.has('primary'));
  assert.equal(r.leadOf.get('Api'), 'draco');
  assert.equal(r.labelOf.get('Web'), 'ship:web');
  assert.equal(r.labelOf.get('Api'), 'ship:api');
  assert.deepEqual(r.sites, ['acme/acme-web', 'acme/acme-api', 'acme/ops']);
});

test('names are lower-cased and a lead keeps the ship they lead', () => {
  const r = loadRoster({ships: [{name: 'A', lead: 'Kim', builders: ['Lee']}, {name: 'B', lead: 'LEE', builders: ['kim']}]});
  assert.equal(r.shipOf.get('kim'), 'A');
  assert.equal(r.shipOf.get('lee'), 'B');
});

test('a reviewer or released agent who is also crew keeps the crew ship', () => {
  const r = loadRoster({ships: [{name: 'A', lead: 'kim'}], reviewers: ['kim'], released: ['kim']});
  assert.equal(r.shipOf.get('kim'), 'A');
});

test('default label is ship:<first word>', () => {
  assert.equal(defaultLabel('Deep Space'), 'ship:deep');
  assert.equal(loadRoster({ships: [{name: 'Deep Space'}]}).labelOf.get('Deep Space'), 'ship:deep');
});

test('active sites: active contracts only, trimmed, valid shapes, no duplicates', () => {
  const sites = activeSites({contracts: [
    {status: 'Active', sites: [' a/x ', '/a/y/', 'bad', 'a/x', 'a/b/c']},
    {status: 'opening', sites: ['z/z']},
    {status: 'active', sites: ['b/x']},
    {sites: ['c/x']},
  ]});
  assert.deepEqual(sites, ['a/x', 'a/y', 'b/x']);
});

test('active sites are deduplicated case-insensitively, keeping the first spelling', () => {
  assert.deepEqual(activeSites({contracts: [{status: 'active', sites: ['Acme/Web', 'acme/web', 'ACME/WEB', 'acme/api']}]}),
    ['Acme/Web', 'acme/api']);
});

test('short names drop the org prefix and fall back to owner/repo when ambiguous', () => {
  const m = shortNames(['acme/acme-web', 'acme/ops', 'other/ops', 'acme/acme-']);
  assert.equal(m.get('acme/acme-web'), 'web');
  assert.equal(m.get('acme/ops'), 'acme/ops');
  assert.equal(m.get('other/ops'), 'other/ops');
  assert.equal(m.get('acme/acme-'), 'acme-');
});

test('malformed rosters fail with a clear error', () => {
  for (const [bad, msg] of [
    [null, /roster must be an object/],
    [[], /roster must be an object/],
    [{ships: {}}, /ships must be a list/],
    [{ships: [{}]}, /ships\[0\]\.name/],
    [{ships: [{name: 'A'}, {name: 'A'}]}, /duplicate ship A/],
    [{ships: [{name: 'A', label: 'web'}]}, /must start with "ship:"/],
    [{ships: [{name: 'A', builders: [3]}]}, /builders must be a non-empty string/],
    [{reviewers: 'x'}, /reviewers must be a list/],
    [{contracts: [null]}, /contracts\[0\] must be an object/],
  ]) assert.throws(() => loadRoster(bad), err => err instanceof RosterError && msg.test(err.message));
});
