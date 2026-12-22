/**
 * Roster loader: turns a roster object (parsed roster JSON) into what the board needs.
 * Pure: no I/O. The service reads the file or fetches it and passes the parsed object.
 */
export class RosterError extends Error {}

const SITE = /^[\w.-]+\/[\w.-]+$/;
const lower = x => String(x).trim().toLowerCase();
const list = (v, where) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new RosterError(`${where} must be a list`);
  return v;
};
const name = (v, where) => {
  if (typeof v !== 'string' || !v.trim()) throw new RosterError(`${where} must be a non-empty string`);
  return lower(v);
};

/** "Ship Name" -> "ship:ship" (first word, lower case) unless the ship gives its own label. */
export function defaultLabel(shipName) {
  return 'ship:' + shipName.trim().split(/\s+/)[0].toLowerCase();
}

/**
 * -> {agents, coordinators, shipOf, leadOf, labelOf, sites}
 *  agents:       sorted lower-case names: every lead, builder, reviewer, released agent and coordinator
 *  coordinators: Set of coordinator names (shown nowhere on the agent table)
 *  shipOf:       agent -> ship name; leads first, then builders, `Review` for reviewers, `released`
 *  leadOf:       ship name -> lead
 *  labelOf:      ship name -> `ship:` label
 *  sites:        `owner/repo` of every contract with status `active`, roster order, no duplicates
 */
export function loadRoster(roster) {
  if (!roster || typeof roster !== 'object' || Array.isArray(roster)) throw new RosterError('roster must be an object');
  const shipOf = new Map(), leadOf = new Map(), labelOf = new Map();
  list(roster.ships, 'ships').forEach((ship, i) => {
    const where = `ships[${i}]`;
    if (!ship || typeof ship !== 'object') throw new RosterError(`${where} must be an object`);
    if (typeof ship.name !== 'string' || !ship.name.trim()) throw new RosterError(`${where}.name must be a non-empty string`);
    const shipName = ship.name.trim();
    if (labelOf.has(shipName)) throw new RosterError(`duplicate ship ${shipName}`);
    if (ship.label !== undefined && !(typeof ship.label === 'string' && ship.label.startsWith('ship:')))
      throw new RosterError(`${where}.label must start with "ship:"`);
    labelOf.set(shipName, ship.label || defaultLabel(shipName));
    if (ship.lead) {
      const lead = name(ship.lead, `${where}.lead`);
      leadOf.set(shipName, lead);
      shipOf.set(lead, shipName);
    }
  });
  // builders after every lead, so a lead listed as someone's builder keeps the ship they lead
  list(roster.ships, 'ships').forEach((ship, i) => {
    for (const b of list(ship.builders, `ships[${i}].builders`)) {
      const a = name(b, `ships[${i}].builders`);
      if (!shipOf.has(a)) shipOf.set(a, ship.name.trim());
    }
  });
  for (const r of list(roster.reviewers, 'reviewers')) {
    const a = name(r, 'reviewers');
    if (!shipOf.has(a)) shipOf.set(a, 'Review');
  }
  for (const r of list(roster.released, 'released')) {
    const a = name(r, 'released');
    if (!shipOf.has(a)) shipOf.set(a, 'released');
  }
  const coordinators = new Set(list(roster.coordinators, 'coordinators').map(c => name(c, 'coordinators')));
  const agents = [...new Set([...shipOf.keys(), ...coordinators])].sort();
  return {agents, coordinators, shipOf, leadOf, labelOf, sites: activeSites(roster)};
}

/** `owner/repo` of every contract whose status is `active`, in roster order, without duplicates. */
export function activeSites(roster) {
  const out = [], seen = new Set();
  list(roster.contracts, 'contracts').forEach((c, i) => {
    if (!c || typeof c !== 'object') throw new RosterError(`contracts[${i}] must be an object`);
    if (lower(c.status ?? '') !== 'active') return;
    for (const s of list(c.sites, `contracts[${i}].sites`)) {
      const site = String(s).trim().replace(/^\/+|\/+$/g, '');
      // GitHub names are case-insensitive: keep the first spelling of each repo
      if (SITE.test(site) && !seen.has(site.toLowerCase())) { seen.add(site.toLowerCase()); out.push(site); }
    }
  });
  return out;
}

/**
 * site -> display name: the repo name without an `<org>-` prefix (acme/acme-web -> web),
 * or the full `owner/repo` where two sites would get the same name.
 */
export function shortNames(sites) {
  const base = new Map();
  for (const s of sites) {
    const [org, repo] = s.split('/');
    const p = org.toLowerCase() + '-';
    base.set(s, repo.toLowerCase().startsWith(p) && repo.length > p.length ? repo.slice(p.length) : repo);
  }
  const count = new Map();
  for (const v of base.values()) count.set(v.toLowerCase(), (count.get(v.toLowerCase()) || 0) + 1);
  return new Map([...base].map(([s, v]) => [s, count.get(v.toLowerCase()) > 1 ? s : v]));
}
