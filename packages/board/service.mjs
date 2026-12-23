/**
 * Board service: refreshes the board on a timer and serves it.
 *
 *   GET /            one HTML page (agents, queues, PRs, flags), readable on a phone
 *   GET /board.json  the board, plus when it was built and the last refresh error
 *   GET /healthz     200 while the last good board is fresh, else 503
 *
 * Read-only: it reads a roster and GitHub and writes nothing anywhere. Anything but GET/HEAD
 * gets 405. The last good board keeps being served when a refresh fails.
 */
import {createServer as httpServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {loadRoster, shortNames} from './roster.mjs';
import {buildBoard, DEFAULTS} from './board.mjs';
import {createCollector} from './collect.mjs';
import {createGitHub} from './github.mjs';

// ------------------------------------------------------------------ config
const num = (v, d, name) => {
  if (v === undefined || v === '') return d;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
  return n;
};

/** "org=123,other=456" (commas or spaces) -> {org: "123", other: "456"} */
export function parseInstallations(text) {
  const out = {};
  for (const part of String(text || '').split(/[,\s]+/).filter(Boolean)) {
    const [org, id, extra] = part.split('=');
    if (!org || !/^\d+$/.test(id || '') || extra !== undefined) throw new Error(`CIC_APP_INSTALLATIONS: bad entry ${JSON.stringify(part)} (want org=123)`);
    out[org] = id;
  }
  return out;
}

/** Environment -> config. Secrets are read from files named here, never from the environment value itself. */
export function loadConfig(env = process.env) {
  const cfg = {
    host: env.CIC_HOST || '127.0.0.1',
    port: num(env.CIC_PORT, 8080, 'CIC_PORT'),
    refreshMinutes: num(env.CIC_REFRESH_MINUTES, 15, 'CIC_REFRESH_MINUTES'),
    rosterFile: env.CIC_ROSTER_FILE || null,
    rosterRepo: env.CIC_ROSTER_REPO || null,
    rosterPath: env.CIC_ROSTER_PATH || 'roster.json',
    tokenFile: env.CIC_GITHUB_TOKEN_FILE || null,
    app: null,
    options: {
      staleHours: num(env.CIC_STALE_HOURS, DEFAULTS.staleHours, 'CIC_STALE_HOURS'),
      reserveHours: num(env.CIC_RESERVE_HOURS, DEFAULTS.reserveHours, 'CIC_RESERVE_HOURS'),
      queuePerAgent: num(env.CIC_QUEUE_PER_AGENT, DEFAULTS.queuePerAgent, 'CIC_QUEUE_PER_AGENT'),
      proposedHours: num(env.CIC_PROPOSED_HOURS, DEFAULTS.proposedHours, 'CIC_PROPOSED_HOURS'),
    },
  };
  if (env.CIC_APP_ID) {
    if (!env.CIC_APP_KEY_FILE) throw new Error('CIC_APP_ID needs CIC_APP_KEY_FILE');
    cfg.app = {appId: env.CIC_APP_ID, keyFile: env.CIC_APP_KEY_FILE, installations: parseInstallations(env.CIC_APP_INSTALLATIONS)};
  }
  if (!cfg.app && !cfg.tokenFile) throw new Error('set CIC_GITHUB_TOKEN_FILE, or CIC_APP_ID with CIC_APP_KEY_FILE and CIC_APP_INSTALLATIONS');
  if (!cfg.rosterFile && !cfg.rosterRepo) throw new Error('set CIC_ROSTER_FILE or CIC_ROSTER_REPO');
  if (cfg.rosterRepo && !/^[\w.-]+\/[\w.-]+$/.test(cfg.rosterRepo)) throw new Error('CIC_ROSTER_REPO must be owner/repo');
  return cfg;
}

// ------------------------------------------------------------------ service
export function createBoardService({readRoster, collector, options = {}, refreshMs = 15 * 60e3, now = () => Date.now(),
                                    setTimer = setInterval, clearTimer = clearInterval} = {}) {
  let board = null, builtAt = null, lastError = null, lastErrorAt = null, running = null, timer = null;

  async function refreshOnce() {
    try {
      const roster = loadRoster(await readRoster());
      const snapshot = await collector.collect(roster.sites);
      board = buildBoard(roster, snapshot, {now: now(), short: shortNames(roster.sites), ...options});
      builtAt = now();
      lastError = null;
    } catch (e) {
      lastError = `${e?.constructor?.name || e?.name || 'Error'}: ${String(e?.message || e).slice(0, 300)}`;
      lastErrorAt = now();
    }
  }

  /** One refresh at a time; a call during a refresh waits for that one. Never throws. */
  function refresh() {
    if (!running) running = refreshOnce().finally(() => { running = null; });
    return running;
  }

  function state() {
    return {board, builtAt: builtAt && new Date(builtAt).toISOString(),
      ageMinutes: builtAt === null ? null : Math.floor((now() - builtAt) / 60e3),
      lastError, lastErrorAt: lastErrorAt && new Date(lastErrorAt).toISOString(),
      healthy: builtAt !== null && now() - builtAt < 3 * refreshMs};
  }

  return {
    refresh, state,
    start() { if (!timer) { refresh(); timer = setTimer(refresh, refreshMs); timer.unref?.(); } },
    stop() { if (timer) { clearTimer(timer); timer = null; } },
  };
}

// ------------------------------------------------------------------ page
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const link = (url, text) => (/^https?:\/\//.test(url || '') ? `<a href="${esc(url)}">${esc(text)}</a>` : esc(text));
const md = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const table = (head, rows) => rows.length
  ? `<div class="t"><table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : '<p class="none">None.</p>';

export function renderPage(st) {
  const b = st.board;
  const status = st.lastError
    ? `<p class="err">Last refresh failed ${esc(st.lastErrorAt)}: ${esc(st.lastError)}${b ? ' Showing the last good board.' : ''}</p>` : '';
  const body = !b ? '<p>No board yet: the first refresh has not finished.</p>' : `
<p class="meta">Built ${esc(b.at)} (${esc(st.ageMinutes)} min ago).</p>
<h2>Flags (${b.flags.length})</h2>${b.flags.length ? `<ul>${b.flags.map(f => `<li>${md(f)}</li>`).join('')}</ul>` : '<p class="none">None.</p>'}
<h2>Agents</h2>${table(['Agent', 'Ship', 'Status', 'Last activity', 'Where', 'Claims'], b.agents.map(a => [
    esc(a.name) + (a.lead ? ' <small>(lead)</small>' : ''), esc(a.ship), `<span class="s-${esc(a.status)}">${esc(a.status)}</span>`,
    esc(a.age), esc(a.where ?? '-'), a.claims.map(c => link(c.url, `${c.site} #${c.number}`) + (c.pr ? ' (PR)' : '')).join(', ') || '-']))}
<h2>Queues</h2>${table(['Ship', 'Label', 'Ready', 'Needed', 'Proposed', 'Fills it'], b.queues.map(q => [
    esc(q.ship), `<code>${esc(q.label)}</code>`, q.ready < q.needed ? `<b class="low">${q.ready}</b>` : esc(q.ready), esc(q.needed), esc(q.proposed), esc(q.owner)]))}
<h2>Open PRs</h2>${table(['PR', 'Title', 'Agent', 'Closes', 'Age'], b.prs.map(p => [
    link(p.url, `${p.site} #${p.number}`), esc(p.title), esc(p.owner), esc(p.closes.map(n => `#${n}`).join(', ') || '-'), esc(p.age)]))}
<h2>PRs with no agent owner</h2>${table(['PR', 'Branch', 'Opened by', 'Age'], b.ownerless.map(p => [
    link(p.url, `${p.site} #${p.number}`), `<code>${esc(p.branch)}</code>`, esc(p.author ?? '?'), esc(p.age)]))}`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CIC Station board</title>
<style>
body{font:15px/1.45 system-ui,sans-serif;margin:0 auto;max-width:72rem;padding:1rem;color:#1b1f24;background:#fff}
h1{font-size:1.3rem;margin:.2rem 0}h2{font-size:1.05rem;margin:1.4rem 0 .4rem}
.t{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.3rem .5rem;border-bottom:1px solid #d8dee4;vertical-align:top}
th{font-weight:600;background:#f6f8fa}code{font-size:.9em;background:#f6f8fa;padding:0 .2em;border-radius:3px}
.meta,.none{color:#57606a}.err{background:#fff1f0;border:1px solid #f5c2c0;padding:.5rem;border-radius:4px}
.s-active{color:#1a7f37}.s-quiet{color:#9a6700}.s-reserve{color:#57606a}.low{color:#cf222e}
@media (prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}th,code{background:#161b22}th,td{border-color:#30363d}.err{background:#2d1214;border-color:#6e2b2f}}
</style></head><body><h1>CIC Station board</h1><p class="meta">Read-only. Refreshed on a timer.</p>${status}${body}</body></html>\n`;
}

// ------------------------------------------------------------------ HTTP
export function createServer(service) {
  return httpServer((req, res) => {
    const send = (code, type, body) => {
      res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"});
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return send(405, 'text/plain; charset=utf-8', 'read-only\n');
    }
    let path;
    try { path = new URL(req.url, 'http://x').pathname; } catch {
      return send(400, 'text/plain; charset=utf-8', 'bad request\n');
    }
    const st = service.state();
    if (path === '/') return send(200, 'text/html; charset=utf-8', renderPage(st));
    if (path === '/board.json') return send(200, 'application/json', JSON.stringify(st, null, 1) + '\n');
    if (path === '/healthz') return send(st.healthy ? 200 : 503, 'application/json',
      JSON.stringify({healthy: st.healthy, builtAt: st.builtAt, lastError: st.lastError}) + '\n');
    return send(404, 'text/plain; charset=utf-8', 'not found\n');
  });
}

// ------------------------------------------------------------------ wiring
export async function startFromConfig(cfg, {fetch} = {}) {
  const auth = cfg.app
    ? {app: {appId: cfg.app.appId, privateKey: await readFile(cfg.app.keyFile, 'utf8'), installations: cfg.app.installations}}
    : {token: (await readFile(cfg.tokenFile, 'utf8')).trim()};
  const github = createGitHub({auth, ...(fetch ? {fetch} : {})});
  const readRoster = cfg.rosterFile
    ? async () => JSON.parse(await readFile(cfg.rosterFile, 'utf8'))
    : async () => {
      const c = await github.get(`/repos/${cfg.rosterRepo}/contents/${cfg.rosterPath}`);
      return JSON.parse(Buffer.from(c.content, 'base64').toString('utf8'));
    };
  const refreshMs = cfg.refreshMinutes * 60e3;
  const service = createBoardService({readRoster, collector: createCollector({github}), options: cfg.options, refreshMs});
  const server = createServer(service);
  await new Promise((resolve, reject) => server.once('error', reject).listen(cfg.port, cfg.host, resolve));
  service.start();
  return {service, server};
}
