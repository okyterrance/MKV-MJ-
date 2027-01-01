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

export function buildTrackedIndex(players) {
  const byPuuid = new Map();
  const byRiotId = new Map();
  for (const p of players || []) {
    if (p.active === false) continue;
    const rid = String(p.riotId || '').trim();
    if (!rid) continue;
    byRiotId.set(rid.toLowerCase(), p);
    if (p.puuid) byPuuid.set(String(p.puuid).trim(), p);
  }
  return { byPuuid, byRiotId };
}

export function matchTrackedPlayer(participant, index) {
  if (!participant) return null;
  if (participant.puuid && index.byPuuid.has(String(participant.puuid).trim())) {
    return index.byPuuid.get(String(participant.puuid).trim());
  }
  const rid = String(participant.riotId || '').trim().toLowerCase();
  if (rid && index.byRiotId.has(rid)) {
    return index.byRiotId.get(rid);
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

  for (const m of matches || []) {
    const participants = Array.isArray(m.participants) ? m.participants : [];
    const tracked = [];
    for (const p of participants) {
      const tp = matchTrackedPlayer(p, index);
      if (tp) {
        tracked.push({ ...p, canonicalRiotId: tp.riotId });
      }
    }
    if (tracked.length >= 2) {
      party.push({ ...m, trackedParticipants: tracked });
    } else if (tracked.length === 1) {
      solo.push({ ...m, trackedParticipants: tracked });
    }
  }

  return { party, solo, index };
}

export function computeLolStandings(players, partyMatches, minGamesThreshold = 5) {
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
      transmuteTotal: 0,
      transmuteGold: 0,
      transmutePrismatic: 0,
      transmuteChaos: 0,
      transmuteOther: 0,
      transmuteGames: 0,
      transmuteWins: 0,
      champs: new Map(),
    });
  }

  for (const m of partyMatches || []) {
    for (const p of m.participants || []) {
      const tp = matchTrackedPlayer(p, index);
      if (!tp || !map.has(tp.riotId)) continue;
      const st = map.get(tp.riotId);
      st.games += 1;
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

      if (dmg > st.maxDamage) {
        st.maxDamage = dmg;
        st.maxDamageChamp = p.championName || '';
        st.maxDamageDate = m.date || '';
      }

      let hadTransmute = false;
      for (const aug of p.augments || []) {
        if (isTransmuteAugment(aug)) {
          hadTransmute = true;
          st.transmuteTotal += 1;
          const t = getTransmuteType(aug);
          if (t === 'gold') st.transmuteGold += 1;
          else if (t === 'prismatic') st.transmutePrismatic += 1;
          else if (t === 'chaos') st.transmuteChaos += 1;
          else st.transmuteOther += 1;
        }
      }
      if (hadTransmute) {
        st.transmuteGames += 1;
        if (p.win) st.transmuteWins += 1;
      }

      const cname = p.championName || '?';
      if (!st.champs.has(cname)) {
        st.champs.set(cname, { name: cname, games: 0, wins: 0, totalDamage: 0 });
      }
      const cEntry = st.champs.get(cname);
      cEntry.games += 1;
      if (p.win) cEntry.wins += 1;
      cEntry.totalDamage += dmg;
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
    const topChamps = Array.from(st.champs.values())
      .sort((a, b) => b.games - a.games || b.totalDamage - a.totalDamage)
      .slice(0, 3);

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
      topChamps,
      qualified: g >= threshold,
      rank: null,
    };
  });

  const qualified = all
    .filter((p) => p.qualified)
    .sort((a, b) => {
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
  const transmuteCandidate = pickMax(allPlayed, (p) => p.transmuteTotal);
  const transmuteKing = transmuteCandidate && transmuteCandidate.transmuteTotal > 0 ? transmuteCandidate : null;

  const leader = qualified[0] || dmgKing || null;

  const statLeaders = {
    maxAvgDamage: allPlayed.length ? Math.max(...allPlayed.map((p) => p.avgDamage)) : 0,
    maxAvgDeaths: allPlayed.length ? Math.max(...allPlayed.map((p) => p.avgDeaths)) : 0,
    maxAvgTaken: allPlayed.length ? Math.max(...allPlayed.map((p) => p.avgDamageTaken)) : 0,
    maxTransmute: allPlayed.length ? Math.max(...allPlayed.map((p) => p.transmuteTotal)) : 0,
  };

  return {
    threshold,
    totalPartyMatches: partyMatches.length,
    trackedCount: all.length,
    leader,
    qualified,
    unqualified,
    allOrdered: [...qualified, ...unqualified],
    awards: {
      dmgKing,
      deathKing,
      tankKing,
      singleGameDmg,
      transmuteKing,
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
    ['排名', 'Riot ID', '資格', '開黑場數', '勝場', '敗場', '勝率', '場均傷害', '傷害佔比', '場均擊殺', '場均死亡', '場均助攻', 'KDA', '場均承傷', '單場最高傷', '質變次數'],
    ...standings.allOrdered.map((p) => [
      p.rank ?? '-',
      p.riotId,
      p.qualified ? '正式' : `未達 ${standings.threshold} 場`,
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
    ['日期時間', 'Game ID', '時長', '勝負', 'Riot ID', '英雄', '擊殺', '死亡', '助攻', '對英雄傷害', '傷害佔比', '承受傷害', '增幅裝置', '出裝'],
    ...list.flatMap((m) =>
      (m.trackedParticipants || []).map((p) => [
        m.dateTime || m.date,
        m.gameId,
        formatDuration(m.durationSec),
        p.win ? '勝' : '敗',
        p.canonicalRiotId || p.riotId,
        p.championName,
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
