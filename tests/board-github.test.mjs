import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, createVerify} from 'node:crypto';
import {createGitHub, appJwt, orgOf, ReadOnlyError, GitHubError, READ_PERMISSIONS} from '../packages/board/github.mjs';

const TOKEN = 'test-token-value-1234';
const res = (status, body) => ({status, text: async () => (body === undefined ? '' : JSON.stringify(body))});
function fake(handler) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({url, ...init}); return handler(url, init, calls.length); };
  return {fetch, calls};
}
const opts = extra => ({retryDelayMs: 0, sleep: async () => {}, ...extra});

test('refuses every method but GET before any request', async () => {
  const f = fake(() => res(200, {}));
  const gh = createGitHub(opts({auth: {token: TOKEN}, fetch: f.fetch}));
  for (const m of ['POST', 'PATCH', 'PUT', 'DELETE', 'post']) await assert.rejects(gh.request(m, '/repos/a/b/issues'), ReadOnlyError);
  assert.equal(f.calls.length, 0);
  assert.equal(gh.write, undefined);
});

test('GET sends the token and the API headers', async () => {
  const f = fake(() => res(200, {ok: 1}));
  const gh = createGitHub(opts({auth: {token: TOKEN}, fetch: f.fetch, api: 'https://api.test'}));
  assert.deepEqual(await gh.get('/repos/a/b'), {ok: 1});
  assert.equal(f.calls[0].url, 'https://api.test/repos/a/b');
  assert.equal(f.calls[0].method, 'GET');
  assert.equal(f.calls[0].headers.Authorization, `Bearer ${TOKEN}`);
});

test('paginates 100 at a time and stops at a short page or the cap', async () => {
  const f = fake(url => {
    const page = Number(new URL(url).searchParams.get('page'));
    return res(200, Array.from({length: page < 3 ? 100 : 7}, (_, i) => page * 1000 + i));
  });
  const gh = createGitHub(opts({auth: {token: TOKEN}, fetch: f.fetch}));
  assert.equal((await gh.pages('/repos/a/b/issues?state=open')).length, 207);
  assert.match(f.calls[0].url, /\?state=open&per_page=100&page=1$/);
  f.calls.length = 0;
  assert.equal((await gh.pages('/repos/a/b/issues', 2)).length, 200);
  assert.equal(f.calls.length, 2);
});

test('retries 5xx and network errors, then gives up', async () => {
  let n = 0;
  const flaky = fake(() => (++n < 3 ? res(502, {message: 'bad gateway'}) : res(200, [1])));
  const gh = createGitHub(opts({auth: {token: TOKEN}, fetch: flaky.fetch}));
  assert.deepEqual(await gh.get('/repos/a/b'), [1]);
  assert.equal(flaky.calls.length, 3);
  const down = fake(() => res(503, {message: 'down'}));
  await assert.rejects(createGitHub(opts({auth: {token: TOKEN}, fetch: down.fetch})).get('/x'),
    e => e instanceof GitHubError && e.status === 503);
  assert.equal(down.calls.length, 3);
  const net = createGitHub(opts({auth: {token: TOKEN}, fetch: async () => { throw new TypeError(`boom ${TOKEN}`); }}));
  await assert.rejects(net.get('/x'), e => e instanceof GitHubError && !e.message.includes(TOKEN));
});

test('4xx is a clear error with no retry and no token in it', async () => {
  const f = fake(() => res(404, {message: `Not Found ${TOKEN}`}));
  const gh = createGitHub(opts({auth: {token: TOKEN}, fetch: f.fetch}));
  await assert.rejects(gh.get('/repos/a/b'), e => {
    assert.ok(e instanceof GitHubError);
    assert.equal(e.status, 404);
    assert.match(e.message, /GET .*\/repos\/a\/b -> 404/);
    assert.ok(!e.message.includes(TOKEN));
    return true;
  });
  assert.equal(f.calls.length, 1);
});

test('orgOf reads the org from a repo path', () => {
  assert.equal(orgOf('/repos/Acme/web/issues'), 'acme');
  assert.equal(orgOf('/user'), null);
});

const {privateKey, publicKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
const pem = privateKey.export({type: 'pkcs1', format: 'pem'});

test('app JWT is RS256, backdated and short-lived', () => {
  const jwt = appJwt(42, pem, 1_000_000);
  const [h, b, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), {alg: 'RS256', typ: 'JWT'});
  assert.deepEqual(JSON.parse(Buffer.from(b, 'base64url')), {iat: 999_940, exp: 1_000_540, iss: '42'});
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(s, 'base64url')));
});

test('app auth: one read-only installation token per org, cached until near expiry', async () => {
  let t = Date.parse('2026-01-01T00:00:00Z');
  let minted = 0;
  const f = fake((url, init) => {
    if (url.includes('/access_tokens')) {
      minted++;
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(init.body), {permissions: READ_PERMISSIONS});
      return res(201, {token: `inst-${url.split('/')[5]}-${minted}`, expires_at: new Date(t + 3600e3).toISOString()});
    }
    return res(200, {auth: init.headers.Authorization});
  });
  const gh = createGitHub(opts({fetch: f.fetch, now: () => t,
    auth: {app: {appId: 7, privateKey: pem, installations: {Acme: 11, other: 22}}}}));
  assert.deepEqual(await gh.get('/repos/acme/web'), {auth: 'Bearer inst-11-1'});
  assert.deepEqual(await gh.get('/repos/ACME/api'), {auth: 'Bearer inst-11-1'});
  assert.deepEqual(await gh.get('/repos/other/x'), {auth: 'Bearer inst-22-2'});
  t += 56 * 60e3; // within 5 min of expiry: mint again
  assert.deepEqual(await gh.get('/repos/acme/web'), {auth: 'Bearer inst-11-3'});
  await assert.rejects(gh.get('/repos/nobody/x'), /no installation for nobody/);
});

test('an installation token never leaks into errors', async () => {
  const f = fake(url => url.includes('/access_tokens')
    ? res(201, {token: 'inst-secret-xyz', expires_at: '2999-01-01T00:00:00Z'})
    : res(403, {message: 'denied inst-secret-xyz'}));
  const gh = createGitHub(opts({fetch: f.fetch, auth: {app: {appId: 7, privateKey: pem, installations: {a: 1}}}}));
  await assert.rejects(gh.get('/repos/a/b'), e => !e.message.includes('inst-secret-xyz') && e.message.includes('[token]'));
});

test('needs a token or an app', () => {
  assert.throws(() => createGitHub({}), /auth needs a token or an app/);
});

test('a connection dropped while reading the body is retried and normalized', async () => {
  let n = 0;
  const f = fake(() => (++n < 2
    ? {status: 200, text: async () => { throw new TypeError('terminated'); }}
    : res(200, [1])));
  assert.deepEqual(await createGitHub(opts({auth: {token: TOKEN}, fetch: f.fetch})).get('/x'), [1]);
  assert.equal(f.calls.length, 2);
  const dead = fake(() => ({status: 200, text: async () => { throw new TypeError(`terminated ${TOKEN}`); }}));
  await assert.rejects(createGitHub(opts({auth: {token: TOKEN}, fetch: dead.fetch})).get('/x'),
    e => e instanceof GitHubError && /terminated/.test(e.message) && !e.message.includes(TOKEN));
  assert.equal(dead.calls.length, 3);
});

test('a token across the 200-character cut is redacted before truncation', async () => {
  const f = fake(() => res(422, {message: 'x'.repeat(190) + TOKEN}));
  await assert.rejects(createGitHub(opts({auth: {token: TOKEN}, fetch: f.fetch})).get('/x'),
    e => !e.message.includes('test-token') && e.message.endsWith('[token]'));
});
