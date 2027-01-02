import * as XLSX from 'xlsx';

export function formatNumber(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

export function formatDecimal(n, digits = 1) {
  return (Number(n) || 0).toFixed(digits);
}

export function formatPct1(ratio) {
  return `${((Number(ratio) || 0) * 100).toFixed(1)}%`;
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function isTransmuteAugment(aug) {
  if (!aug) return false;
  if (aug.isTransmute) return true;
  const name = String(aug.name || '');
  return name.includes('質變') || name.includes('质变') || name.toLowerCase().includes('transmute');
}

export function getTransmuteType(aug) {
  if (!isTransmuteAugment(aug)) return '';
  if (aug.transmuteType) return aug.transmuteType;
  const name = String(aug.name || '');
  const lower = name.toLowerCase();
  if (name.includes('稜鏡') || name.includes('棱镜') || lower.includes('prismatic')) return 'prismatic';
  if (name.includes('大混亂') || name.includes('混沌') || lower.includes('chaos')) return 'chaos';
  if (name.includes('金') || lower.includes('gold')) return 'gold';
  if (name.includes('銀') || lower.includes('silver')) return 'silver';
  return 'other';
}

// Completed Enchanter / Heal-Shield / Utility Support item base IDs (id % 10000).
// Pure Tank items are deliberately excluded so Blitzcrank / tank supports do not qualify.
const SUPPORT_ITEM_BASE_IDS = new Set([
  6617, // 月之石再生裝置 (Moonstone Renewer)
  3504, // 熾灼魔器 (Ardent Censer)
  6616, // 流水之杖 (Staff of Flowing Water)
  3107, // 贖罪神石 (Redemption)
  3222, // 米凱爾的祝福 (Mikael's Blessing)
  6620, // 希利亞的迴響 (Echoes of Helia)
  6621, // 黎明核心 (Dawncore)
  2065, // 蘇瑞亞的戰歌 (Shurelya's Battlesong)
  4005, // 帝王命令 (Imperial Mandate)
  4011, // 花曉之劍 / 破曉之劍 (Sword of Blossoming Dawn)
]);

const SUPPORT_ITEM_KEYWORDS = [
  '月之石',
  '月石',
  '熾灼魔器',
  '流水之杖',
  '流水法杖',
  '贖罪神石',
  '救贖',
  '米凱爾',
  '希利亞',
  '赫利亞',
  '黎明核心',
  '破曉之核',
  '蘇瑞亞',
  '舒瑞亞',
  '帝王命令',
  '花曉之劍',
  '破曉之劍',
  '綻晨之劍',
  '綻放黎明',
  '聖歌冠冕',
  '低語頭環',
  'moonstone',
  'ardent censer',
  'staff of flowing water',
  'redemption',
  'mikael',
  'echoes of helia',
  'dawncore',
  'shurelya',
  'imperial mandate',
  'sword of blossoming dawn',
  'diadem of songs',
];

export function isSupportItem(item) {
  if (!item) return false;
  if (item.isSupport) return true;
  const baseId = Math.floor(Number(item.id) || 0) % 10000;
  if (SUPPORT_ITEM_BASE_IDS.has(baseId)) return true;
  const nameLower = String(item.name || '').toLowerCase();
  if (!nameLower) return false;
  return SUPPORT_ITEM_KEYWORDS.some((kw) => nameLower.includes(kw));
}

export function countSupportItems(participant) {
  const items = Array.isArray(participant?.items) ? participant.items : [];
  let count = 0;
  for (const it of items) {
    if (isSupportItem(it)) count += 1;
  }
  return count;
}

export function hasProteinShakeAugment(participant) {
  const augments = Array.isArray(participant?.augments) ? participant.augments : [];
  return augments.some((aug) => {
    const name = String(aug?.name || '');
    const lower = name.toLowerCase();
    return (
      name.includes('蛋白飲') ||
      name.includes('蛋白饮') ||
      name.includes('蛋白奶昔') ||
      lower.includes('protein shake')
    );
  });
}

/**
 * Weakness score rule per team:
 * - Games under 8:00 (<= 7:59) are excluded from weakness scoring.
 * - Win: highest-damage 1 player on the team gets -1 point (floored at -3);
 *        lowest-damage 1 player on the team gets +1 point.
 * - Loss: lowest-damage 2 players on the team get +1 point.
 * - Support exemption: >= 2 Support items OR picked Protein Shake (蛋白飲) augment
 *   exempts from +1 (0 points), without shifting upward to the next rank.
 */
export const SUPPORT_ITEM_MIN_COUNT = 2;
export const MIN_SCORING_DURATION_SEC = 480; // 8:00; games <= 7:59 are excluded from weakness scoring

export function annotateMatchPenalties(match) {
  const rawParticipants = Array.isArray(match?.participants) ? match.participants : [];
  const durationSec = Number(match?.durationSec) || 0;
  const shortGameUnscored = durationSec > 0 && durationSec < MIN_SCORING_DURATION_SEC;
  const teams = new Map();

  rawParticipants.forEach((p, idx) => {
    const tid = Number(p.teamId) === 200 ? 200 : 100;
    if (!teams.has(tid)) teams.set(tid, []);
    teams.get(tid).push({ p, idx });
  });

  const metaByIndex = new Map();

  for (const members of teams.values()) {
    const descSorted = [...members].sort(
      (a, b) => (Number(b.p.damageToChampions) || 0) - (Number(a.p.damageToChampions) || 0)
    );
    const dmgRankByIdx = new Map();
    descSorted.forEach((m, rankIdx) => {
      dmgRankByIdx.set(m.idx, rankIdx + 1);
    });

    const ascSorted = [...members].sort(
      (a, b) => (Number(a.p.damageToChampions) || 0) - (Number(b.p.damageToChampions) || 0)
    );
    const teamWon = Boolean(members[0]?.p?.win);
    const bottomSlots = teamWon ? 1 : 2;
    const cutoffIdx = Math.min(bottomSlots, ascSorted.length) - 1;
    const cutoffDmg = cutoffIdx >= 0 ? Number(ascSorted[cutoffIdx].p.damageToChampions) || 0 : -1;
    const topDmg = descSorted.length > 0 ? Number(descSorted[0].p.damageToChampions) || 0 : -1;

    for (const { p, idx } of members) {
      const supportItemCount = countSupportItems(p);
      const hasProteinShake = hasProteinShakeAugment(p);
      const isSupport = supportItemCount >= SUPPORT_ITEM_MIN_COUNT || hasProteinShake;
      const dmg = Number(p.damageToChampions) || 0;
      const isTopDmgWin = !shortGameUnscored && teamWon && descSorted.length > 1 && dmg === topDmg;
      const inBottomSlot = !shortGameUnscored && ascSorted.length > 0 && dmg <= cutoffDmg && !isTopDmgWin;
      const supportExempt = inBottomSlot && isSupport;

      let penaltyPoints = 0;
      if (!shortGameUnscored) {
        if (isTopDmgWin) {
          penaltyPoints = -1;
        } else if (inBottomSlot && !isSupport) {
          penaltyPoints = 1;
        }
      }

      metaByIndex.set(idx, {
        supportItemCount,
        isSupport,
        supportExempt,
        isTopDmgWin,
        shortGameUnscored,
        penaltyPoints,
        teamDmgRank: dmgRankByIdx.get(idx) || 0,
      });
    }
  }

  const participants = rawParticipants.map((p, idx) => ({
    ...p,
    ...(metaByIndex.get(idx) || {
      supportItemCount: 0,
      isSupport: false,
      supportExempt: false,
      isTopDmgWin: false,
      shortGameUnscored,
      penaltyPoints: 0,
      teamDmgRank: 0,
    }),
  }));

  return { ...match, shortGameUnscored, participants };
}

export const MIN_PARTY_PLAYERS = 4;

export function normalizeRiotIdKey(riotId) {
  return String(riotId || '')
    .trim()
    .replace(/\s*#\s*/g, '#')
    .toLowerCase();
}

export function buildTrackedIndex(players) {
  const byPuuid = new Map();
  const byRiotId = new Map();
  for (const p of players || []) {
    if (p.active === false) continue;
    const rid = String(p.riotId || '').trim();
    if (!rid) continue;
    const key = normalizeRiotIdKey(rid);
    if (key) byRiotId.set(key, p);
    if (p.puuid) byPuuid.set(String(p.puuid).trim(), p);
  }
  return { byPuuid, byRiotId };
}

export function matchTrackedPlayer(participant, index) {
  if (!participant) return null;
  if (participant.puuid && index.byPuuid.has(String(participant.puuid).trim())) {
    return index.byPuuid.get(String(participant.puuid).trim());
  }
  const key = normalizeRiotIdKey(participant.riotId);
  if (key && index.byRiotId.has(key)) {
    return index.byRiotId.get(key);
  }
  return null;
}

export function filterMatchesByPeriod(matches, period) {
  if (!period || period === 'ALL') return matches || [];
  return (matches || []).filter((m) => String(m.year || m.date?.slice(0, 4) || '') === String(period));
}

export function classifyMatches(matches, players) {
  const index = buildTrackedIndex(players);
  const party = [];
  const solo = [];

  for (const rawMatch of matches || []) {
    const m = annotateMatchPenalties(rawMatch);
    const tracked = [];
    const trackedByTeam = { 100: 0, 200: 0 };
    for (const p of m.participants) {
      const tp = matchTrackedPlayer(p, index);
      if (tp) {
        tracked.push({ ...p, canonicalRiotId: tp.riotId });
        const tid = Number(p.teamId) === 200 ? 200 : 100;
        trackedByTeam[tid] += 1;
      }
    }
    const maxSameTeam = Math.max(trackedByTeam[100], trackedByTeam[200]);
    if (maxSameTeam >= MIN_PARTY_PLAYERS) {
      party.push({ ...m, trackedParticipants: tracked, partySize: maxSameTeam });
    } else if (tracked.length >= 1) {
      solo.push({ ...m, trackedParticipants: tracked, partySize: maxSameTeam });
    }
  }

  return { party, solo, index };
}

export const MIN_PENALTY_FLOOR = -3;

export function computeLolStandings(players, partyMatches, minGamesThreshold = 5, sortBy = 'penalty') {
  const threshold = Math.max(1, Math.floor(Number(minGamesThreshold) || 5));
  const index = buildTrackedIndex(players);
  const map = new Map();

  for (const p of players || []) {
    if (p.active === false) continue;
    map.set(p.riotId, {
      id: p.id,
      riotId: p.riotId,
      order: p.order ?? 999,
      games: 0,
      scoredGames: 0,
      shortUnscoredGames: 0,
      wins: 0,
      losses: 0,
      kills: 0,
      deaths: 0,
      assists: 0,
      totalDamage: 0,
      totalDamageShare: 0,
      totalDamageTaken: 0,
      maxDamage: 0,
      maxDamageChamp: '',
      maxDamageDate: '',
      maxDeaths: 0,
      maxDeathsChamp: '',
      maxDeathsDate: '',
      maxTaken: 0,
      maxTakenChamp: '',
      maxTakenDate: '',
      maxKills: 0,
      maxKillsChamp: '',
      maxKillsDate: '',
      penaltyPoints: 0,
      penaltyAdded: 0,
      carryReduced: 0,
      supportExemptCount: 0,
      supportGames: 0,
      transmuteTotal: 0,
      transmuteGold: 0,
      transmutePrismatic: 0,
      transmuteChaos: 0,
      transmuteOther: 0,
      transmuteGames: 0,
      transmuteWins: 0,
      champs: new Map(),
      augMap: new Map(),
      history: [],
    });
  }

  // Sort chronologically so the -3 minimum floor caps running banked carry credits accurately
  const chronologicalMatches = [...(partyMatches || [])].sort(
    (a, b) => (Number(a.gameCreation) || 0) - (Number(b.gameCreation) || 0)
  );

  for (const rawMatch of chronologicalMatches) {
    const m = rawMatch.participants?.[0]?.teamDmgRank !== undefined ? rawMatch : annotateMatchPenalties(rawMatch);
    const isShortUnscored = Boolean(m.shortGameUnscored);
    for (const p of m.participants || []) {
      const tp = matchTrackedPlayer(p, index);
      if (!tp || !map.has(tp.riotId)) continue;
      const st = map.get(tp.riotId);
      st.games += 1;
      if (isShortUnscored) st.shortUnscoredGames += 1;
      else st.scoredGames += 1;
      if (p.win) st.wins += 1;
      else st.losses += 1;

      const kills = Number(p.kills) || 0;
      const deaths = Number(p.deaths) || 0;
      const assists = Number(p.assists) || 0;
      const dmg = Number(p.damageToChampions) || 0;
      const share = Number(p.damageShare) || 0;
      const taken = Number(p.damageTaken) || 0;

      st.kills += kills;
      st.deaths += deaths;
      st.assists += assists;
      st.totalDamage += dmg;
      st.totalDamageShare += share;
      st.totalDamageTaken += taken;
      const pts = isShortUnscored ? 0 : Number(p.penaltyPoints) || 0;
      let appliedDelta = 0;
      if (pts > 0) {
        st.penaltyAdded += pts;
        st.penaltyPoints += pts;
        appliedDelta = pts;
      } else if (pts < 0) {
        const nextScore = Math.max(MIN_PENALTY_FLOOR, st.penaltyPoints + pts);
        const reduced = Math.max(0, st.penaltyPoints - nextScore);
        st.carryReduced += reduced;
        st.penaltyPoints = nextScore;
        appliedDelta = -reduced;
      }
      if (p.supportExempt) st.supportExemptCount += 1;
      if (p.isSupport) st.supportGames += 1;

      if (dmg > st.maxDamage) {
        st.maxDamage = dmg;
        st.maxDamageChamp = p.championName || '';
        st.maxDamageDate = m.date || '';
      }
      if (deaths > st.maxDeaths) {
        st.maxDeaths = deaths;
        st.maxDeathsChamp = p.championName || '';
        st.maxDeathsDate = m.date || '';
      }
      if (taken > st.maxTaken) {
        st.maxTaken = taken;
        st.maxTakenChamp = p.championName || '';
        st.maxTakenDate = m.date || '';
      }
      if (kills > st.maxKills) {
        st.maxKills = kills;
        st.maxKillsChamp = p.championName || '';
        st.maxKillsDate = m.date || '';
      }

      let hadTransmute = false;
      for (const aug of p.augments || []) {
        const isTm = isTransmuteAugment(aug);
        if (isTm) {
          hadTransmute = true;
          st.transmuteTotal += 1;
          const t = getTransmuteType(aug);
          if (t === 'gold') st.transmuteGold += 1;
          else if (t === 'prismatic') st.transmutePrismatic += 1;
          else if (t === 'chaos') st.transmuteChaos += 1;
          else st.transmuteOther += 1;
        }
        const aName = aug.name || `增幅 #${aug.id}`;
        if (!st.augMap.has(aName)) {
          st.augMap.set(aName, {
            id: aug.id,
            name: aName,
            rarity: aug.rarity || 'silver',
            isTransmute: isTm,
            picks: 0,
            wins: 0,
            totalDamage: 0,
          });
        }
        const aEntry = st.augMap.get(aName);
        aEntry.picks += 1;
        if (p.win) aEntry.wins += 1;
        aEntry.totalDamage += dmg;
      }
      if (hadTransmute) {
        st.transmuteGames += 1;
        if (p.win) st.transmuteWins += 1;
      }

      const cname = p.championName || '?';
      if (!st.champs.has(cname)) {
        st.champs.set(cname, {
          name: cname,
          games: 0,
          wins: 0,
          kills: 0,
          deaths: 0,
          assists: 0,
          totalDamage: 0,
        });
      }
      const cEntry = st.champs.get(cname);
      cEntry.games += 1;
      if (p.win) cEntry.wins += 1;
      cEntry.kills += kills;
      cEntry.deaths += deaths;
      cEntry.assists += assists;
      cEntry.totalDamage += dmg;

      st.history.push({
        gameId: m.gameId,
        gameCreation: m.gameCreation,
        date: m.date || '',
        dateTime: m.dateTime || m.date || '',
        durationSec: Number(m.durationSec) || 0,
        win: Boolean(p.win),
        championName: cname,
        kills,
        deaths,
        assists,
        damageToChampions: dmg,
        damageShare: share,
        damageTaken: taken,
        teamDmgRank: p.teamDmgRank || 0,
        penaltyPoints: pts,
        appliedDelta,
        cumulativeScore: st.penaltyPoints,
        supportExempt: Boolean(p.supportExempt),
        isSupport: Boolean(p.isSupport),
        shortGameUnscored: isShortUnscored,
        augments: Array.isArray(p.augments) ? p.augments : [],
        items: Array.isArray(p.items) ? p.items : [],
      });
    }
  }

  const all = Array.from(map.values()).map((st) => {
    const g = st.games;
    const avgDamage = g > 0 ? st.totalDamage / g : 0;
    const avgDamageShare = g > 0 ? st.totalDamageShare / g : 0;
    const avgDamageTaken = g > 0 ? st.totalDamageTaken / g : 0;
    const avgKills = g > 0 ? st.kills / g : 0;
    const avgDeaths = g > 0 ? st.deaths / g : 0;
    const avgAssists = g > 0 ? st.assists / g : 0;
    const kda = st.deaths > 0 ? (st.kills + st.assists) / st.deaths : st.kills + st.assists;
    const winRate = g > 0 ? st.wins / g : 0;
    const penaltyRate = g > 0 ? st.penaltyPoints / g : 0;

    const champStats = Array.from(st.champs.values())
      .map((c) => ({
        ...c,
        winRate: c.games > 0 ? c.wins / c.games : 0,
        avgDamage: c.games > 0 ? c.totalDamage / c.games : 0,
        avgKills: c.games > 0 ? c.kills / c.games : 0,
        avgDeaths: c.games > 0 ? c.deaths / c.games : 0,
        avgAssists: c.games > 0 ? c.assists / c.games : 0,
        kda: c.deaths > 0 ? (c.kills + c.assists) / c.deaths : c.kills + c.assists,
      }))
      .sort((a, b) => b.games - a.games || b.avgDamage - a.avgDamage);

    const topChamps = champStats.slice(0, 3);

    const personalAugments = Array.from(st.augMap.values())
      .map((a) => ({
        ...a,
        winRate: a.picks > 0 ? a.wins / a.picks : 0,
        avgDamage: a.picks > 0 ? a.totalDamage / a.picks : 0,
      }))
      .sort((a, b) => b.picks - a.picks || b.winRate - a.winRate || a.name.localeCompare(b.name));

    const recentMatches = [...st.history].reverse().slice(0, 10);

    return {
      ...st,
      avgDamage,
      avgDamageShare,
      avgDamageTaken,
      avgKills,
      avgDeaths,
      avgAssists,
      kda,
      winRate,
      penaltyRate,
      topChamps,
      champStats,
      personalAugments,
      recentMatches,
      transmuteWinRate: st.transmuteGames > 0 ? st.transmuteWins / st.transmuteGames : 0,
      qualified: g >= threshold,
      rank: null,
    };
  });

  const qualified = all
    .filter((p) => p.qualified)
    .sort((a, b) => {
      if (sortBy === 'penalty') {
        if (b.penaltyPoints !== a.penaltyPoints) return b.penaltyPoints - a.penaltyPoints;
        if (b.penaltyRate !== a.penaltyRate) return b.penaltyRate - a.penaltyRate;
        if (a.avgDamage !== b.avgDamage) return a.avgDamage - b.avgDamage;
        return a.order - b.order;
      }
      if (b.avgDamage !== a.avgDamage) return b.avgDamage - a.avgDamage;
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      if (b.games !== a.games) return b.games - a.games;
      return a.order - b.order;
    });

  qualified.forEach((p, idx) => {
    p.rank = idx + 1;
  });

  const unqualified = all
    .filter((p) => !p.qualified)
    .sort((a, b) => {
      if (sortBy === 'penalty' && b.penaltyPoints !== a.penaltyPoints) {
        return b.penaltyPoints - a.penaltyPoints;
      }
      if (b.games !== a.games) return b.games - a.games;
      if (b.avgDamage !== a.avgDamage) return b.avgDamage - a.avgDamage;
      return a.order - b.order;
    });

  const playedPool = qualified.length > 0 ? qualified : all.filter((p) => p.games > 0);
  const allPlayed = all.filter((p) => p.games > 0);

  const pickMax = (pool, fn) =>
    pool.reduce((best, item) => (best === null || fn(item) > fn(best) ? item : best), null);

  const dmgKing = pickMax(playedPool, (p) => p.avgDamage);
  const deathKing = pickMax(playedPool, (p) => p.avgDeaths);
  const tankKing = pickMax(playedPool, (p) => p.avgDamageTaken);
  const singleGameDmg = pickMax(allPlayed, (p) => p.maxDamage);
  const singleGameDeaths = pickMax(allPlayed, (p) => p.maxDeaths);
  const singleGameTaken = pickMax(allPlayed, (p) => p.maxTaken);
  const singleGameKills = pickMax(allPlayed, (p) => p.maxKills);
  const penaltyCandidate = pickMax(allPlayed, (p) => p.penaltyPoints);
  const penaltyKing = penaltyCandidate && penaltyCandidate.penaltyPoints > 0 ? penaltyCandidate : null;
  const transmuteCandidate = pickMax(allPlayed, (p) => p.transmuteTotal);
  const transmuteKing = transmuteCandidate && transmuteCandidate.transmuteTotal > 0 ? transmuteCandidate : null;

  const leader = qualified[0] || (sortBy === 'penalty' ? penaltyKing : dmgKing) || null;

  const statLeaders = {
    maxPenaltyPoints: allPlayed.length ? Math.max(...allPlayed.map((p) => p.penaltyPoints)) : 0,
    maxAvgDamage: allPlayed.length ? Math.max(...allPlayed.map((p) => p.avgDamage)) : 0,
    maxAvgDeaths: allPlayed.length ? Math.max(...allPlayed.map((p) => p.avgDeaths)) : 0,
    maxAvgTaken: allPlayed.length ? Math.max(...allPlayed.map((p) => p.avgDamageTaken)) : 0,
    maxTransmute: allPlayed.length ? Math.max(...allPlayed.map((p) => p.transmuteTotal)) : 0,
  };

  return {
    threshold,
    sortBy,
    totalPartyMatches: partyMatches.length,
    trackedCount: all.length,
    leader,
    qualified,
    unqualified,
    allOrdered: [...qualified, ...unqualified],
    awards: {
      penaltyKing,
      dmgKing,
      deathKing,
      tankKing,
      transmuteKing,
      singleGameDmg,
      singleGameDeaths,
      singleGameTaken,
      singleGameKills,
    },
    statLeaders,
  };
}

export function computeAugmentStats(players, matches, filterRiotId = 'ALL') {
  const index = buildTrackedIndex(players);
  const playerMap = new Map();
  const augMap = new Map();

  for (const p of players || []) {
    if (p.active === false) continue;
    playerMap.set(p.riotId, {
      riotId: p.riotId,
      order: p.order ?? 999,
      games: 0,
      transmuteTotal: 0,
      transmuteGold: 0,
      transmutePrismatic: 0,
      transmuteChaos: 0,
      transmuteOther: 0,
      transmuteGames: 0,
      transmuteWins: 0,
    });
  }

  for (const m of matches || []) {
    for (const p of m.participants || []) {
      const tp = matchTrackedPlayer(p, index);
      if (!tp || !playerMap.has(tp.riotId)) continue;
      const pst = playerMap.get(tp.riotId);
      pst.games += 1;

      let hadTransmute = false;
      for (const aug of p.augments || []) {
        const isTm = isTransmuteAugment(aug);
        const tmType = getTransmuteType(aug);
        if (isTm) {
          hadTransmute = true;
          pst.transmuteTotal += 1;
          if (tmType === 'gold') pst.transmuteGold += 1;
          else if (tmType === 'prismatic') pst.transmutePrismatic += 1;
          else if (tmType === 'chaos') pst.transmuteChaos += 1;
          else pst.transmuteOther += 1;
        }

        if (filterRiotId !== 'ALL' && tp.riotId !== filterRiotId) continue;
        const key = aug.name || `增幅 #${aug.id}`;
        if (!augMap.has(key)) {
          augMap.set(key, {
            id: aug.id,
            name: key,
            rarity: aug.rarity || 'silver',
            isTransmute: isTm,
            transmuteType: tmType,
            picks: 0,
            wins: 0,
          });
        }
        const entry = augMap.get(key);
        entry.picks += 1;
        if (p.win) entry.wins += 1;
      }

      if (hadTransmute) {
        pst.transmuteGames += 1;
        if (p.win) pst.transmuteWins += 1;
      }
    }
  }

  const transmuteRanking = Array.from(playerMap.values())
    .map((p) => ({
      ...p,
      transmuteWinRate: p.transmuteGames > 0 ? p.transmuteWins / p.transmuteGames : 0,
    }))
    .sort((a, b) => {
      if (b.transmuteTotal !== a.transmuteTotal) return b.transmuteTotal - a.transmuteTotal;
      if (b.games !== a.games) return b.games - a.games;
      return a.order - b.order;
    });

  const maxTransmute = transmuteRanking.length ? Math.max(...transmuteRanking.map((p) => p.transmuteTotal)) : 0;
  const maxGold = transmuteRanking.length ? Math.max(...transmuteRanking.map((p) => p.transmuteGold)) : 0;
  const maxPrismatic = transmuteRanking.length ? Math.max(...transmuteRanking.map((p) => p.transmutePrismatic)) : 0;
  const maxChaos = transmuteRanking.length ? Math.max(...transmuteRanking.map((p) => p.transmuteChaos)) : 0;

  const augments = Array.from(augMap.values())
    .map((a) => ({
      ...a,
      winRate: a.picks > 0 ? a.wins / a.picks : 0,
    }))
    .sort((a, b) => b.picks - a.picks || b.winRate - a.winRate || a.name.localeCompare(b.name));

  return {
    transmuteRanking,
    transmuteLeaders: { maxTransmute, maxGold, maxPrismatic, maxChaos },
    augments,
  };
}

export function exportLolExcel(period, standings, partyMatches, soloMatches, augmentStats) {
  const wb = XLSX.utils.book_new();
  const label = period === 'ALL' ? 'All' : period;

  // Sheet 1: 開黑排名
  const rankRows = [
    ['排名', 'Riot ID', '資格', '弱者分數', '加分(+1)', '最高傷減分(-1)', 'SUP豁免', '開黑場數', '勝場', '敗場', '勝率', '場均傷害', '傷害佔比', '場均擊殺', '場均死亡', '場均助攻', 'KDA', '場均承傷', '單場最高傷', '質變次數'],
    ...standings.allOrdered.map((p) => [
      p.rank ?? '-',
      p.riotId,
      p.qualified ? '正式' : `未達 ${standings.threshold} 場`,
      p.penaltyPoints,
      p.penaltyAdded || 0,
      p.carryReduced || 0,
      p.supportExemptCount,
      p.games,
      p.wins,
      p.losses,
      formatPct1(p.winRate),
      Math.round(p.avgDamage),
      formatPct1(p.avgDamageShare),
      Number(p.avgKills.toFixed(1)),
      Number(p.avgDeaths.toFixed(1)),
      Number(p.avgAssists.toFixed(1)),
      Number(p.kda.toFixed(2)),
      Math.round(p.avgDamageTaken),
      p.maxDamage,
      p.transmuteTotal,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rankRows), '開黑排名');

  // Helper to flatten match rows for tracked players
  const buildMatchRows = (list) => [
    ['日期時間', 'Game ID', '時長', '勝負', 'Riot ID', '英雄', '隊內輸出排名', '弱者分數', 'SUP豁免', '擊殺', '死亡', '助攻', '對英雄傷害', '傷害佔比', '承受傷害', '增幅裝置', '出裝'],
    ...list.flatMap((m) =>
      (m.trackedParticipants || []).map((p) => [
        m.dateTime || m.date,
        m.gameId,
        formatDuration(m.durationSec),
        p.win ? '勝' : '敗',
        p.canonicalRiotId || p.riotId,
        p.championName,
        p.teamDmgRank || '',
        m.shortGameUnscored ? '不計分(<8:00)' : p.penaltyPoints > 0 ? '+1' : p.penaltyPoints < 0 ? '-1' : '0',
        p.supportExempt ? 'SUP 豁免' : p.isSupport ? 'SUP' : '',
        p.kills,
        p.deaths,
        p.assists,
        p.damageToChampions,
        formatPct1(p.damageShare),
        p.damageTaken,
        (p.augments || []).map((a) => a.name).join(' / '),
        (p.items || []).map((i) => i.name).join(' / '),
      ])
    ),
  ];

  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(buildMatchRows(partyMatches)), '開黑紀錄');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(buildMatchRows(soloMatches)), '單排紀錄');

  // Sheet 4: 質變統計
  const tmRows = [
    ['Riot ID', '場數', '總質變', '金級', '稜鏡', '大混亂', '其他', '有質變勝率'],
    ...augmentStats.transmuteRanking.map((p) => [
      p.riotId,
      p.games,
      p.transmuteTotal,
      p.transmuteGold,
      p.transmutePrismatic,
      p.transmuteChaos,
      p.transmuteOther,
      p.transmuteGames > 0 ? formatPct1(p.transmuteWinRate) : '-',
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(tmRows), '質變統計');

  // Sheet 5: 熱門增幅
  const augRows = [
    ['增幅裝置', '稀有度', '質變', '選取次數', '勝場', '勝率'],
    ...augmentStats.augments.map((a) => [
      a.name,
      a.rarity === 'prismatic' ? '稜鏡' : a.rarity === 'gold' ? '金級' : '銀級',
      a.isTransmute ? '是' : '',
      a.picks,
      a.wins,
      formatPct1(a.winRate),
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(augRows), '熱門增幅');

  XLSX.writeFile(wb, `MK_Village_LoL_${label}.xlsx`);
}
