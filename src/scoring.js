import * as XLSX from 'xlsx';

/**
 * Standings Calculation (purely from fan & attendance; handStats do NOT affect score):
 * - Attendance base = games * basePointsPerRound (default 4)
 * - Threshold T = attendanceThreshold (default 0.45)
 * - fan >= 0: fanPts = (fan / 10) * (att < T ? att / T : 1 + (att - T))
 * - fan < 0:  fanPts = (fan / 10) * (att > T ? Math.max(0.5, 1 - (att - T)) : 1)
 * - totalScore = round2(attendanceBase + fanPts)
 */
export function computeStandings(players, rounds, seasonConfig) {
  const basePts = Number(seasonConfig?.basePointsPerRound ?? 4);
  const threshold = Number(seasonConfig?.attendanceThreshold ?? 0.45);
  const hkdDivisor = Number(seasonConfig?.hkdDivisor ?? 3);

  const totalRounds = rounds.length;
  const statsMap = new Map();

  for (const p of players) {
    statsMap.set(p.name, {
      id: p.id,
      name: p.name,
      active: p.active !== false,
      order: p.order ?? 999,
      games: 0,
      roundWins: 0,
      fan: 0,
      maxWin: null,
      maxLose: null,
      // Pure statistical hand counters (excluded from score calculation)
      handWins: 0,
      selfDraw: 0,
      dealIn: 0,
      special: 0,
    });
  }

  for (const r of rounds) {
    const scores = r.scores || {};
    const handStats = r.handStats || {};

    for (const [playerName, rawVal] of Object.entries(scores)) {
      const val = Number(rawVal);
      if (Number.isNaN(val)) continue;
      if (!statsMap.has(playerName)) {
        statsMap.set(playerName, {
          id: `legacy-${playerName}`,
          name: playerName,
          active: true,
          order: 999,
          games: 0,
          roundWins: 0,
          fan: 0,
          maxWin: null,
          maxLose: null,
          handWins: 0,
          selfDraw: 0,
          dealIn: 0,
          special: 0,
        });
      }
      const st = statsMap.get(playerName);
      st.games += 1;
      st.fan += val;
      if (val > 0) st.roundWins += 1;
      if (st.maxWin === null || val > st.maxWin) st.maxWin = val;
      if (st.maxLose === null || val < st.maxLose) st.maxLose = val;

      const hs = handStats[playerName];
      if (hs && typeof hs === 'object') {
        st.handWins += Math.max(0, Number(hs.wins) || 0);
        st.selfDraw += Math.max(0, Number(hs.selfDraw) || 0);
        st.dealIn += Math.max(0, Number(hs.dealIn) || 0);
        st.special += Math.max(0, Number(hs.special) || 0);
      }
    }
  }

  const list = Array.from(statsMap.values())
    .filter((p) => p.active || p.games > 0)
    .map((p) => {
      const attendance = totalRounds > 0 ? p.games / totalRounds : 0;
      const winRate = p.games > 0 ? p.roundWins / p.games : 0;
      const avgFan = p.games > 0 ? p.fan / p.games : 0;
      const hkd = p.fan / hkdDivisor;
      const avgHkd = p.games > 0 ? hkd / p.games : 0;

      const attendancePoints = p.games * basePts;
      let multiplier = 1;
      if (totalRounds === 0 || p.games === 0) {
        multiplier = 0;
      } else if (p.fan >= 0) {
        multiplier = attendance < threshold ? attendance / threshold : 1 + (attendance - threshold);
      } else {
        multiplier = attendance > threshold ? Math.max(0.5, 1 - (attendance - threshold)) : 1;
      }

      const fanPoints = (p.fan / 10) * multiplier;
      const totalScore = round2(attendancePoints + fanPoints);

      return {
        ...p,
        fan: round2(p.fan),
        hkd: round2(hkd),
        attendance,
        winRate,
        avgFan: round2(avgFan),
        avgHkd: round2(avgHkd),
        totalScore,
        rank: 0,
      };
    });

  list.sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    if (b.fan !== a.fan) return b.fan - a.fan;
    if (b.games !== a.games) return b.games - a.games;
    return a.order - b.order;
  });

  list.forEach((item, idx) => {
    item.rank = idx + 1;
  });

  const bestSingleRound = list.reduce(
    (best, p) =>
      p.maxWin !== null && (best === null || p.maxWin > best.val)
        ? { name: p.name, val: p.maxWin }
        : best,
    null
  );

  const maxHandWins = Math.max(0, ...list.map((p) => p.handWins));
  const maxSelfDraw = Math.max(0, ...list.map((p) => p.selfDraw));
  const maxDealIn = Math.max(0, ...list.map((p) => p.dealIn));
  const maxSpecial = Math.max(0, ...list.map((p) => p.special));

  return {
    totalRounds,
    activeCount: list.length,
    leader: list.length > 0 && totalRounds > 0 ? list[0] : null,
    bestSingleRound,
    standings: list,
    handStatLeaders: { maxHandWins, maxSelfDraw, maxDealIn, maxSpecial },
  };
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function formatSigned(n, decimals = 0) {
  const num = Number(n) || 0;
  const fixed = decimals > 0 ? num.toFixed(decimals) : String(Math.round(num * 10) / 10);
  return num > 0 ? `+${fixed}` : fixed;
}

export function formatPct(ratio) {
  return `${((Number(ratio) || 0) * 100).toFixed(1)}%`;
}

export function exportSeasonExcel(seasonConfig, standingsResult, rounds, fanRules) {
  const wb = XLSX.utils.book_new();
  const names = standingsResult.standings.map((s) => s.name);

  // Sheet 1: Summary
  const summaryRows = [
    ['MK Village', `${seasonConfig.year}`, `每圈 +${seasonConfig.basePointsPerRound} 分`, `門檻 ${Math.round(seasonConfig.attendanceThreshold * 100)}%`],
    [],
    ['排名', '玩家', '總分', '總番數', 'HKD', '出賽次數', '出賽率', '勝率', '場均番數', '場均 HKD', 'Max Win', 'Max Lose', '食糊', '自摸', '出衝', '特別賞罰'],
    ...standingsResult.standings.map((p) => [
      p.rank,
      p.name,
      p.totalScore,
      p.fan,
      p.hkd,
      p.games,
      `${(p.attendance * 100).toFixed(1)}%`,
      `${(p.winRate * 100).toFixed(1)}%`,
      p.avgFan,
      p.avgHkd,
      p.maxWin ?? '-',
      p.maxLose ?? '-',
      p.handWins,
      p.selfDraw,
      p.dealIn,
      p.special,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Summary');

  // Sheet 2: Detail
  const sortedRounds = [...rounds].sort((a, b) => (a.roundNumber || 0) - (b.roundNumber || 0));
  const detailRows = [
    ['Date', ...names, 'Check', '牌局統計', 'Note'],
    ...sortedRounds.map((r) => {
      const vals = names.map((n) => (r.scores && r.scores[n] !== undefined ? r.scores[n] : ''));
      const sum = Object.values(r.scores || {}).reduce((acc, v) => acc + (Number(v) || 0), 0);
      const hsSummary = Object.entries(r.handStats || {})
        .map(([n, s]) => `${n}(糊${s.wins || 0}/摸${s.selfDraw || 0}/衝${s.dealIn || 0}/賞罰${s.special || 0})`)
        .join('; ');
      return [r.date, ...vals, round2(sum), hsSummary, r.note || ''];
    }),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detailRows), 'Detail');

  // Sheet 3: 番表
  const fanRows = [
    ['類型', '項目', '番數', '單位', '備註'],
    ...fanRules.map((f) => [f.category, f.name, f.fan, f.unit, f.remarks || '']),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(fanRows), '番表');

  XLSX.writeFile(wb, `MK_Village_${seasonConfig.year}.xlsx`);
}
