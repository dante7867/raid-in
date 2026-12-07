// Warcraft Logs API v2 client (GraphQL + OAuth2 client credentials).
// Docs: https://www.warcraftlogs.com/api/docs
//
// Builds a "raiding CV" for a character: Mythic progress across every raid
// tier on Warcraft Logs, with first-kill dates, guilds and parses.

import { createRaiderIoClient, matchGuildTierRank } from './raiderio.js';

const TOKEN_URL = 'https://www.warcraftlogs.com/oauth/token';
const API_URL = 'https://www.warcraftlogs.com/api/v2/client';

export const MYTHIC = 5;
export const MYTHIC_PLUS = 10;
export const REGIONS = ['US', 'EU', 'KR', 'TW', 'CN'];
const ZONE_CHUNK = 8; // zoneRankings aliases per request
const ENCOUNTER_CHUNK = 12; // encounterRankings aliases per request
const REPORT_CHUNK = 25; // report lookups per request

export class WclError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.status = status;
  }
}

/** "Tarren Mill" -> "tarren-mill", "Kel'Thuzad" -> "kelthuzad" */
export function slugifyRealm(realm) {
  return String(realm).trim().toLowerCase().replace(/['’]/g, '').replace(/\s+/g, '-');
}

const chunk = (arr, size) => Array.from({ length: Math.ceil(arr.length / size) }, (_, i) => arr.slice(i * size, i * size + size));

export function createClient({ clientId, clientSecret, fetchImpl = fetch, cache = null } = {}) {
  if (!clientId || !clientSecret) {
    throw new WclError(
      'Missing WCL_CLIENT_ID / WCL_CLIENT_SECRET. Create a client at https://www.warcraftlogs.com/api/clients',
      500,
    );
  }

  let token = null;
  let tokenExpiresAt = 0;
  let zonesCache = null;
  const raiderIo = createRaiderIoClient({ fetchImpl, cache });

  async function getToken() {
    if (token && Date.now() < tokenExpiresAt - 60_000) return token;
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (!res.ok) throw new WclError(`OAuth token request failed (${res.status}). Check your client credentials.`, 502);
    const json = await res.json();
    token = json.access_token;
    tokenExpiresAt = Date.now() + (json.expires_in ?? 3600) * 1000;
    return token;
  }

  async function query(gql, variables = {}) {
    const res = await fetchImpl(API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: gql, variables }),
    });
    if (res.status === 429) throw new WclError('Warcraft Logs rate limit reached, try again later.', 429);
    if (!res.ok) throw new WclError(`Warcraft Logs API error (${res.status})`, 502);
    const json = await res.json();
    if (json.errors?.length && !json.data) throw new WclError(json.errors.map((e) => e.message).join('; '), 502);
    if (json.errors?.length) console.warn('[wcl] partial errors:', json.errors.map((e) => e.message).join('; '));
    return json.data;
  }

  async function allZonesCached() {
    if (zonesCache && Date.now() - zonesCache.at < 24 * 3600_000) return zonesCache.value;
    const value = await getAllZones(query);
    zonesCache = { at: Date.now(), value };
    return value;
  }

  /**
   * Fetches a guild's WCL progress worldRank for one or more past zoneIDs in a single
   * aliased query, permanently disk-cached per (guild, zoneID).
   */
  async function getWclGuildZoneRanks(region, realm, guildName, zoneIds) {
    const out = new Map();
    const missing = [];
    const reg = String(region).toUpperCase();
    const rlm = slugifyRealm(realm);
    const keyBase = `wcl-guild:${reg.toLowerCase()}:${rlm}:${String(guildName).trim().toLowerCase()}`;

    for (const zid of zoneIds) {
      const hit = cache ? await cache.get(`${keyBase}:${zid}`) : null;
      if (hit) {
        if (hit.value) out.set(zid, hit.value);
      } else {
        missing.push(zid);
      }
    }
    if (!missing.length) return out;

    const fields = missing
      .map((zid) => `z${zid}: zoneRanking(zoneId: ${zid}) { progress { worldRank { number } regionRank { number } } }`)
      .join('\n');
    const gql = /* GraphQL */ `
      query GuildRanks($name: String!, $server: String!, $region: String!) {
        guildData {
          guild(name: $name, serverSlug: $server, serverRegion: $region) {
            ${fields}
          }
        }
      }
    `;
    try {
      const data = await query(gql, { name: String(guildName).trim(), server: rlm, region: reg });
      const g = data?.guildData?.guild;
      for (const zid of missing) {
        const p = g?.[`z${zid}`]?.progress;
        const worldRank = p?.worldRank?.number > 0 ? p.worldRank.number : null;
        const regionRank = p?.regionRank?.number > 0 ? p.regionRank.number : null;
        const val = worldRank ? { worldRank, regionRank } : null;
        if (cache) await cache.set(`${keyBase}:${zid}`, val);
        if (val) out.set(zid, val);
      }
    } catch (err) {
      console.warn(`[wcl] guild rank lookup failed for ${guildName}:`, err.message);
    }
    return out;
  }

  async function attachGuildRanks(tiers, region, realm, currentGuild, currentGuildRealm) {
    const ceTiers = tiers.filter((t) => t.cuttingEdge);
    const ceGuilds = [...new Set(
      ceTiers.map((t) => t.bosses?.[t.bosses.length - 1]?.guild || t.ceGuild).filter(Boolean),
    )];

    // 1. Raider.IO guild rankings (free, covers current expansion + HoF).
    const rioByGuild = new Map();
    await Promise.all(
      ceGuilds.map(async (gName) => {
        let r = await raiderIo.getGuildRaidRankings(region, realm, gName).catch(() => null);
        if (!r && currentGuild && currentGuildRealm && gName.toLowerCase() === currentGuild.toLowerCase() && slugifyRealm(currentGuildRealm) !== slugifyRealm(realm)) {
          r = await raiderIo.getGuildRaidRankings(region, currentGuildRealm, gName).catch(() => null);
        }
        if (r) rioByGuild.set(gName, r);
      }),
    );

    // 2. For any older CE tiers not in Raider.IO's current-expansion response, fetch from WCL (disk-cached).
    const missingByGuild = new Map();
    for (const t of ceTiers) {
      const ceGuild = t.bosses?.[t.bosses.length - 1]?.guild || t.ceGuild || null;
      if (!ceGuild) continue;
      const rioRank = matchGuildTierRank(t.name, t.expansionId, rioByGuild.get(ceGuild));
      if (!rioRank && t.zoneID) {
        const list = missingByGuild.get(ceGuild) ?? [];
        list.push(t.zoneID);
        missingByGuild.set(ceGuild, list);
      }
    }
    const wclByGuild = new Map();
    for (const [gName, zids] of missingByGuild) {
      const gRealm = currentGuild && currentGuildRealm && gName.toLowerCase() === currentGuild.toLowerCase()
        ? currentGuildRealm
        : realm;
      wclByGuild.set(gName, await getWclGuildZoneRanks(region, gRealm, gName, [...new Set(zids)]));
    }

    return tiers.map((t) => {
      if (!t.cuttingEdge) return { ...t, ceGuild: null, ceWorldRank: null, ceHallOfFame: false, ceRankChecked: true };
      const ceGuild = t.bosses?.[t.bosses.length - 1]?.guild || t.ceGuild || null;
      const rioRank = ceGuild ? matchGuildTierRank(t.name, t.expansionId, rioByGuild.get(ceGuild)) : null;
      const wclRank = !rioRank && ceGuild ? wclByGuild.get(ceGuild)?.get(t.zoneID) : null;
      const worldRank = rioRank?.worldRank ?? wclRank?.worldRank ?? null;
      const hallOfFame = rioRank
        ? Boolean(rioRank.hallOfFame)
        : Boolean(worldRank && ((t.expansionId >= 5 && worldRank <= 200) || (t.expansionId >= 3 && t.expansionId < 5 && worldRank <= 100)));
      return {
        ...t,
        ceGuild,
        ceWorldRank: worldRank,
        ceHallOfFame: hallOfFame,
        ceRankChecked: true,
      };
    });
  }

  async function enrichWithRaiderIo(cv) {
    const c = cv?.character;
    if (!c?.name || !c?.server || !c?.region) return cv;
    const mplus = await raiderIo
      .getMythicPlus({ name: c.name, realm: c.server, region: c.region })
      .catch(() => ({ profileUrl: c.raiderIoUrl ?? null, guild: c.guild ?? null, guildRealm: null, seasons: cv.mythicPlus ?? [] }));
    const tiers = await attachGuildRanks(cv.tiers ?? [], c.region, c.server, mplus.guild, mplus.guildRealm);
    const mythicPlus = mplus.seasons;
    return {
      ...cv,
      character: {
        ...c,
        guild: mplus.guild ?? c.guild ?? null,
        raiderIoUrl: mplus.profileUrl ?? c.raiderIoUrl ?? null,
      },
      tiers,
      mythicPlus,
      summary: summarize(tiers, mythicPlus),
    };
  }

  return {
    query,
    getRaidZones: async () => (await allZonesCached()).raids,
    getRaidingCV: (opts) => getRaidingCV(query, allZonesCached, opts, raiderIo, attachGuildRanks),
    enrichWithRaiderIo,
  };
}

// ---------------------------------------------------------------------------
// Zones
// ---------------------------------------------------------------------------

const ZONES_QUERY = /* GraphQL */ `
  query RaidZones {
    worldData {
      expansions {
        id
        name
        zones { id name frozen difficulties { id } encounters { id name } }
      }
    }
  }
`;

function filterExpansionsByDifficulty(expansions, difficultyId) {
  return (expansions ?? [])
    .slice()
    .sort((a, b) => b.id - a.id)
    .map((e) => ({
      id: e.id,
      expansion: e.name,
      zones: (e.zones ?? [])
        .filter((z) => z.difficulties?.some((d) => d.id === difficultyId) && z.encounters?.length)
        .sort((a, b) => b.id - a.id)
        .map((z) => ({ id: z.id, name: z.name, frozen: z.frozen, encounters: z.encounters })),
    }))
    .filter((e) => e.zones.length > 0);
}

/** Fetches raid (Mythic) and Mythic+ zones from worldData in a single query. */
export async function getAllZones(query) {
  const data = await query(ZONES_QUERY);
  const expansions = data?.worldData?.expansions ?? [];
  return {
    raids: filterExpansionsByDifficulty(expansions, MYTHIC),
    mplus: filterExpansionsByDifficulty(expansions, MYTHIC_PLUS),
  };
}

/** Raid zones with a Mythic difficulty, newest expansion/zone first. */
export async function getRaidZones(query) {
  return (await getAllZones(query)).raids;
}

// ---------------------------------------------------------------------------
// CV
// ---------------------------------------------------------------------------

function characterQuery(fields) {
  return /* GraphQL */ `
    query CV($name: String!, $server: String!, $region: String!) {
      rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }
      characterData {
        character(name: $name, serverSlug: $server, serverRegion: $region) {
          id name classID hidden
          server { name region { slug } }
          ${fields}
        }
      }
    }
  `;
}

/**
 * Runs aliased per-zone / per-encounter ranking queries. Tries `partition: -1`
 * (all patches of a tier) first and falls back to the default partition if the
 * API rejects it.
 */
function makeRankingRunner(query, vars) {
  let partitionArg = ', partition: -1';
  let lastData = null;
  return {
    async run(buildFields) {
      try {
        lastData = await query(characterQuery(buildFields(partitionArg)), vars);
      } catch (err) {
        if (!partitionArg || !/partition/i.test(err.message)) throw err;
        partitionArg = '';
        lastData = await query(characterQuery(buildFields(partitionArg)), vars);
      }
      return lastData;
    },
    get rateLimit() {
      return lastData?.rateLimitData ?? null;
    },
  };
}

export async function getRaidingCV(query, getZones, { name, realm, region, details = true }, raiderIo = null, attachGuildRanks = null) {
  if (!name || !realm || !region) throw new WclError('name, realm and region are required', 400);
  region = String(region).toUpperCase();
  if (!REGIONS.includes(region)) throw new WclError(`region must be one of ${REGIONS.join(', ')}`, 400);

  const vars = { name: String(name).trim(), server: slugifyRealm(realm), region };
  const mplusPromise = raiderIo
    ? raiderIo.getMythicPlus({ name, realm, region }).catch((err) => {
        console.warn('[raiderio] M+ lookup failed:', err.message);
        return { profileUrl: null, guild: null, guildRealm: null, seasons: [] };
      })
    : Promise.resolve({ profileUrl: null, guild: null, guildRealm: null, seasons: [] });

  const zoneGroups = await getZones();
  const raidExpansions = Array.isArray(zoneGroups) ? zoneGroups : zoneGroups.raids;
  const allZones = raidExpansions.flatMap((e) => e.zones.map((z) => ({ ...z, expansion: e.expansion, expansionId: e.id })));
  const runner = makeRankingRunner(query, vars);

  // 1. Mythic zone rankings for every raid tier (aliased, chunked).
  let character = null;
  const zoneRankings = {};
  for (const group of chunk(allZones, ZONE_CHUNK)) {
    const data = await runner.run((p) =>
      group.map((z) => `z${z.id}: zoneRankings(zoneID: ${z.id}, difficulty: ${MYTHIC}${p})`).join('\n'),
    );
    const c = data?.characterData?.character;
    if (!c) throw new WclError(`Character ${name} on ${realm}-${region} not found on Warcraft Logs`, 404);
    character ??= c;
    for (const z of group) zoneRankings[z.id] = c[`z${z.id}`];
  }

  let tiers = buildTiers(allZones, zoneRankings);

  // 2. Per-boss details (first kill date, guild, log link) for killed bosses.
  if (details && !character.hidden) {
    const killed = tiers.flatMap((t) => t.bosses.filter((b) => b.killed));
    const encounterData = {};
    for (const group of chunk(killed, ENCOUNTER_CHUNK)) {
      const data = await runner.run((p) =>
        group.map((b) => `e${b.encounterID}: encounterRankings(encounterID: ${b.encounterID}, difficulty: ${MYTHIC}${p})`).join('\n'),
      );
      const c = data?.characterData?.character ?? {};
      for (const b of group) encounterData[b.encounterID] = c[`e${b.encounterID}`];
    }
    applyEncounterDetails(tiers, encounterData);
  }

  const mplus = await mplusPromise;
  const mythicPlus = mplus.seasons;
  tiers = tiers.map(finalizeTier);
  if (attachGuildRanks) {
    tiers = await attachGuildRanks(tiers, region, character.server?.name || realm, mplus.guild, mplus.guildRealm);
  }
  return {
    character: {
      id: character.id,
      name: character.name,
      classID: character.classID,
      hidden: character.hidden,
      guild: mplus.guild ?? null,
      server: character.server?.name,
      region: character.server?.region?.slug?.toUpperCase() ?? region,
      url: `https://www.warcraftlogs.com/character/id/${character.id}`,
      raiderIoUrl: mplus.profileUrl,
    },
    summary: summarize(tiers, mythicPlus),
    tiers,
    mythicPlus,
    rateLimit: runner.rateLimit,
    generatedAt: Date.now(),
  };
}

/** Merges zone encounter lists with the character's zoneRankings; keeps tiers with ≥1 Mythic kill. */
export function buildTiers(zones, zoneRankings) {
  return zones
    .map((z) => {
      const zr = zoneRankings[z.id];
      const byId = new Map((zr?.rankings ?? []).map((r) => [r.encounter?.id, r]));
      const bosses = z.encounters.map((e) => {
        const r = byId.get(e.id) ?? {};
        const kills = r.totalKills ?? 0;
        return {
          encounterID: e.id,
          name: e.name,
          killed: kills > 0,
          kills,
          bestPercent: r.rankPercent ?? null,
          medianPercent: r.medianPercent ?? null,
          bestRank: null,
          bestRankOutOf: null,
          spec: r.bestSpec ?? r.spec ?? null,
          fastestKillMs: r.fastestKill || null,
          firstKillAt: null,
          firstKillUrl: null,
          firstKillReport: null,
          guild: null,
        };
      });
      return {
        zoneID: z.id,
        name: z.name,
        expansion: z.expansion,
        expansionId: z.expansionId,
        bestPerformanceAverage: zr?.bestPerformanceAverage ?? null,
        medianPerformanceAverage: zr?.medianPerformanceAverage ?? null,
        metric: zr?.metric ?? null,
        bosses,
      };
    })
    .filter((t) => t.bosses.some((b) => b.killed));
}

/** Picks the earliest ranked kill of each boss as its "first kill". */
export function applyEncounterDetails(tiers, encounterData) {
  for (const t of tiers) {
    for (const b of t.bosses) {
      const er = encounterData[b.encounterID];
      const ranks = (er?.ranks ?? []).filter(Boolean);
      if (!ranks.length) continue;
      const time = (r) => r.startTime ?? r.report?.startTime ?? Infinity;
      const first = ranks.reduce((a, r) => (time(r) < time(a) ? r : a));
      b.firstKillAt = Number.isFinite(time(first)) ? time(first) : null;
      if (first.report?.code) {
        b.firstKillReport = first.report.code;
        b.firstKillUrl = `https://www.warcraftlogs.com/reports/${first.report.code}` +
          (first.report.fightID ? `#fight=${first.report.fightID}` : '');
      }
      b.guild = guildName(first.guild);
      b.kills = Math.max(b.kills, er.totalKills ?? 0);
      b.fastestKillMs ??= er.fastestKill || null;
      const ranked = ranks.filter((r) => typeof r.rank === 'number' && r.rank > 0);
      if (ranked.length) {
        const best = ranked.reduce((a, r) => (r.rank < a.rank ? r : a));
        b.bestRank = best.rank;
        b.bestRankOutOf = best.outOf ?? best.total ?? null;
      }
    }
  }
}

const guildName = (g) => (typeof g === 'string' ? g : g?.name) || null;

/** Looks up the guild of first-kill reports when rankings didn't include it. */
async function fillMissingGuilds(query, tiers) {
  const missing = tiers.flatMap((t) => t.bosses).filter((b) => !b.guild && b.firstKillReport);
  const codes = [...new Set(missing.map((b) => b.firstKillReport))];
  const guilds = {};
  for (const group of chunk(codes, REPORT_CHUNK)) {
    const fields = group
      .map((code, i) => `r${i}: report(code: ${JSON.stringify(code)}) { code guild { name } }`)
      .join('\n');
    try {
      const data = await query(`query { reportData { ${fields} } }`);
      for (const r of Object.values(data?.reportData ?? {})) if (r?.code) guilds[r.code] = r.guild?.name ?? null;
    } catch (err) {
      console.warn('[wcl] guild lookup failed:', err.message);
    }
  }
  for (const b of missing) b.guild = guilds[b.firstKillReport] ?? null;
}

export function finalizeTier(t) {
  const killed = t.bosses.filter((b) => b.killed);
  const lastBoss = t.bosses[t.bosses.length - 1];
  const kills = killed.map((b) => b.firstKillAt).filter(Boolean);
  const guildCounts = {};
  for (const b of killed) if (b.guild) guildCounts[b.guild] = (guildCounts[b.guild] ?? 0) + 1;
  return {
    ...t,
    progress: { killed: killed.length, total: t.bosses.length },
    cuttingEdge: Boolean(lastBoss?.killed),
    cuttingEdgeAt: lastBoss?.killed ? lastBoss.firstKillAt : null,
    firstKillAt: kills.length ? Math.min(...kills) : null,
    lastKillAt: kills.length ? Math.max(...kills) : null,
    guilds: Object.entries(guildCounts).sort((a, b) => b[1] - a[1]).map(([name]) => name),
  };
}

/** Merges M+ zone encounter lists with zoneRankings(metric: playerscore). */
export function buildMythicPlus(zones, mplusRankings) {
  return zones
    .map((z) => {
      const zr = mplusRankings[z.id];
      if (!zr || typeof zr !== 'object') return null;
      const byId = new Map((zr.rankings ?? []).map((r) => [r.encounter?.id, r]));
      const dungeons = z.encounters.map((e) => {
        const r = byId.get(e.id) ?? {};
        const runs = r.totalKills ?? 0;
        const score = r.bestAmount > 0 ? Math.round(r.bestAmount * 10) / 10 : null;
        return {
          encounterID: e.id,
          name: e.name,
          runs,
          score,
          spec: r.bestSpec ?? r.spec ?? null,
          rankPercent: r.rankPercent ?? null,
        };
      });
      const allStars = (zr.allStars ?? []).filter((a) => a && a.points > 0);
      const bestAllStar = allStars.length
        ? allStars.reduce((a, b) => ((b.points ?? 0) > (a.points ?? 0) ? b : a))
        : null;
      const dungeonScoreSum = dungeons.reduce((s, d) => s + (d.score ?? 0), 0);
      const rawScore = bestAllStar?.points ?? (dungeonScoreSum > 0 ? dungeonScoreSum : null);
      const score = rawScore != null ? Math.round(rawScore * 10) / 10 : null;
      const runs = dungeons.reduce((s, d) => s + d.runs, 0);
      if (!score && !runs) return null;

      const rank = bestAllStar?.rank ?? null;
      const regionRank = bestAllStar?.regionRank ?? null;
      const total = bestAllStar?.total ?? null;
      const rankPercent = bestAllStar?.rankPercent ?? (rank && total ? +((1 - rank / total) * 100).toFixed(2) : null);
      const topPercent = rank && total
        ? Math.max(0.01, +((rank / total) * 100).toFixed(2))
        : rankPercent != null ? Math.max(0.01, +(100 - rankPercent).toFixed(2)) : null;

      const specCounts = {};
      for (const d of dungeons) if (d.spec && (d.runs > 0 || d.score > 0)) specCounts[d.spec] = (specCounts[d.spec] ?? 0) + 1;
      const topSpec = Object.entries(specCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

      return {
        zoneID: z.id,
        name: z.name,
        expansion: z.expansion,
        expansionId: z.expansionId,
        score,
        rank,
        regionRank,
        total,
        rankPercent,
        topPercent,
        spec: bestAllStar?.spec ?? topSpec,
        runs,
        dungeons,
      };
    })
    .filter(Boolean);
}

export function summarize(tiers, mythicPlus = []) {
  const guilds = new Map();
  for (const t of tiers) {
    for (const b of t.bosses) {
      if (!b.killed || !b.guild) continue;
      const g = guilds.get(b.guild) ?? { name: b.guild, from: Infinity, to: -Infinity, kills: 0, tiers: new Set() };
      g.kills++;
      g.tiers.add(t.name);
      if (b.firstKillAt) {
        g.from = Math.min(g.from, b.firstKillAt);
        g.to = Math.max(g.to, b.firstKillAt);
      }
      guilds.set(b.guild, g);
    }
  }
  const mplusScores = mythicPlus.map((m) => m.score).filter((x) => x != null);
  const mplusTops = mythicPlus.map((m) => m.topPercent).filter((x) => x != null);
  return {
    raidTiers: tiers.length,
    mythicBossesKilled: tiers.reduce((n, t) => n + t.progress.killed, 0),
    mythicBossesTotal: tiers.reduce((n, t) => n + t.progress.total, 0),
    cuttingEdges: tiers.filter((t) => t.cuttingEdge).length,
    hallOfFames: tiers.filter((t) => t.ceHallOfFame).length,
    bestWorldRank: (() => {
      const ranks = tiers.map((t) => t.ceWorldRank).filter((x) => typeof x === 'number' && x > 0);
      return ranks.length ? Math.min(...ranks) : null;
    })(),
    expansions: [...new Set([...tiers.map((t) => t.expansion), ...mythicPlus.map((m) => m.expansion)])],
    mplusSeasons: mythicPlus.length,
    bestMplusScore: mplusScores.length ? Math.max(...mplusScores) : null,
    bestMplusTopPercent: mplusTops.length ? Math.min(...mplusTops) : null,
    guilds: [...guilds.values()]
      .map((g) => ({
        name: g.name,
        kills: g.kills,
        tiers: [...g.tiers],
        from: Number.isFinite(g.from) ? g.from : null,
        to: Number.isFinite(g.to) ? g.to : null,
      }))
      .sort((a, b) => (b.to ?? 0) - (a.to ?? 0)),
  };
}
