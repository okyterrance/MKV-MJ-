import * as XLSX from 'xlsx';

/**
 * Enhanced Scheme B Scoring Formula (2027 摸文風聯定案):
 * - Attendance Base Points = games * basePointsPerRound (default 4)
 * - Threshold T = attendanceThreshold (default 0.45)
 * - Positive total fan (fan >= 0):
 *     if att < T:  fanPts = (fan / 10) * (att / T)
 *     if att >= T: fanPts = (fan / 10) * (1 + (att - T))
 * - Negative total fan (fan < 0):
 *     if att > T:  fanPts = (fan / 10) * Math.max(0.5, 1 - (att - T))
 *     else:        fanPts = (fan / 10)
 * - Total Score = round(attendanceBase + fanPts, 2)
 */
export function computeStandings(players, rounds, seasonConfig) {
  const basePts = Number(seasonConfig?.basePointsPerRound ?? 4);
  const threshold = Number(seasonConfig?.attendanceThreshold ?? 0.45);
  const hkdDivisor = Number(seasonConfig?.hkdDivisor ?? 3);
  const topZoneCount = Number(seasonConfig?.topZoneCount ?? 4);
  const relegationCount = Number(seasonConfig?.relegationCount ?? 2);

  const totalRounds = rounds.length;

  const statsMap = new Map();
  for (const p of players) {
    statsMap.set(p.name, {
      id: p.id,
      name: p.name,
      team: p.team || '待定',
      active: p.active !== false,
      order: p.order ?? 999,
      games: 0,
      wins: 0,
      fan: 0,
      maxWin: null,
      maxLose: null,
    });
  }

  for (const r of rounds) {
    const scores = r.scores || {};
    for (const [playerName, rawVal] of Object.entries(scores)) {
      const val = Number(rawVal);
      if (Number.isNaN(val)) continue;
      if (!statsMap.has(playerName)) {
        statsMap.set(playerName, {
          id: `legacy-${playerName}`,
          name: playerName,
          team: '待定',
          active: true,
          order: 999,
          games: 0,
          wins: 0,
          fan: 0,
          maxWin: null,
          maxLose: null,
        });
      }
      const st = statsMap.get(playerName);
      st.games += 1;
      st.fan += val;
      if (val > 0) st.wins += 1;
      if (st.maxWin === null || val > st.maxWin) st.maxWin = val;
      if (st.maxLose === null || val < st.maxLose) st.maxLose = val;
    }
  }

  const list = Array.from(statsMap.values())
    .filter((p) => p.active || p.games > 0)
    .map((p) => {
      const attendance = totalRounds > 0 ? p.games / totalRounds : 0;
      const winRate = p.games > 0 ? p.wins / p.games : 0;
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
        attendancePoints: round2(attendancePoints),
        fanPoints: round2(fanPoints),
        multiplier: round2(multiplier),
        totalScore,
        rank: 0,
        zone: 'danger',
      };
    });

  // Sort by Total Score desc, then Total Fan desc, then Games desc, then Order asc
  list.sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    if (b.fan !== a.fan) return b.fan - a.fan;
    if (b.games !== a.games) return b.games - a.games;
    return a.order - b.order;
  });

  const totalCount = list.length;
  const effectiveTop = Math.min(topZoneCount, totalCount);
  const effectiveRel = totalCount > effectiveTop ? Math.min(relegationCount, totalCount - effectiveTop) : 0;
  const relStart = totalCount - effectiveRel + 1;

  list.forEach((item, idx) => {
    const rank = idx + 1;
    item.rank = rank;
    if (rank <= effectiveTop) {
      item.zone = 'top';
    } else if (effectiveRel > 0 && rank >= relStart) {
      item.zone = 'relegation';
    } else {
      item.zone = 'danger';
    }
  });

  const activePlayersWithGames = list.filter((x) => x.games > 0);
  const meanAttendance =
    list.length > 0 ? list.reduce((acc, x) => acc + x.attendance, 0) / list.length : 0;
  const bestSingleRound = list.reduce(
    (best, p) => (p.maxWin !== null && (best === null || p.maxWin > best.val) ? { name: p.name, val: p.maxWin } : best),
    null
  );

  return {
    totalRounds,
    meanAttendance,
    activeCount: list.length,
    playedCount: activePlayersWithGames.length,
    leader: list.length > 0 && totalRounds > 0 ? list[0] : null,
    bestSingleRound,
    standings: list,
    zones: {
      top: list.filter((x) => x.zone === 'top'),
      danger: list.filter((x) => x.zone === 'danger'),
      relegation: list.filter((x) => x.zone === 'relegation'),
    },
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
    ['摸文風聯', `${seasonConfig.year} 賽季結算`, `每圈底分 +${seasonConfig.basePointsPerRound}`, `達標門檻 ${Math.round(seasonConfig.attendanceThreshold * 100)}%`],
    [],
    ['排名', '分區', '玩家', '球隊', '總分', '出勤底分', '番數分', '總番數', '金額 (HKD)', '出賽次數', '出賽率', '勝率', '場均番數', '場均獲利', 'Max Win', 'Max Lose'],
    ...standingsResult.standings.map((p) => [
      p.rank,
      p.zone === 'top' ? '頂尖聯賽區' : p.zone === 'danger' ? '危險區' : '準備降班區',
      p.name,
      p.team,
      p.totalScore,
      p.attendancePoints,
      p.fanPoints,
      p.fan,
      p.hkd,
      p.games,
      `${(p.attendance * 100).toFixed(1)}%`,
      `${(p.winRate * 100).toFixed(1)}%`,
      p.avgFan,
      p.avgHkd,
      p.maxWin ?? '-',
      p.maxLose ?? '-',
    ]),
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  // Sheet 2: Detail
  const sortedRounds = [...rounds].sort((a, b) => (a.roundNumber || 0) - (b.roundNumber || 0));
  const detailRows = [
    ['Date', ...names, 'Check Sum', 'Note'],
    ...sortedRounds.map((r) => {
      const vals = names.map((n) => (r.scores && r.scores[n] !== undefined ? r.scores[n] : ''));
      const sum = Object.values(r.scores || {}).reduce((acc, v) => acc + (Number(v) || 0), 0);
      return [r.date, ...vals, round2(sum), r.note || ''];
    }),
  ];
  const wsDetail = XLSX.utils.aoa_to_sheet(detailRows);
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Detail');

  // Sheet 3: 番表
  const fanRows = [
    ['類型', '項目', '番數', '單位', '備註'],
    ...fanRules.map((f) => [f.category, f.name, f.fan, f.unit, f.remarks || '']),
  ];
  const wsFan = XLSX.utils.aoa_to_sheet(fanRows);
  XLSX.utils.book_append_sheet(wb, wsFan, '番表');

  XLSX.writeFile(wb, `MKV_MJ_${seasonConfig.year}.xlsx`);
}
