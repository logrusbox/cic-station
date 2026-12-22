/**
 * Collector: reads every active site through the read-only client into the snapshot that the
 * board model reads (see the shape in board.mjs).
 *
 * A site that cannot be read is left out and named in `problems`, so the board flags it
 * instead of failing. Branch head commit times are cached by SHA across runs.
 */
const CLAIM_LABELS = l => l === 'claimed' || l.startsWith('agent:');
const numberFrom = url => { const m = /\/(?:issues|pulls)\/(\d+)$/.exec(url || ''); return m ? Number(m[1]) : null; };

export function createCollector({github, windowHours = 48, eventPages = 3, now = () => Date.now()} = {}) {
  if (!github?.get || !github?.pages) throw new Error('collector needs a read-only GitHub client');
  const commitTime = new Map(); // sha -> ISO time

  async function branches(site, live) {
    const out = [];
    for (const b of await github.pages(`/repos/${site}/branches`)) {
      if (!b.name?.startsWith('claude/')) continue;
      const sha = b.commit?.sha;
      if (!sha) continue;
      live.add(sha);
      if (!commitTime.has(sha)) {
        const c = await github.get(`/repos/${site}/commits/${sha}`);
        commitTime.set(sha, c?.commit?.committer?.date ?? null);
      }
      out.push({name: b.name, committedAt: commitTime.get(sha)});
    }
    return out;
  }

  async function comments(site, since) {
    const out = [];
    for (const path of [`/repos/${site}/issues/comments?since=${since}&sort=updated`,
                        `/repos/${site}/pulls/comments?since=${since}&sort=updated`]) {
      for (const c of await github.pages(path))
        out.push({body: c.body ?? '', at: c.updated_at ?? c.created_at ?? null,
          number: numberFrom(c.issue_url ?? c.pull_request_url)});
    }
    return out;
  }

  async function reviews(site) {
    // the repo event feed is best effort: GitHub keeps only recent events
    return (await github.pages(`/repos/${site}/events`, eventPages))
      .filter(e => e.type === 'PullRequestReviewEvent')
      .map(e => ({body: e.payload?.review?.body ?? '', at: e.payload?.review?.submitted_at ?? e.created_at ?? null,
        number: e.payload?.pull_request?.number ?? null}));
  }

  async function issues(site, problems) {
    const out = [];
    for (const i of await github.pages(`/repos/${site}/issues?state=open`)) {
      if (i.pull_request) continue;
      const labels = (i.labels || []).map(l => (typeof l === 'string' ? l : l.name || '').toLowerCase());
      let agentEvents = [];
      if (labels.some(CLAIM_LABELS)) {
        try {
          agentEvents = (await github.pages(`/repos/${site}/issues/${i.number}/events`))
            .filter(e => (e.event === 'labeled' || e.event === 'unlabeled') && (e.label?.name || '').toLowerCase().startsWith('agent:'))
            .map(e => ({event: e.event, label: e.label.name, at: e.created_at}));
        } catch (e) {
          problems.push(`${site} #${i.number}: label events unreadable (${e.status ?? 'error'}); claim time falls back to the last update.`);
        }
      }
      out.push({number: i.number, title: i.title, url: i.html_url, labels,
        createdAt: i.created_at, updatedAt: i.updated_at, agentEvents});
    }
    return out;
  }

  async function prs(site) {
    return (await github.pages(`/repos/${site}/pulls?state=open`)).map(p => ({
      number: p.number, title: p.title, url: p.html_url, branch: p.head?.ref ?? '', body: p.body ?? '',
      draft: Boolean(p.draft), author: p.user?.login ?? null, createdAt: p.created_at}));
  }

  /** -> {at, problems, repos: {site: {branches, comments, reviews, issues, prs}}} */
  async function collect(sites) {
    const at = now();
    const since = new Date(at - windowHours * 3600e3).toISOString();
    const problems = [], repos = {}, live = new Set();
    for (const site of sites) {
      try {
        const local = [];
        const r = {branches: await branches(site, live), comments: await comments(site, since),
          reviews: await reviews(site), issues: await issues(site, local), prs: await prs(site)};
        repos[site] = r;
        problems.push(...local);
      } catch (e) {
        problems.push(`${site} not read (${e.status ? `GitHub ${e.status}` : e.name || 'error'}); it is left off this board.`);
      }
    }
    for (const sha of commitTime.keys()) if (!live.has(sha)) commitTime.delete(sha);
    return {at: new Date(at).toISOString(), problems, repos};
  }

  return {collect};
}
