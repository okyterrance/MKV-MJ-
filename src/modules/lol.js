import { escapeHtml } from './mahjong.js';
import {
  classifyMatches,
  computeAugmentStats,
  computeLolStandings,
  filterMatchesByPeriod,
  formatDecimal,
  formatDuration,
  formatNumber,
  formatPct1,
  isSupportItem,
  isTransmuteAugment,
  matchTrackedPlayer,
} from '../lolScoring.js';

function rarityLabel(rarity) {
  if (rarity === 'prismatic') return '稜鏡';
  if (rarity === 'gold') return '金';
  return '銀';
}

function formatSyncTime(iso) {
  if (!iso) return '未同步';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('zh-HK', {
      timeZone: 'Asia/Hong_Kong',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function renderPeriodSegmented(activePeriod) {
  const opts = [
    { id: '2027', label: '2027' },
    { id: '2026', label: '2026' },
    { id: 'ALL', label: '全部' },
  ];
  return `
    <div class="segmented" role="group" aria-label="年份切換">
      ${opts
        .map(
          (o) => `
        <button type="button" class="segmented-btn ${activePeriod === o.id ? 'is-active' : ''}" data-action="switch-lol-period" data-period="${o.id}">
          ${o.label}
        </button>
      `
        )
        .join('')}
    </div>
  `;
}

function renderAugmentTags(augments) {
  if (!augments || augments.length === 0) {
    return `<span class="lol-muted">—</span>`;
  }
  return `
    <div class="lol-aug-list">
      ${augments
        .map((aug) => {
          const isTm = isTransmuteAugment(aug);
          const r = aug.rarity === 'prismatic' ? 'prismatic' : aug.rarity === 'gold' ? 'gold' : 'silver';
          return `
            <span class="lol-aug-tag is-${r} ${isTm ? 'is-transmute' : ''}">
              <span class="lol-aug-tier">${rarityLabel(r)}</span>
              <span>${escapeHtml(aug.name)}</span>
            </span>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderItemTags(items) {
  if (!items || items.length === 0) return '';
  return `
    <div class="lol-item-list">
      ${items
        .map((it) => {
          const sup = isSupportItem(it);
          return `<span class="lol-item-tag ${sup ? 'is-support-item' : ''}">${escapeHtml(it.name)}</span>`;
        })
        .join('')}
    </div>
  `;
}

function renderStandingRow(state, p, sortBy) {
  const isLeader = p.rank === 1 && p.games > 0;
  const isExpanded = state.lolExpandedPlayers.has(p.riotId);
  const topChampsText =
    p.topChamps && p.topChamps.length > 0
      ? p.topChamps.map((c) => `${c.name} (${c.games})`).join(' · ')
      : '—';

  const scoreTone = p.penaltyPoints > 0 ? 'val-neg' : p.penaltyPoints < 0 ? 'val-pos' : '';
  const penaltyCol = `
    <div class="score-total tabular ${scoreTone}">${p.games > 0 ? `${p.penaltyPoints} 分` : '—'}</div>
    ${p.carryReduced > 0 || p.supportExemptCount > 0 ? `<div class="cell-secondary tabular">${[p.carryReduced > 0 ? `最高傷 -${p.carryReduced}` : '', p.supportExemptCount > 0 ? `SUP豁免 ${p.supportExemptCount}` : ''].filter(Boolean).join(' · ')}</div>` : ''}
  `;

  const dmgCol = `
    <div class="score-total tabular">${p.games > 0 ? formatNumber(p.avgDamage) : '—'}</div>
    ${p.games > 0 ? `<div class="cell-secondary tabular">${formatPct1(p.avgDamageShare)}</div>` : ''}
  `;

  return `
    <div class="ledger-item ${isLeader ? 'is-leader' : ''}">
      <button type="button" class="ledger-row-main" data-action="toggle-lol-player" data-riot-id="${escapeHtml(p.riotId)}" aria-expanded="${isExpanded}">
        <div class="player-identity">
          <span class="rank-num tabular">${p.rank ?? '—'}</span>
          <span class="player-name">${escapeHtml(p.riotId)}</span>
        </div>
        <div class="ledger-col-att align-right">
          <div class="cell-primary tabular">${p.games} 場</div>
          <div class="cell-secondary tabular">${p.games > 0 ? formatPct1(p.winRate) : '—'}</div>
        </div>
        <div class="ledger-col-fan align-right">
          ${
            sortBy === 'penalty'
              ? `
            <div class="cell-primary tabular">${p.games > 0 ? formatNumber(p.avgDamage) : '—'} 傷</div>
            <div class="cell-secondary tabular">死 ${p.games > 0 ? formatDecimal(p.avgDeaths, 1) : '—'} · ${p.games > 0 ? formatDecimal(p.kda, 2) : '—'} KDA</div>
          `
              : `
            <div class="cell-primary tabular ${scoreTone}">${p.games > 0 ? `${p.penaltyPoints} 分` : '—'}</div>
            <div class="cell-secondary tabular">死 ${p.games > 0 ? formatDecimal(p.avgDeaths, 1) : '—'} · ${p.games > 0 ? formatDecimal(p.kda, 2) : '—'} KDA</div>
          `
          }
        </div>
        <div class="ledger-col-score align-right">
          ${sortBy === 'penalty' ? penaltyCol : dmgCol}
        </div>
      </button>
      ${
        isExpanded
          ? `
        <div class="ledger-detail">
          <div class="detail-grid">
            <div>
              <div class="detail-stat-label">低輸出分</div>
              <div class="detail-stat-val tabular ${scoreTone}">${p.penaltyPoints} 分（+${p.penaltyAdded || 0} / -${p.carryReduced || 0}）</div>
            </div>
            <div>
              <div class="detail-stat-label">SUP 豁免</div>
              <div class="detail-stat-val tabular">${p.supportExemptCount} 次</div>
            </div>
            <div>
              <div class="detail-stat-label">勝 / 敗</div>
              <div class="detail-stat-val tabular">${p.wins} 勝 ${p.losses} 敗</div>
            </div>
            <div>
              <div class="detail-stat-label">場均擊殺 / 死亡 / 助攻</div>
              <div class="detail-stat-val tabular">${formatDecimal(p.avgKills)} / ${formatDecimal(p.avgDeaths)} / ${formatDecimal(p.avgAssists)}</div>
            </div>
            <div>
              <div class="detail-stat-label">場均承傷</div>
              <div class="detail-stat-val tabular">${formatNumber(p.avgDamageTaken)}</div>
            </div>
            <div>
              <div class="detail-stat-label">單場最高傷害</div>
              <div class="detail-stat-val tabular">${p.maxDamage > 0 ? `${formatNumber(p.maxDamage)}${p.maxDamageChamp ? ` (${escapeHtml(p.maxDamageChamp)})` : ''}` : '—'}</div>
            </div>
            <div>
              <div class="detail-stat-label">隊內傷害佔比</div>
              <div class="detail-stat-val tabular">${p.games > 0 ? formatPct1(p.avgDamageShare) : '—'}</div>
            </div>
            <div>
              <div class="detail-stat-label">質變次數</div>
              <div class="detail-stat-val tabular">${p.transmuteTotal} 次</div>
            </div>
            <div style="grid-column: 1 / -1;">
              <div class="detail-stat-label">常用英雄</div>
              <div class="detail-stat-val">${escapeHtml(topChampsText)}</div>
            </div>
          </div>
        </div>
      `
          : ''
      }
    </div>
  `;
}

function renderStandingsTab(state, standings) {
  const { awards, statLeaders, sortBy } = standings;

  const awardCards = [
    {
      label: '最高分（最戇鳩）',
      player: awards.penaltyKing?.riotId || '—',
      val: awards.penaltyKing ? `${awards.penaltyKing.penaltyPoints} 分` : '—',
      isNeg: Boolean(awards.penaltyKing),
    },
    {
      label: '輸出王',
      player: awards.dmgKing?.riotId || '—',
      val: awards.dmgKing ? `${formatNumber(awards.dmgKing.avgDamage)} / 場` : '—',
    },
    {
      label: '送頭王',
      player: awards.deathKing?.riotId || '—',
      val: awards.deathKing ? `${formatDecimal(awards.deathKing.avgDeaths, 1)} 死 / 場` : '—',
    },
    {
      label: '承傷王',
      player: awards.tankKing?.riotId || '—',
      val: awards.tankKing ? `${formatNumber(awards.tankKing.avgDamageTaken)} / 場` : '—',
    },
    {
      label: '單場最高傷',
      player: awards.singleGameDmg?.riotId || '—',
      val: awards.singleGameDmg
        ? `${formatNumber(awards.singleGameDmg.maxDamage)}${awards.singleGameDmg.maxDamageChamp ? ` · ${awards.singleGameDmg.maxDamageChamp}` : ''}`
        : '—',
    },
    {
      label: '質變狂魔',
      player: awards.transmuteKing?.riotId || '—',
      val: awards.transmuteKing ? `${awards.transmuteKing.transmuteTotal} 次` : '—',
    },
  ];

  return `
    <div class="toolbar-row">
      ${renderPeriodSegmented(state.lolPeriod)}
      <button type="button" class="btn btn-outline btn-sm" data-action="export-lol-excel">匯出 Excel</button>
    </div>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">排名</h2>
        <div class="segmented" role="group" aria-label="排序方式">
          <button type="button" class="segmented-btn ${sortBy === 'penalty' ? 'is-active' : ''}" data-action="switch-lol-sort" data-sort="penalty">低輸出分</button>
          <button type="button" class="segmented-btn ${sortBy === 'avgDamage' ? 'is-active' : ''}" data-action="switch-lol-sort" data-sort="avgDamage">場均傷害</button>
        </div>
      </div>
      ${
        standings.allOrdered.length === 0
          ? `<div class="editorial-card" style="color: var(--text-tertiary);">暫無追蹤玩家</div>`
          : `
        <div class="ledger-card">
          <div class="ledger-head">
            <div>排名 / 玩家</div>
            <div class="align-right">場數 / 勝率</div>
            <div class="align-right">${sortBy === 'penalty' ? '場均傷害 / 死亡' : '低輸出分 / 死亡'}</div>
            <div class="align-right">${sortBy === 'penalty' ? '低輸出分' : '場均傷害'}</div>
          </div>
          ${
            standings.qualified.length > 0
              ? standings.qualified.map((p) => renderStandingRow(state, p, sortBy)).join('')
              : `<div class="lol-empty-row">暫未有玩家達 ${standings.threshold} 場門檻</div>`
          }
          ${
            standings.unqualified.length > 0
              ? `
            <div class="lol-divider-row">未達門檻（&lt; ${standings.threshold} 場）</div>
            ${standings.unqualified.map((p) => renderStandingRow(state, p, sortBy)).join('')}
          `
              : ''
          }
        </div>
      `
      }
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">趣味榜單</h2>
      </div>
      <div class="lol-awards-grid">
        ${awardCards
          .map(
            (c) => `
          <div class="lol-award-card ${c.isNeg ? 'is-neg' : ''}">
            <div class="lol-award-label">${escapeHtml(c.label)}</div>
            <div class="lol-award-player">${escapeHtml(c.player)}</div>
            <div class="lol-award-val tabular">${escapeHtml(c.val)}</div>
          </div>
        `
          )
          .join('')}
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">數據總覽</h2>
      </div>
      <div class="stats-ledger">
        <div class="stats-head">
          <div>玩家</div>
          <div class="align-right">低輸出分</div>
          <div class="align-right">場均傷害</div>
          <div class="align-right">場均死亡</div>
          <div class="align-right">質變</div>
        </div>
        ${standings.allOrdered
          .map(
            (p) => `
          <div class="stats-row">
            <div class="stats-player-cell">${escapeHtml(p.riotId)}</div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">低輸出分</span>
              <span class="stats-cell-num tabular ${statLeaders.maxPenaltyPoints > 0 && p.penaltyPoints === statLeaders.maxPenaltyPoints ? 'val-neg' : p.penaltyPoints < 0 ? 'val-pos' : ''}">${p.games > 0 ? p.penaltyPoints : '—'}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">場均傷害</span>
              <span class="stats-cell-num tabular ${statLeaders.maxAvgDamage > 0 && p.avgDamage === statLeaders.maxAvgDamage ? 'is-top' : ''}">${p.games > 0 ? formatNumber(p.avgDamage) : '—'}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">場均死亡</span>
              <span class="stats-cell-num tabular ${statLeaders.maxAvgDeaths > 0 && p.avgDeaths === statLeaders.maxAvgDeaths ? 'is-top' : ''}">${p.games > 0 ? formatDecimal(p.avgDeaths, 1) : '—'}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">質變</span>
              <span class="stats-cell-num tabular ${statLeaders.maxTransmute > 0 && p.transmuteTotal === statLeaders.maxTransmute ? 'is-top' : ''}">${p.transmuteTotal}</span>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">計分規則</h2>
      </div>
      <div class="formula-box">
        <div><strong>低輸出分（越高分越戇鳩 · 2027 年起計 · 須 ≥ 4 位名單內玩家同隊）</strong></div>
        <ul>
          <li>勝場：隊內輸出最高（第 1 名）-1 分；輸出最低（第 5 名）+1 分</li>
          <li>敗場：隊內輸出最低兩位（第 4、第 5 名）各 +1 分</li>
          <li>Support 豁免：出 ≥ 3 件輔助裝（軟輔／治療護盾裝，坦克裝不計）不加分，亦不順延累及上一名</li>
        </ul>
      </div>
    </section>
  `;
}

function renderParticipantRow(p, isTracked) {
  const winCls = p.win ? 'is-win' : 'is-loss';
  const kdaText = `${p.kills} / ${p.deaths} / ${p.assists}`;
  const penaltyBadge =
    p.penaltyPoints > 0
      ? `<span class="lol-penalty-badge tabular">+1 分</span>`
      : p.penaltyPoints < 0
        ? `<span class="lol-carry-badge tabular">-1 分</span>`
        : '';
  const supBadge = p.supportExempt
    ? `<span class="lol-sup-badge is-exempt">SUP 豁免</span>`
    : p.isSupport
      ? `<span class="lol-sup-badge">SUP</span>`
      : '';

  return `
    <div class="lol-player-row ${isTracked ? 'is-tracked' : ''}">
      <div class="lol-player-top">
        <div class="lol-player-id">
          <span class="lol-wl-badge ${winCls}">${p.win ? '勝' : '敗'}</span>
          ${penaltyBadge}
          ${supBadge}
          <span class="lol-champ-name">${escapeHtml(p.championName)}</span>
          <span class="lol-riot-id">${escapeHtml(p.canonicalRiotId || p.riotId)}</span>
        </div>
        <div class="lol-player-metrics tabular">
          <span class="lol-metric-kda">${kdaText}</span>
          <span class="lol-metric-dmg">傷 <strong>${formatNumber(p.damageToChampions)}</strong> (${formatPct1(p.damageShare)})</span>
          <span class="lol-metric-taken">承 ${formatNumber(p.damageTaken)}</span>
        </div>
      </div>
      <div class="lol-player-extras">
        ${renderAugmentTags(p.augments)}
        ${renderItemTags(p.items)}
      </div>
    </div>
  `;
}

function renderMatchListTab(state, matches, trackedIndex, title, filterKey) {
  const filterVal = state[filterKey] || 'ALL';
  const filtered =
    filterVal === 'ALL'
      ? matches
      : matches.filter((m) =>
          (m.trackedParticipants || []).some((p) => (p.canonicalRiotId || p.riotId) === filterVal)
        );

  return `
    <div class="toolbar-row">
      ${renderPeriodSegmented(state.lolPeriod)}
      <span class="tabular" style="font-size:14px; font-weight:600; color:var(--text-secondary);">共 ${filtered.length} 場</span>
    </div>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">${escapeHtml(title)}</h2>
        <select class="select" style="width:auto; min-width:170px;" data-action="filter-lol-player" data-filter-key="${filterKey}" aria-label="篩選玩家">
          <option value="ALL" ${filterVal === 'ALL' ? 'selected' : ''}>全部（${matches.length}）</option>
          ${(state.lolPlayers || [])
            .map(
              (p) =>
                `<option value="${escapeHtml(p.riotId)}" ${filterVal === p.riotId ? 'selected' : ''}>${escapeHtml(p.riotId)}</option>`
            )
            .join('')}
        </select>
      </div>

      ${
        filtered.length === 0
          ? `<div class="editorial-card" style="color: var(--text-tertiary);">暫無紀錄</div>`
          : `
        <div class="lol-match-list">
          ${filtered
            .map((m) => {
              const isExpanded = state.lolExpandedMatches.has(m.gameId);
              const friends = m.trackedParticipants || [];
              const partySize = m.partySize || friends.length;
              const blueTeam = (m.participants || []).filter((p) => p.teamId === 100);
              const redTeam = (m.participants || []).filter((p) => p.teamId === 200);
              const blueWin = blueTeam[0]?.win;
              const redWin = redTeam[0]?.win;

              return `
                <article class="lol-match-card">
                  <div class="lol-match-head">
                    <div class="lol-match-meta">
                      <span class="round-date tabular">${escapeHtml(m.dateTime || m.date)}</span>
                      <span class="round-meta tabular">${formatDuration(m.durationSec)}</span>
                      <span class="round-meta">${partySize >= 4 ? `${partySize} 人開黑` : partySize === 1 ? '單排' : `${partySize} 人散排`}</span>
                    </div>
                    <div class="lol-match-actions">
                      <button type="button" class="btn btn-outline btn-sm" data-action="toggle-lol-match" data-game-id="${escapeHtml(m.gameId)}" aria-expanded="${isExpanded}">
                        ${isExpanded ? '收合全場' : '展開全場 10 人'}
                      </button>
                    </div>
                  </div>

                  ${
                    !isExpanded
                      ? `
                    <div class="lol-match-body">
                      ${friends.map((p) => renderParticipantRow(p, true)).join('')}
                    </div>
                  `
                      : `
                    <div class="lol-match-body">
                      <div class="lol-team-block">
                        <div class="lol-team-label ${blueWin ? 'is-win' : 'is-loss'}">藍隊 · ${blueWin ? '勝' : '敗'}</div>
                        ${blueTeam
                          .map((p) => {
                            const tp = matchTrackedPlayer(p, trackedIndex);
                            return renderParticipantRow(tp ? { ...p, canonicalRiotId: tp.riotId } : p, Boolean(tp));
                          })
                          .join('')}
                      </div>
                      <div class="lol-team-block">
                        <div class="lol-team-label ${redWin ? 'is-win' : 'is-loss'}">紅隊 · ${redWin ? '勝' : '敗'}</div>
                        ${redTeam
                          .map((p) => {
                            const tp = matchTrackedPlayer(p, trackedIndex);
                            return renderParticipantRow(tp ? { ...p, canonicalRiotId: tp.riotId } : p, Boolean(tp));
                          })
                          .join('')}
                      </div>
                    </div>
                  `
                  }
                </article>
              `;
            })
            .join('')}
        </div>
      `
      }
    </section>
  `;
}

export function renderLolAugmentListHtml(state, augments) {
  const kw = String(state.lolAugSearch || '').trim().toLowerCase();
  const filter = state.lolAugRarity || 'ALL';

  const filtered = (augments || []).filter((a) => {
    const matchRarity =
      filter === 'ALL' ||
      (filter === 'TRANSMUTE' && a.isTransmute) ||
      a.rarity === filter;
    const matchKw = !kw || a.name.toLowerCase().includes(kw);
    return matchRarity && matchKw;
  });

  if (filtered.length === 0) {
    return `<div class="fan-row"><div style="color:var(--text-tertiary);">找不到項目</div></div>`;
  }

  return filtered
    .map((a) => {
      const r = a.rarity === 'prismatic' ? 'prismatic' : a.rarity === 'gold' ? 'gold' : 'silver';
      return `
        <div class="fan-row">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span class="lol-aug-tag is-${r} ${a.isTransmute ? 'is-transmute' : ''}">
              <span class="lol-aug-tier">${rarityLabel(r)}</span>
              <span>${escapeHtml(a.name)}</span>
            </span>
          </div>
          <div class="lol-aug-stat-val tabular">
            <strong>${a.picks} 次</strong>
            <span class="cell-secondary" style="margin-left:10px;">${formatPct1(a.winRate)}</span>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderAugmentsTab(state, augmentStats) {
  const leaders = augmentStats.transmuteLeaders;
  const rarityChips = [
    { id: 'ALL', label: '全部' },
    { id: 'TRANSMUTE', label: '只看質變' },
    { id: 'prismatic', label: '稜鏡' },
    { id: 'gold', label: '金級' },
    { id: 'silver', label: '銀級' },
  ];

  return `
    <div class="toolbar-row">
      <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
        ${renderPeriodSegmented(state.lolPeriod)}
        <div class="segmented" role="group" aria-label="場次範圍">
          <button type="button" class="segmented-btn ${state.lolAugScope === 'party' ? 'is-active' : ''}" data-action="switch-lol-aug-scope" data-scope="party">開黑</button>
          <button type="button" class="segmented-btn ${state.lolAugScope === 'all' ? 'is-active' : ''}" data-action="switch-lol-aug-scope" data-scope="all">全部</button>
        </div>
      </div>
      <select class="select" style="width:auto; min-width:170px;" data-action="filter-lol-player" data-filter-key="lolAugPlayer" aria-label="篩選玩家">
        <option value="ALL" ${state.lolAugPlayer === 'ALL' ? 'selected' : ''}>全部玩家</option>
        ${(state.lolPlayers || [])
          .map(
            (p) =>
              `<option value="${escapeHtml(p.riotId)}" ${state.lolAugPlayer === p.riotId ? 'selected' : ''}>${escapeHtml(p.riotId)}</option>`
          )
          .join('')}
      </select>
    </div>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">質變排行榜</h2>
      </div>
      <div class="stats-ledger">
        <div class="stats-head">
          <div>玩家</div>
          <div class="align-right">總質變</div>
          <div class="align-right">金級</div>
          <div class="align-right">稜鏡</div>
          <div class="align-right">大混亂</div>
        </div>
        ${augmentStats.transmuteRanking
          .map(
            (p) => `
          <div class="stats-row">
            <div class="stats-player-cell">
              ${escapeHtml(p.riotId)}
              ${p.transmuteGames > 0 ? `<span class="cell-secondary tabular" style="margin-left:8px;">勝率 ${formatPct1(p.transmuteWinRate)}</span>` : ''}
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">總質變</span>
              <span class="stats-cell-num tabular ${leaders.maxTransmute > 0 && p.transmuteTotal === leaders.maxTransmute ? 'is-top' : ''}">${p.transmuteTotal}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">金級</span>
              <span class="stats-cell-num tabular ${leaders.maxGold > 0 && p.transmuteGold === leaders.maxGold ? 'is-top' : ''}">${p.transmuteGold}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">稜鏡</span>
              <span class="stats-cell-num tabular ${leaders.maxPrismatic > 0 && p.transmutePrismatic === leaders.maxPrismatic ? 'is-top' : ''}">${p.transmutePrismatic}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">大混亂</span>
              <span class="stats-cell-num tabular ${leaders.maxChaos > 0 && p.transmuteChaos === leaders.maxChaos ? 'is-top' : ''}">${p.transmuteChaos}</span>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">熱門增幅裝置</h2>
      </div>
      <div class="fan-filter-bar">
        <input
          id="lol-aug-search-input"
          class="input"
          type="search"
          placeholder="搜尋增幅裝置..."
          value="${escapeHtml(state.lolAugSearch)}"
        />
        <div class="chip-group">
          ${rarityChips
            .map(
              (c) => `
            <button type="button" class="player-chip ${state.lolAugRarity === c.id ? 'is-selected' : ''}" data-action="select-lol-aug-rarity" data-rarity="${c.id}">
              ${c.label}
            </button>
          `
            )
            .join('')}
        </div>
      </div>
      <div id="lol-aug-list-container" class="fan-list">
        ${renderLolAugmentListHtml(state, augmentStats.augments)}
      </div>
    </section>
  `;
}

function renderSettingsTab(state, partyCount, soloCount) {
  const cfg = state.lolConfig || { minGamesThreshold: 5, syncToken: '', lastSyncAt: '', lastSyncSummary: '' };
  const origin = window.location.origin;

  return `
    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">追蹤玩家名單</h2>
      </div>
      <div class="editorial-card">
        <div class="roster-list">
          ${
            (state.lolPlayers || []).length === 0
              ? `<span style="color:var(--text-tertiary);">暫無玩家</span>`
              : (state.lolPlayers || [])
                  .map(
                    (p) => `
                <span class="roster-pill">
                  <span>${escapeHtml(p.riotId)}</span>
                  <button type="button" class="roster-remove-btn" data-action="delete-lol-player" data-player-id="${escapeHtml(p.id)}" aria-label="移除 ${escapeHtml(p.riotId)}">×</button>
                </span>
              `
                  )
                  .join('')
          }
        </div>
        <form id="add-lol-player-form" class="inline-add-row">
          <input
            id="new-lol-riot-id"
            class="input"
            type="text"
            maxlength="80"
            placeholder="Riot ID（例：名稱#TAG）"
            value="${escapeHtml(state.newLolRiotId)}"
            required
          />
          <button type="submit" class="btn btn-primary">加入</button>
        </form>
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">排名門檻</h2>
      </div>
      <form id="lol-config-form" class="editorial-card">
        <div class="form-grid" style="grid-template-columns: minmax(0, 260px);">
          <div class="field">
            <label class="field-label" for="lol-min-games">正式排名最低場數</label>
            <input id="lol-min-games" name="minGamesThreshold" class="input tabular" type="number" step="1" min="1" max="100" value="${cfg.minGamesThreshold || 5}" required />
          </div>
        </div>
        <button type="submit" class="btn btn-dark">儲存</button>
      </form>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">Mac 同步</h2>
      </div>
      <div class="editorial-card">
        <div class="detail-grid" style="margin-bottom: 20px;">
          <div>
            <div class="detail-stat-label">上次同步</div>
            <div class="detail-stat-val tabular">${escapeHtml(formatSyncTime(cfg.lastSyncAt))}</div>
          </div>
          <div>
            <div class="detail-stat-label">狀態</div>
            <div class="detail-stat-val">${escapeHtml(cfg.lastSyncSummary || '—')}</div>
          </div>
          <div>
            <div class="detail-stat-label">開黑場數（≥4人）</div>
            <div class="detail-stat-val tabular">${partyCount}</div>
          </div>
          <div>
            <div class="detail-stat-label">散排場數（1–3人）</div>
            <div class="detail-stat-val tabular">${soloCount}</div>
          </div>
        </div>

        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <a href="/api/lol/sync-script/command" class="btn btn-primary" download="MKV_Sync_LoL.command">下載同步檔 (.command)</a>
          <button type="button" class="btn btn-outline" data-action="copy-lol-sync-cmd" data-origin="${escapeHtml(origin)}">複製終端機指令</button>
          <button type="button" class="btn btn-ghost" data-action="rotate-lol-token">重設 Token</button>
        </div>
      </div>
    </section>
  `;
}

export function renderLolView(state) {
  const allMatches = state.lolMatches || [];
  const periodMatches = filterMatchesByPeriod(allMatches, state.lolPeriod);
  const { party, solo, index } = classifyMatches(periodMatches, state.lolPlayers || []);
  const allClassified = classifyMatches(allMatches, state.lolPlayers || []);

  const threshold = state.lolConfig?.minGamesThreshold || 5;
  const sortBy = state.lolSortBy || 'penalty';
  const standings = computeLolStandings(state.lolPlayers || [], party, threshold, sortBy);
  const augPool = state.lolAugScope === 'all' ? [...party, ...solo] : party;
  const augmentStats = computeAugmentStats(state.lolPlayers || [], augPool, state.lolAugPlayer || 'ALL');

  let bodyHtml = '';
  if (state.lolTab === 'standings') {
    bodyHtml = renderStandingsTab(state, standings);
  } else if (state.lolTab === 'party') {
    bodyHtml = renderMatchListTab(state, party, index, '開黑紀錄', 'lolPartyPlayer');
  } else if (state.lolTab === 'solo') {
    bodyHtml = renderMatchListTab(state, solo, index, '散排紀錄', 'lolSoloPlayer');
  } else if (state.lolTab === 'augments') {
    bodyHtml = renderAugmentsTab(state, augmentStats);
  } else if (state.lolTab === 'settings') {
    bodyHtml = renderSettingsTab(state, allClassified.party.length, allClassified.solo.length);
  }

  return {
    standings,
    party,
    solo,
    augmentStats,
    html: `
      <section class="hero-band">
        <div class="container">
          <div class="hero-top">
            <h1 class="hero-title">英雄聯盟 · 大混戰</h1>
            <div class="hero-cta-group">
              <button type="button" class="btn btn-primary" data-action="switch-lol-tab" data-tab="party">開黑紀錄</button>
              <button type="button" class="btn btn-outline-dark" data-action="switch-lol-tab" data-tab="augments">增幅統計</button>
            </div>
          </div>

          <div class="kpi-rail">
            <div class="kpi-item">
              <div class="kpi-label">開黑場數</div>
              <div class="kpi-value tabular">${standings.totalPartyMatches}</div>
            </div>
            <div class="kpi-item">
              <div class="kpi-label">最高分（最戇鳩）</div>
              <div class="kpi-value is-highlight">${standings.awards.penaltyKing ? `${escapeHtml(standings.awards.penaltyKing.riotId.split('#')[0])} · ${standings.awards.penaltyKing.penaltyPoints}分` : '—'}</div>
            </div>
            <div class="kpi-item">
              <div class="kpi-label">輸出榜首</div>
              <div class="kpi-value">${standings.awards.dmgKing ? escapeHtml(standings.awards.dmgKing.riotId.split('#')[0]) : '—'}</div>
            </div>
            <div class="kpi-item">
              <div class="kpi-label">單場最高傷害</div>
              <div class="kpi-value tabular">${standings.awards.singleGameDmg ? formatNumber(standings.awards.singleGameDmg.maxDamage) : '—'}</div>
            </div>
          </div>
        </div>
      </section>

      <main class="main-content">
        <div class="container">
          ${state.toast ? `<div class="notice-banner ${state.toast.type === 'error' ? 'is-error' : ''}" role="status">${escapeHtml(state.toast.text)}</div>` : ''}
          ${bodyHtml}
        </div>
      </main>
    `,
  };
}
