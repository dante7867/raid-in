// Merges several characters' CVs (from /api/cv) into one combined view.
// Pure ESM, used by both the browser and the CLI.

export const charKey = (c) => `${c.name}/${c.realm}/${c.region}`.toLowerCase();

/** "Dâñtê/Ragnaros/EU" -> { name, realm, region } */
export function parseCharSpec(spec) {
  const parts = String(spec).split('/').map((s) => s.trim());
  if (parts.length !== 3 || parts.some((p) => !p)) return null;
  return { name: parts[0], realm: parts[1], region: parts[2].toUpperCase() };
}

export const charSpec = (c) => `${c.name}/${c.realm}/${c.region}`;

const minOf = (vals) => {
  const v = vals.filter((x) => x != null);
  return v.length ? Math.min(...v) : null;
};
const maxOf = (vals) => {
  const v = vals.filter((x) => x != null);
  return v.length ? Math.max(...v) : null;
};
const avgOf = (vals) => {
  const v = vals.filter((x) => typeof x === 'number' && Number.isFinite(x));
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
};

/**
 * @param {Array<{character, summary, tiers}>} cvs  one CV per character (same order as `characters`)
 */
export function combineCVs(cvs) {
  const n = cvs.length;
  const characters = cvs.map((cv) => ({ ...cv.character, summary: cv.summary }));
  const tierMap = new Map();

  cvs.forEach((cv, i) => {
    for (const t of cv.tiers) {
      let ct = tierMap.get(t.zoneID);
      if (!ct) {
        ct = {
          zoneID: t.zoneID,
          name: t.name,
          expansion: t.expansion,
          expansionId: t.expansionId,
          bosses: t.bosses.map((b) => ({ encounterID: b.encounterID, name: b.name, perChar: Array(n).fill(null) })),
          perChar: Array(n).fill(null),
        };
        tierMap.set(t.zoneID, ct);
      }
      const specCounts = {};
      for (const b of t.bosses) if (b.killed && b.spec) specCounts[b.spec] = (specCounts[b.spec] ?? 0) + 1;
      ct.perChar[i] = {
        progress: t.progress,
        cuttingEdge: t.cuttingEdge,
        cuttingEdgeAt: t.cuttingEdgeAt,
        ceGuild: t.ceGuild ?? null,
        ceWorldRank: t.ceWorldRank ?? null,
        ceHallOfFame: Boolean(
          t.ceHallOfFame ||
          (t.ceWorldRank && ((t.expansionId >= 5 && t.ceWorldRank <= 200) || (t.expansionId >= 3 && t.expansionId < 5 && t.ceWorldRank <= 100))),
        ),
        guilds: t.guilds,
        specs: Object.entries(specCounts).sort((a, b) => b[1] - a[1]).map(([s]) => s),
        bestPerformanceAverage: t.bestPerformanceAverage,
        medianPerformanceAverage: t.medianPerformanceAverage ?? null,
        firstKillAt: t.firstKillAt,
        lastKillAt: t.lastKillAt,
      };
      for (const b of t.bosses) {
        const cb = ct.bosses.find((x) => x.encounterID === b.encounterID);
        if (cb) cb.perChar[i] = b;
      }
    }
  });

  const tiers = [...tierMap.values()]
    .sort((a, b) => (b.expansionId ?? 0) - (a.expansionId ?? 0) || b.zoneID - a.zoneID)
    .map((t) => {
      const bosses = t.bosses.map((b) => {
        const killedBy = b.perChar.flatMap((x, i) => (x?.killed ? [i] : []));
        const firstKillAt = minOf(killedBy.map((i) => b.perChar[i].firstKillAt));
        return {
          ...b,
          killed: killedBy.length > 0,
          killedBy,
          firstKillAt,
          firstKillBy: killedBy.find((i) => b.perChar[i].firstKillAt === firstKillAt) ?? killedBy[0] ?? null,
          kills: killedBy.reduce((s, i) => s + (b.perChar[i].kills ?? 0), 0),
          bestPercent: maxOf(killedBy.map((i) => b.perChar[i].bestPercent)),
          medianPercent: maxOf(killedBy.map((i) => b.perChar[i].medianPercent)),
        };
      });
      const ceBy = t.perChar.flatMap((x, i) => (x?.cuttingEdge ? [i] : []));
      const killed = bosses.filter((b) => b.killed).length;
      return {
        ...t,
        bosses,
        progress: { killed, total: bosses.length },
        cuttingEdge: ceBy.length > 0,
        cuttingEdgeAt: minOf(ceBy.map((i) => t.perChar[i].cuttingEdgeAt)),
        ceWorldRank: minOf(ceBy.map((i) => t.perChar[i].ceWorldRank)),
        ceHallOfFame: ceBy.some((i) => t.perChar[i].ceHallOfFame),
        ceGuild: ceBy.map((i) => t.perChar[i]).sort((a, b) => (a.ceWorldRank ?? Infinity) - (b.ceWorldRank ?? Infinity))[0]?.ceGuild ?? null,
        ceBy,
        firstKillAt: minOf(bosses.map((b) => b.firstKillAt)),
        lastKillAt: maxOf(bosses.map((b) => b.firstKillAt)),
        guilds: [...new Set(t.perChar.flatMap((x) => x?.guilds ?? []))],
      };
    });

  // Mythic+ seasons across all characters.
  const mplusMap = new Map();
  cvs.forEach((cv, i) => {
    for (const m of cv.mythicPlus ?? []) {
      let cm = mplusMap.get(m.zoneID);
      if (!cm) {
        cm = {
          zoneID: m.zoneID,
          name: m.name,
          expansion: m.expansion,
          expansionId: m.expansionId,
          order: m.order ?? 0,
          cutoffs: m.cutoffs ?? null,
          perChar: Array(n).fill(null),
        };
        mplusMap.set(m.zoneID, cm);
      }
      cm.order = Math.max(cm.order, m.order ?? 0);
      cm.cutoffs ??= m.cutoffs ?? null;
      cm.perChar[i] = {
        score: m.score,
        color: m.color ?? null,
        rank: m.rank ?? null,
        regionRank: m.regionRank ?? null,
        total: m.total ?? null,
        rankPercent: m.rankPercent ?? null,
        topPercent: m.topPercent ?? null,
        bracket: m.bracket ?? null,
        spec: m.spec ?? null,
        specs: m.specs ?? [],
        runs: m.runs ?? 0,
        cutoffs: m.cutoffs ?? null,
      };
    }
  });

  const mythicPlus = [...mplusMap.values()]
    .sort((a, b) => (b.order ?? 0) - (a.order ?? 0) || (b.expansionId ?? 0) - (a.expansionId ?? 0))
    .map((m) => {
      let bestIdx = -1;
      for (let i = 0; i < m.perChar.length; i++) {
        if (m.perChar[i] && (bestIdx === -1 || (m.perChar[i].score ?? 0) > (m.perChar[bestIdx].score ?? 0))) {
          bestIdx = i;
        }
      }
      const bestChar = bestIdx >= 0 ? m.perChar[bestIdx] : null;
      return {
        ...m,
        bestScore: bestChar?.score ?? null,
        bestColor: bestChar?.color ?? null,
        bestSpec: bestChar?.spec ?? null,
        bestSpecs: bestChar?.specs ?? [],
        bestClassID: bestIdx >= 0 ? characters[bestIdx]?.classID ?? null : null,
        bestTopPercent: minOf(m.perChar.map((pc) => pc?.topPercent)),
        bestRankPercent: maxOf(m.perChar.map((pc) => pc?.rankPercent)),
        bestBracket: bestChar?.bracket ?? null,
      };
    });

  // Guild history across all characters.
  const guilds = new Map();
  characters.forEach((c) => {
    for (const g of c.summary?.guilds ?? []) {
      const m = guilds.get(g.name) ?? { name: g.name, from: null, to: null, kills: 0, tiers: new Set(), characters: new Set() };
      m.from = minOf([m.from, g.from]);
      m.to = maxOf([m.to, g.to]);
      m.kills += g.kills;
      g.tiers.forEach((x) => m.tiers.add(x));
      m.characters.add(c.name);
      guilds.set(g.name, m);
    }
  });

  // Per-character overall parse averages & total kills across all tiers.
  characters.forEach((c, i) => {
    const killed = tiers.flatMap((t) => t.bosses.map((b) => b.perChar[i]).filter((x) => x?.killed));
    c.stats = {
      totalKills: killed.reduce((s, b) => s + (b.kills ?? 0), 0),
      bestAvg: avgOf(killed.map((b) => b.bestPercent)),
      medianAvg: avgOf(killed.map((b) => b.medianPercent)),
    };
  });

  const allKilledBosses = tiers.flatMap((t) => t.bosses.filter((b) => b.killed));

  return {
    characters,
    tiers,
    mythicPlus,
    summary: {
      characters: n,
      raidTiers: tiers.length,
      mythicBossesKilled: allKilledBosses.length,
      mythicBossesTotal: tiers.reduce((s, t) => s + t.progress.total, 0),
      totalKills: tiers.reduce((s, t) => s + t.bosses.reduce((x, b) => x + b.kills, 0), 0),
      cuttingEdges: tiers.filter((t) => t.cuttingEdge).length,
      hallOfFames: tiers.filter((t) => t.ceHallOfFame).length,
      bestWorldRank: minOf(tiers.map((t) => t.ceWorldRank)),
      bestAvg: avgOf(allKilledBosses.map((b) => b.bestPercent)),
      medianAvg: avgOf(allKilledBosses.map((b) => b.medianPercent)),
      expansions: [...new Set([...tiers.map((t) => t.expansion), ...mythicPlus.map((m) => m.expansion)])],
      mplusSeasons: mythicPlus.length,
      bestMplusScore: maxOf(mythicPlus.map((m) => m.bestScore)),
      bestMplusTopPercent: minOf(mythicPlus.map((m) => m.bestTopPercent)),
      firstKillAt: minOf(tiers.map((t) => t.firstKillAt)),
      lastKillAt: maxOf(tiers.map((t) => t.lastKillAt)),
      guilds: [...guilds.values()]
        .map((g) => ({ ...g, tiers: [...g.tiers], characters: [...g.characters] }))
        .sort((a, b) => (b.to ?? 0) - (a.to ?? 0)),
    },
  };
}
