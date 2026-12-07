// Raider.IO public API client for Mythic+ seasonal scores and regional % cutoffs.
// Docs: https://raider.io/api

import { slugifyRealm } from './wcl.js';

const BASE = 'https://raider.io/api/v1';

const EXPANSIONS = [
  { id: 11, name: 'Midnight' },
  { id: 10, name: 'The War Within' },
  { id: 9, name: 'Dragonflight' },
  { id: 8, name: 'Shadowlands' },
  { id: 7, name: 'Battle for Azeroth' },
  { id: 6, name: 'Legion' },
];

const CUTOFF_TIERS = [
  { key: 'p999', topPercent: 0.1, rankPercent: 99.9, label: 'Top 0.1%' },
  { key: 'p990', topPercent: 1, rankPercent: 99, label: 'Top 1%' },
  { key: 'p900', topPercent: 10, rankPercent: 90, label: 'Top 10%' },
  { key: 'p750', topPercent: 25, rankPercent: 75, label: 'Top 25%' },
  { key: 'p600', topPercent: 40, rankPercent: 60, label: 'Top 40%' },
];

const SEASON_CHUNK = 12;
const CACHE_TTL = 24 * 3600_000;

const chunk = (arr, size) => Array.from({ length: Math.ceil(arr.length / size) }, (_, i) => arr.slice(i * size, i * size + size));

// Blizzard / Raider.IO specialization order (spec_0..spec_3) and Blizzard spec IDs per class.
const CLASS_SPECS = {
  'Death Knight': ['Blood', 'Frost', 'Unholy'],
  'Demon Hunter': ['Havoc', 'Vengeance', 'Devourer'],
  Druid: ['Balance', 'Feral', 'Guardian', 'Restoration'],
  Evoker: ['Devastation', 'Preservation', 'Augmentation'],
  Hunter: ['Beast Mastery', 'Marksmanship', 'Survival'],
  Mage: ['Arcane', 'Fire', 'Frost'],
  Monk: ['Brewmaster', 'Mistweaver', 'Windwalker'],
  Paladin: ['Holy', 'Protection', 'Retribution'],
  Priest: ['Discipline', 'Holy', 'Shadow'],
  Rogue: ['Assassination', 'Outlaw', 'Subtlety'],
  Shaman: ['Elemental', 'Enhancement', 'Restoration'],
  Warlock: ['Affliction', 'Demonology', 'Destruction'],
  Warrior: ['Arms', 'Fury', 'Protection'],
};

const SPEC_IDS = {
  'Death Knight': { Blood: 250, Frost: 251, Unholy: 252 },
  'Demon Hunter': { Havoc: 577, Vengeance: 581, Devourer: 1480 },
  Druid: { Balance: 102, Feral: 103, Guardian: 104, Restoration: 105 },
  Evoker: { Devastation: 1467, Preservation: 1468, Augmentation: 1473 },
  Hunter: { 'Beast Mastery': 253, Marksmanship: 254, Survival: 255 },
  Mage: { Arcane: 62, Fire: 63, Frost: 64 },
  Monk: { Brewmaster: 268, Mistweaver: 270, Windwalker: 269 },
  Paladin: { Holy: 65, Protection: 66, Retribution: 70 },
  Priest: { Discipline: 256, Holy: 257, Shadow: 258 },
  Rogue: { Assassination: 259, Outlaw: 260, Subtlety: 261 },
  Shaman: { Elemental: 262, Enhancement: 263, Restoration: 264 },
  Warlock: { Affliction: 265, Demonology: 266, Destruction: 267 },
  Warrior: { Arms: 71, Fury: 72, Protection: 73 },
};

export function normalizeRaidName(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

const RAID_ALIASES = {
  vsdrmqd: ['tiermn1', 'marchonqueldanas', 'thevoidspire', 'thedreamrift'],
};

/** Looks up a guild's Mythic world rank & Hall of Fame for a raid tier from Raider.IO raid_rankings. */
export function matchGuildTierRank(tierName, expansionId, raidRankings) {
  if (!tierName || !raidRankings || typeof raidRankings !== 'object') return null;
  const target = normalizeRaidName(tierName);
  const candidates = [target, ...(RAID_ALIASES[target] ?? [])];
  let matched = null;
  for (const [slug, data] of Object.entries(raidRankings)) {
    const norm = normalizeRaidName(slug);
    if (candidates.includes(norm) || (target.length >= 6 && (norm.includes(target) || target.includes(norm)))) {
      matched = data?.mythic;
      if (matched?.world > 0) break;
    }
  }
  if (!matched || !(matched.world > 0)) return null;
  const world = matched.world;
  const hofFromApi = matched.hall_of_fame != null ? Boolean(matched.hall_of_fame?.rank > 0 || matched.hall_of_fame === true) : null;
  const hofFallback = (expansionId >= 5 && world <= 200) || (expansionId >= 3 && expansionId < 5 && world <= 100);
  return {
    worldRank: world,
    regionRank: matched.region > 0 ? matched.region : null,
    hallOfFame: hofFromApi ?? hofFallback,
  };
}

/** Maps Raider.IO `scores.spec_0..3` to sorted `[{ spec, score, color }]` for a class. */
export function extractMplusSpecs(className, scores, segments = null) {
  const names = CLASS_SPECS[className];
  if (!names || !scores) return [];
  return names
    .map((spec, idx) => ({
      spec,
      score: scores[`spec_${idx}`],
      color: segments?.[`spec_${idx}`]?.color ?? null,
    }))
    .filter((x) => typeof x.score === 'number' && x.score > 0)
    .map((x) => ({
      spec: x.spec,
      score: Math.round(x.score * 10) / 10,
      ...(x.color ? { color: x.color } : {}),
    }))
    .sort((a, b) => b.score - a.score);
}

/** Extracts per-spec `{ world, region, realm }` ranks from Raider.IO `mythic_plus_ranks` / `previous_mythic_plus_ranks`. */
export function extractMplusSpecRanks(className, ranksObj) {
  const idMap = SPEC_IDS[className];
  if (!idMap || !ranksObj || typeof ranksObj !== 'object') return {};
  const out = {};
  for (const [spec, id] of Object.entries(idMap)) {
    const r = ranksObj[`spec_${id}`];
    if (r && (r.world > 0 || r.region > 0 || r.realm > 0)) {
      out[spec] = {
        world: r.world > 0 ? r.world : null,
        region: r.region > 0 ? r.region : null,
        realm: r.realm > 0 ? r.realm : null,
      };
    }
  }
  return out;
}

/** Computes which week of a raid tier a kill happened in (1-based). */
export function computeKillWeek(killAt, raidStartAt) {
  if (!killAt || !raidStartAt || killAt < raidStartAt) return null;
  return Math.floor((killAt - raidStartAt) / (7 * 86400_000)) + 1;
}

const SKIP_SEASON = /pre[\s-]?patch|post[\s-]?season|-post$|timewalking|break-the-meta|tournament|mdi|tgp|remix|beta|ptr/i;
const MAIN_SEASON_SLUG = /^season-[a-z0-9.]+-\d+(-cutoffs)?$/i;

/**
 * Picks clean competitive M+ seasons (excluding "With Pre Patch", post-seasons, etc.).
 * Keeps regular numbered seasons even if Raider.IO marks them `is_main_season: false`
 * once a pre-patch version takes over as the main season.
 */
export function selectSeasons(rawSeasons, exp) {
  const seen = new Set();
  return (rawSeasons ?? [])
    .filter((s) => {
      if (!s?.slug) return false;
      const text = `${s.slug} ${s.name ?? ''} ${s.short_name ?? ''}`;
      if (SKIP_SEASON.test(text)) return false;
      return s.is_main_season !== false || MAIN_SEASON_SLUG.test(s.slug);
    })
    .map((s, idx) => ({
      slug: s.slug,
      name: s.name || s.short_name || s.slug,
      shortName: s.short_name || s.name || s.slug,
      expansion: exp.name,
      expansionId: exp.id,
      starts: s.starts?.us ? Date.parse(s.starts.us) : idx,
      isMain: s.is_main_season !== false,
    }))
    .sort((a, b) => (b.starts || 0) - (a.starts || 0) || Number(b.isMain) - Number(a.isMain))
    .filter((s) => {
      const key = s.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(({ isMain, ...rest }) => rest);
}

/** Evaluates which Raider.IO regional cutoff bracket a score falls into. */
export function evaluateBracket(score, cutoffs) {
  if (score == null || !cutoffs) return { topPercent: null, rankPercent: null, bracket: null, thresholds: null };
  const thresholds = {};
  for (const t of CUTOFF_TIERS) {
    const val = cutoffs[t.key]?.all?.quantileMinValue;
    if (typeof val === 'number' && val > 0) thresholds[t.key] = Math.round(val * 10) / 10;
  }
  if (!Object.keys(thresholds).length) return { topPercent: null, rankPercent: null, bracket: null, thresholds: null };

  for (const t of CUTOFF_TIERS) {
    if (thresholds[t.key] != null && score >= thresholds[t.key]) {
      return { topPercent: t.topPercent, rankPercent: t.rankPercent, bracket: t.label, thresholds };
    }
  }
  return { topPercent: null, rankPercent: 40, bracket: 'Below Top 40%', thresholds };
}

export function createRaiderIoClient({ fetchImpl = fetch, cache = null } = {}) {
  let seasonsCache = null;
  const cutoffsCache = new Map();
  const guildCache = new Map();

  async function fetchJson(url) {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return res.json().catch(() => null);
  }

  /** Fetches all main Mythic+ seasons across expansions, newest first. */
  async function getSeasons() {
    if (seasonsCache && Date.now() - seasonsCache.at < CACHE_TTL) return seasonsCache.value;
    const lists = await Promise.all(
      EXPANSIONS.map(async (exp) => {
        const data = await fetchJson(`${BASE}/mythic-plus/static-data?expansion_id=${exp.id}`);
        return selectSeasons(data?.seasons, exp);
      }),
    );
    const value = lists.flat().map((s, i, arr) => ({ ...s, order: arr.length - i }));
    if (value.length) seasonsCache = { at: Date.now(), value };
    return value;
  }

  /**
   * Fetches a guild's Mythic raid rankings across all tiers.
   * Persisted to disk cache when available (past raid ranks never change).
   */
  async function getGuildRaidRankings(region, realm, guildName, { refresh = false } = {}) {
    if (!region || !realm || !guildName) return null;
    const reg = String(region).toLowerCase();
    const rlm = slugifyRealm(realm);
    const key = `rio-guild:${reg}:${rlm}:${String(guildName).trim().toLowerCase()}`;
    if (!refresh && guildCache.has(key)) return guildCache.get(key);
    const fetchGuild = async () => {
      const url = `${BASE}/guilds/profile?region=${encodeURIComponent(reg)}&realm=${encodeURIComponent(rlm)}` +
        `&name=${encodeURIComponent(String(guildName).trim())}&fields=raid_rankings`;
      const data = await fetchJson(url);
      return data?.raid_rankings ?? null;
    };
    const rankings = cache
      ? (await cache.getOrFetch(key, fetchGuild, { refresh })).value
      : await fetchGuild();
    guildCache.set(key, rankings);
    return rankings;
  }

  /** Fetches regional cutoff thresholds for a season (cached 24h). */
  async function getCutoffs(seasonSlug, region) {
    const key = `${seasonSlug}:${region.toLowerCase()}`;
    const hit = cutoffsCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.value;
    const data = await fetchJson(
      `${BASE}/mythic-plus/season-cutoffs?season=${encodeURIComponent(seasonSlug)}&region=${encodeURIComponent(region.toLowerCase())}`,
    );
    const value = data?.cutoffs ?? null;
    cutoffsCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** Fetches a character's Mythic+ scores and regional % brackets across all seasons. */
  async function getMythicPlus({ name, realm, region }) {
    const seasons = await getSeasons();
    if (!seasons.length) return { profileUrl: null, seasons: [] };

    const reg = String(region).toLowerCase();
    const rlm = slugifyRealm(realm);
    const bySlug = new Map(seasons.map((s) => [s.slug, s]));
    const scoreBySlug = new Map();
    const specRanksBySlug = new Map();
    let profileUrl = null;
    let charClass = null;
    let guild = null;
    let guildRealm = null;

    const groups = chunk(seasons, SEASON_CHUNK);
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi];
      const seasonList = gi === 0
        ? `current:previous:${group.map((s) => s.slug).join(':')}`
        : group.map((s) => s.slug).join(':');
      const fields = gi === 0
        ? `guild,mythic_plus_ranks,previous_mythic_plus_ranks,mythic_plus_scores_by_season:${seasonList}`
        : `guild,mythic_plus_scores_by_season:${seasonList}`;
      const url = `${BASE}/characters/profile?region=${encodeURIComponent(reg)}&realm=${encodeURIComponent(rlm)}` +
        `&name=${encodeURIComponent(String(name).trim())}&fields=${encodeURIComponent(fields)}`;
      const data = await fetchJson(url);
      if (!data) break; // character not found on Raider.IO or API unavailable
      profileUrl ??= data.profile_url ?? null;
      charClass ??= data.class ?? null;
      guild ??= data.guild?.name ?? null;
      guildRealm ??= data.guild?.realm ?? null;
      const entries = data.mythic_plus_scores_by_season ?? [];
      if (gi === 0) {
        if (data.mythic_plus_ranks && entries[0]?.season) {
          specRanksBySlug.set(entries[0].season, extractMplusSpecRanks(charClass, data.mythic_plus_ranks));
        }
        if (data.previous_mythic_plus_ranks && entries[1]?.season) {
          specRanksBySlug.set(entries[1].season, extractMplusSpecRanks(charClass, data.previous_mythic_plus_ranks));
        }
      }
      for (const entry of entries) {
        const score = entry?.scores?.all;
        if (typeof score === 'number' && score > 0) {
          const specs = extractMplusSpecs(charClass, entry.scores, entry.segments);
          scoreBySlug.set(entry.season, {
            score: Math.round(score * 10) / 10,
            color: entry.segments?.all?.color ?? null,
            spec: specs[0]?.spec ?? null,
            specs,
          });
        }
      }
    }

    const played = [...scoreBySlug.entries()]
      .map(([slug, info]) => ({ meta: bySlug.get(slug), ...info }))
      .filter((x) => x.meta)
      .sort((a, b) => b.meta.order - a.meta.order);

    const results = await Promise.all(
      played.map(async ({ meta, score, color, spec, specs }) => {
        const cutoffs = await getCutoffs(meta.slug, reg);
        const evaled = evaluateBracket(score, cutoffs);
        const seasonSpecRanks = specRanksBySlug.get(meta.slug) ?? {};
        const enrichedSpecs = specs.map((sp) => {
          const spEval = evaluateBracket(sp.score, cutoffs);
          const ranks = seasonSpecRanks[sp.spec] ?? null;
          return {
            ...sp,
            ...(spEval.topPercent != null ? { topPercent: spEval.topPercent } : {}),
            ...(spEval.rankPercent != null ? { rankPercent: spEval.rankPercent } : {}),
            ...(spEval.bracket ? { bracket: spEval.bracket } : {}),
            ...(ranks ? { ranks } : {}),
          };
        });
        return {
          zoneID: meta.slug,
          slug: meta.slug,
          name: meta.name,
          expansion: meta.expansion,
          expansionId: meta.expansionId,
          order: meta.order,
          score,
          color,
          spec,
          specs: enrichedSpecs,
          specRanksChecked: true,
          topPercent: evaled.topPercent,
          rankPercent: evaled.rankPercent,
          bracket: evaled.bracket,
          cutoffs: evaled.thresholds,
        };
      }),
    );

    return { profileUrl, guild, guildRealm, seasons: results };
  }

  return { getSeasons, getGuildRaidRankings, getCutoffs, getMythicPlus };
}
