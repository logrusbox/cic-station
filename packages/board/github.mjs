/**
 * Read-only GitHub client: the only way the board talks to GitHub.
 *
 * - Only GET reaches the API. Any other method throws ReadOnlyError before a request is made.
 *   (Minting a GitHub App installation token is a POST to the App endpoint; it is internal and
 *   asks for read permissions only.)
 * - Auth: a plain read token ({token}) or a GitHub App ({app: {appId, privateKey, installations}}),
 *   where installations maps org -> installation id. One installation token per org, cached
 *   until shortly before it expires.
 * - Tokens live in memory only and never appear in errors.
 * - `fetch` and `sleep` are injectable so tests run without the network.
 */
import {createSign} from 'node:crypto';

export class ReadOnlyError extends Error {}
export class GitHubError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export const READ_PERMISSIONS = Object.freeze({metadata: 'read', contents: 'read', issues: 'read', pull_requests: 'read'});
const b64url = b => Buffer.from(b).toString('base64url');

/** A GitHub App JWT (RS256), valid 9 minutes, backdated 60 s for clock drift. */
export function appJwt(appId, privateKey, nowSec = Math.floor(Date.now() / 1000)) {
  const head = b64url(JSON.stringify({alg: 'RS256', typ: 'JWT'}));
  const body = b64url(JSON.stringify({iat: nowSec - 60, exp: nowSec + 540, iss: String(appId)}));
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

/** "/repos/Org/repo/..." -> "org"; anything else -> null. */
export function orgOf(path) {
  const m = /^\/?repos\/([^/]+)\//.exec(path);
  return m ? m[1].toLowerCase() : null;
}

export function createGitHub({auth, fetch = globalThis.fetch, api = 'https://api.github.com', maxPages = 10,
                              retries = 2, retryDelayMs = 3000, sleep = ms => new Promise(r => setTimeout(r, ms)),
                              now = () => Date.now(), userAgent = 'cic-station-board'} = {}) {
  if (!auth || (!auth.token && !auth.app)) throw new Error('auth needs a token or an app');
  const installs = new Map(Object.entries(auth.app?.installations || {}).map(([o, id]) => [o.toLowerCase(), String(id)]));
  const cache = new Map(); // org -> {token, expires}
  const secrets = new Set(auth.token ? [auth.token] : []);
  const scrub = s => [...secrets].reduce((t, x) => (x ? t.split(x).join('[token]') : t), String(s));
  const headers = token => ({Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': userAgent, ...(token ? {Authorization: `Bearer ${token}`} : {})});

  async function send(method, url, token, body) {
    let last;
    for (let attempt = 0; attempt <= retries; attempt++) {
      let res, text;
      try {
        res = await fetch(url, {method, headers: {...headers(token), ...(body ? {'Content-Type': 'application/json'} : {})},
          body: body ? JSON.stringify(body) : undefined});
        if (res.status >= 500 && attempt < retries) { await sleep(retryDelayMs); continue; }
        text = await res.text(); // a connection can drop mid-body: retried like a failed connect
      } catch (e) {
        last = new GitHubError(`${method} ${scrub(url)}: ${e?.name || 'Error'} ${scrub(e?.message || '')}`.trim(), 0);
        if (attempt < retries) { await sleep(retryDelayMs); continue; }
        throw last;
      }
      if (res.status < 200 || res.status >= 300) {
        let msg = text;
        try { msg = JSON.parse(text).message ?? text; } catch {}
        throw new GitHubError(`${method} ${scrub(url)} -> ${res.status} ${scrub(String(msg)).slice(0, 200)}`, res.status);
      }
      return text.trim() ? JSON.parse(text) : null;
    }
    throw last;
  }

  async function tokenFor(path) {
    if (auth.token) return auth.token;
    const org = orgOf(path) ?? auth.app.defaultOrg?.toLowerCase();
    const id = org && installs.get(org);
    if (!id) throw new GitHubError(`no installation for ${org ?? 'this path'}`, 0);
    const hit = cache.get(org);
    if (hit && hit.expires - now() > 5 * 60 * 1000) return hit.token;
    const jwt = appJwt(auth.app.appId, auth.app.privateKey, Math.floor(now() / 1000));
    secrets.add(jwt);
    const r = await send('POST', `${api}/app/installations/${id}/access_tokens`, jwt, {permissions: READ_PERMISSIONS});
    secrets.add(r.token);
    cache.set(org, {token: r.token, expires: Date.parse(r.expires_at) || now() + 50 * 60 * 1000});
    return r.token;
  }

  async function request(method, path) {
    if (String(method).toUpperCase() !== 'GET') throw new ReadOnlyError(`read-only client: ${method} refused`);
    return send('GET', api + path, await tokenFor(path));
  }

  const get = path => request('GET', path);

  /** All pages of a list endpoint, 100 per page, at most `max` pages. */
  async function pages(path, max = maxPages) {
    const out = [];
    const sep = path.includes('?') ? '&' : '?';
    for (let page = 1; page <= max; page++) {
      const b = (await get(`${path}${sep}per_page=100&page=${page}`)) || [];
      out.push(...b);
      if (b.length < 100) break;
    }
    return out;
  }

  return {request, get, pages};
}
