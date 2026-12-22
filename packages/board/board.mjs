/**
 * Board model: a pure function from (roster, snapshot, now) to the board.
 *
 * roster:   {agents, coordinators, shipOf, leadOf, labelOf} as returned by loadRoster (Q2).
 * snapshot: what the collector (Q5) reads from GitHub:
 *   {problems: [string], repos: {"owner/repo": {
 *     branches: [{name, committedAt}],                      // claude/* branch heads
 *     comments: [{body, at, number}],                       // issue and PR comments (number may be null)
 *     reviews:  [{body, at, number}],                       // PR reviews
 *     issues:   [{number, title, url, labels: [name], createdAt, updatedAt,
 *                 agentEvents: [{event: 'labeled'|'unlabeled', label, at}]}],  // open issues, no PRs
 *     prs:      [{number, title, url, branch, body, draft, author, createdAt}],
 *   }}}
 * Times are ISO strings. Nothing here reads the clock or the network.
 */
export const DEFAULTS = Object.freeze({staleHours: 6, reserveHours: 24, queuePerAgent: 3, proposedHours: 12});

const FROM_RE = /\*\*From:\*\*\s*([A-Za-z][\w-]*)/g;
const CLOSES_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi;
const AGENT = 'agent:';
const HOUR = 3600e3;

const t = v => { const d = v ? Date.parse(v) : NaN; return Number.isNaN(d) ? null : d; };
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const maxT = (...xs) => xs.filter(x => x !== null && x !== undefined).reduce((a, b) => Math.max(a, b), -Infinity);
const lower = xs => new Set((xs || []).map(x => String(x).toLowerCase()));

/** Human age: "12 min", "5 h", "3 d", or "never seen". */
export function age(at, now) {
  if (at === null || at === undefined) return 'never seen';
  const m = Math.floor((now - at) / 60e3);
  if (m < 60) return `${Math.max(m, 0)} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h`;
  return `${Math.floor(m / 1440)} d`;
}

/** "claude/<agent>-topic" or "claude/<agent>" -> agent, longest roster name first; else null. */
export function agentOfBranch(branch, agents) {
  if (!branch || !branch.startsWith('claude/')) return null;
  const rest = branch.slice('claude/'.length).toLowerCase();
  for (const a of [...agents].sort((x, y) => y.length - x.length))
    if (rest === a || rest.startsWith(a + '-')) return a;
  return null;
}

export function closesOf(body) {
  return new Set([...String(body || '').matchAll(CLOSES_RE)].map(m => Number(m[1])));
}

export function signers(body) {
  return new Set([...String(body || '').matchAll(FROM_RE)].map(m => m[1].toLowerCase()));
}

export function buildBoard(roster, snapshot, {now, short = s => s, ...options} = {}) {
  const o = {...DEFAULTS, ...options};
  const nowT = typeof now === 'number' ? now : t(now);
  if (nowT === null) throw new Error('buildBoard needs now');
  const name = typeof short === 'function' ? short : s => short.get?.(s) ?? short[s] ?? s;
  const agents = roster.agents, agentSet = new Set(agents);
  const repos = snapshot.repos || {};
  const hoursSince = at => (nowT - at) / HOUR;

  // ---- activity
  const last = new Map();      // agent -> {at, where}
  const onIssue = new Map();   // `${agent} ${repo}#${n}` -> latest comment time
  const branchAt = new Map();  // `${agent} ${repo}` -> latest claude/<agent>-* head time
  const seen = (a, at, where) => {
    if (!agentSet.has(a) || at === null) return;
    if (!last.has(a) || at > last.get(a).at) last.set(a, {at, where});
  };
  for (const [repo, r] of Object.entries(repos)) {
    for (const b of r.branches || []) {
      const a = agentOfBranch(b.name, agents), at = t(b.committedAt);
      if (!a || at === null) continue;
      seen(a, at, `push ${name(repo)} ${b.name}`);
      const k = `${a} ${repo}`;
      branchAt.set(k, Math.max(branchAt.get(k) ?? -Infinity, at));
    }
    for (const c of r.comments || []) {
      const at = t(c.at);
      for (const a of signers(c.body)) {
        seen(a, at, c.number ? `comment ${name(repo)} #${c.number}` : `comment ${name(repo)}`);
        if (c.number && at !== null) {
          const k = `${a} ${repo}#${c.number}`;
          onIssue.set(k, Math.max(onIssue.get(k) ?? -Infinity, at));
        }
      }
    }
    for (const rv of r.reviews || []) {
      for (const a of signers(rv.body)) seen(a, t(rv.at), `review ${name(repo)} #${rv.number}`);
    }
  }

  // ---- claims
  const claims = [];
  for (const [repo, r] of Object.entries(repos)) {
    for (const iss of r.issues || []) {
      const labels = lower(iss.labels);
      const tagged = [...labels].filter(l => l.startsWith(AGENT)).map(l => l.slice(AGENT.length));
      if (!labels.has('claimed') && !tagged.length) continue;
      const added = new Map();
      for (const e of iss.agentEvents || []) {
        const l = String(e.label || '').toLowerCase();
        if (!l.startsWith(AGENT)) continue;
        const who = l.slice(AGENT.length);
        if (e.event === 'labeled') added.set(who, t(e.at));
        else if (e.event === 'unlabeled') added.delete(who);
      }
      const upd = t(iss.updatedAt);
      const order = tagged.map(a => ({a, at: added.get(a) ?? upd})).sort((x, y) => (x.at ?? nowT) - (y.at ?? nowT));
      const agent = order.length ? order[0].a : '?';
      const since = order.length ? order[0].at : upd;
      const prs = (r.prs || []).filter(p => agentOfBranch(p.branch, agents) === agent || closesOf(p.body).has(iss.number));
      const bt = branchAt.get(`${agent} ${repo}`);
      const branch = bt !== undefined && since !== null && bt >= since;
      const active = maxT(since, branch ? bt : null, onIssue.get(`${agent} ${repo}#${iss.number}`));
      claims.push({repo, number: iss.number, title: iss.title, url: iss.url, agent, since,
        others: order.slice(1), unknownAgent: order.length > 0 && !agentSet.has(agent),
        claimedLabel: labels.has('claimed'), review: labels.has('review'),
        prs: prs.map(p => p.url), branch, active: active === -Infinity ? null : active});
    }
  }
  const inFlight = c => c.branch || c.prs.length > 0 || c.review;

  // ---- agent table
  const claimsBy = new Map();
  for (const c of claims) claimsBy.set(c.agent, [...(claimsBy.get(c.agent) || []), c]);
  const table = agents.filter(a => !roster.coordinators.has(a))
    .sort((x, y) => (roster.shipOf.get(x) ?? '~').localeCompare(roster.shipOf.get(y) ?? '~') || x.localeCompare(y))
    .map(a => {
      const l = last.get(a), h = l ? hoursSince(l.at) : Infinity;
      const ship = roster.shipOf.get(a) ?? '';
      return {name: a, ship, lead: roster.leadOf.get(ship) === a,
        status: h >= o.reserveHours ? 'reserve' : h >= o.staleHours ? 'quiet' : 'active',
        lastAt: l ? new Date(l.at).toISOString() : null, age: age(l?.at, nowT), where: l?.where ?? null,
        claims: (claimsBy.get(a) || []).map(c => ({repo: c.repo, site: name(c.repo), number: c.number, url: c.url, pr: c.prs.length > 0}))};
    });

  const flags = [];

  // ---- queues (RULES 1b)
  const q = new Map();
  for (const [repo, r] of Object.entries(repos)) {
    for (const iss of r.issues || []) {
      const labels = lower(iss.labels);
      const ship = [...labels].filter(l => l.startsWith('ship:')).sort()[0] ?? 'ship:none';
      const e = q.get(ship) ?? {ready: 0, proposed: []};
      if (labels.has('ready') && !labels.has('claimed') && !labels.has('blocked')) e.ready++;
      if (labels.has('proposed')) e.proposed.push({repo, number: iss.number, hours: t(iss.createdAt) === null ? 0 : hoursSince(t(iss.createdAt))});
      q.set(ship, e);
    }
  }
  const queues = [...roster.labelOf.keys()].sort().map(ship => {
    const label = roster.labelOf.get(ship);
    const crew = [...roster.shipOf].filter(([, s]) => s === ship).length;
    const e = q.get(label.toLowerCase()) ?? {ready: 0, proposed: []}; // issue labels are compared lower-case
    const needed = o.queuePerAgent * Math.max(crew, 1);
    const owner = cap(roster.leadOf.get(ship) ?? 'nobody');
    if (e.ready < needed) flags.push(`Queue low: ${ship} has ${e.ready} \`ready\` (\`${label}\`), needs ${needed} for one day; ${owner} fills it.`);
    const old = e.proposed.filter(p => p.hours >= o.proposedHours).sort((x, y) => y.hours - x.hours);
    if (old.length) flags.push(`${old.length} \`proposed\` for ${ship} waiting over ${o.proposedHours} h (${old.slice(0, 5).map(p => `${name(p.repo)} #${p.number}`).join(', ')}); ${owner} promotes or closes them.`);
    return {ship, label, ready: e.ready, needed, proposed: e.proposed.length, owner};
  });
  if (q.get('ship:none')?.ready) flags.push(`${q.get('ship:none').ready} \`ready\` issue(s) have no \`ship:\` label; no queue sees them.`);

  // ---- PRs
  const prs = [], ownerless = [];
  for (const [repo, r] of Object.entries(repos)) {
    for (const p of r.prs || []) {
      if (p.draft) continue;
      const owner = agentOfBranch(p.branch, agents);
      const row = {repo, site: name(repo), number: p.number, title: p.title, url: p.url, branch: p.branch,
        owner, author: p.author ?? null, age: age(t(p.createdAt), nowT), closes: [...closesOf(p.body)]};
      (owner ? prs : ownerless).push(row);
    }
  }

  // ---- flags
  for (const [ship, lead] of [...roster.leadOf].sort()) {
    const l = last.get(lead);
    if (!l || hoursSince(l.at) >= o.staleHours) {
      const crew = [...roster.shipOf].filter(([a, s]) => s === ship && a !== lead && last.has(a))
        .sort((x, y) => last.get(y[0]).at - last.get(x[0]).at);
      flags.push(`Lead ${cap(lead)} (${ship}) silent ${age(l?.at, nowT)}: most active on that ship is ${crew.length ? cap(crew[0][0]) : 'nobody active'}.`);
    }
  }
  const ref = c => `${name(c.repo)} #${c.number}`;
  for (const c of claims) {
    if (c.agent !== '?' && !inFlight(c) && c.active !== null && hoursSince(c.active) >= o.staleHours)
      flags.push(`Claim ${ref(c)} by ${cap(c.agent)}: no activity for ${age(c.active, nowT)}.`);
  }
  for (const [a, cs] of [...claimsBy].sort()) {
    const building = cs.filter(c => !(c.prs.length || c.review));
    if (a !== '?' && building.length > 1) flags.push(`${cap(a)} is building on ${building.length} claims (at most one).`);
  }
  for (const c of claims) {
    for (const x of c.others) flags.push(`${ref(c)} claimed by ${cap(c.agent)} first, also by ${cap(x.a)}; ${cap(x.a)} must release.`);
    if (c.agent === '?') flags.push(`${ref(c)} is labeled \`claimed\` but has no \`agent:\` label.`);
    else if (c.unknownAgent) flags.push(`${ref(c)}: \`agent:${c.agent}\` is not on the roster.`);
    else if (!c.claimedLabel) flags.push(`${ref(c)} has \`agent:${c.agent}\` but no \`claimed\`.`);
  }
  flags.push(...(snapshot.problems || []));

  return {at: new Date(nowT).toISOString(), agents: table, queues, prs, ownerless,
    claims: claims.map(c => ({...c, since: c.since === null ? null : new Date(c.since).toISOString(),
      active: c.active === null ? null : new Date(c.active).toISOString(), others: c.others.map(x => x.a), inFlight: inFlight(c)})),
    flags};
}
