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

function shortName(riotId) {
  return String(riotId || '—').split('#')[0] || '—';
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

function renderPeriodSegmented() {
  return `<span class="tabular" style="font-size:14px; font-weight:800; color:var(--text-secondary);">2027 賽季</span>`;
}

function renderWeaknessPill(score, hasGames = true) {
  if (!hasGames) return `<span class="metric-pill is-neutral tabular">—</span>`;
  const cls = score > 0 ? 'is-neg' : score < 0 ? 'is-pos' : 'is-neutral';
  const sign = score > 0 ? `+${score}` : `${score}`;
  return `<span class="metric-pill ${cls} tabular">${sign} 分</span>`;
}

function renderWinRatePill(winRate, hasGames = true) {
  if (!hasGames) return `<span class="metric-pill is-neutral tabular">—</span>`;
  const cls = winRate >= 0.5 ? 'is-pos' : 'is-neg';
  return `<span class="metric-pill ${cls} tabular">${formatPct1(winRate)}</span>`;
}

function renderAugmentTag(aug, assets) {
  const isTm = isTransmuteAugment(aug);
  const r = aug.rarity === 'prismatic' ? 'prismatic' : aug.rarity === 'gold' ? 'gold' : 'silver';
  const iconUrl = assets?.augments?.[String(aug.id || '')] || '';
  const iconHtml = iconUrl
    ? `<img class="lol-aug-icon" src="${escapeHtml(iconUrl)}" alt="" loading="lazy" onerror="this.remove()" />`
    : '';
  return `
    <span class="lol-aug-tag is-${r} ${isTm ? 'is-transmute' : ''}">
      ${iconHtml}
      <span class="lol-aug-tier">${rarityLabel(r)}</span>
      <span>${escapeHtml(aug.name)}</span>
    </span>
  `;
}

function renderAugmentTags(augments, assets) {
  if (!augments || augments.length === 0) {
    return `<span class="lol-muted">—</span>`;
  }
  return `
    <div class="lol-aug-list">
      ${augments.map((aug) => renderAugmentTag(aug, assets)).join('')}
    </div>
  `;
}

function renderItemTags(items, assets) {
  if (!items || items.length === 0) return '';
  return `
    <div class="lol-item-list">
      ${items
        .map((it) => {
          const sup = isSupportItem(it);
          const iconUrl =
            assets?.items?.[String(it.id || '')] ||
            assets?.items?.[String(Math.floor(Number(it.id) || 0) % 10000)] ||
            '';
          const iconHtml = iconUrl
            ? `<img class="lol-item-icon" src="${escapeHtml(iconUrl)}" alt="" loading="lazy" onerror="this.remove()" />`
            : '';
          return `<span class="lol-item-tag ${sup ? 'is-support-item' : ''}">${iconHtml}<span>${escapeHtml(it.name)}</span></span>`;
        })
        .join('')}
    </div>
  `;
}

function renderScoreTrendSvg(history) {
  if (!history || history.length === 0) {
    return `<div class="lol-muted" style="padding:28px 0; text-align:center;">暫無對戰走勢</div>`;
  }
  const pts = history.slice(-24);
  const W = 460;
  const H = 190;
  const padL = 34;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = pts.map((d) => d.cumulativeScore);
  const minVal = Math.min(-3, ...vals, 0);
  const maxVal = Math.max(3, ...vals, 1);
  const range = Math.max(1, maxVal - minVal);

  const xOf = (i) => (pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW);
  const yOf = (v) => padT + ((maxVal - v) / range) * plotH;

  const yZero = yOf(0);
  const yFloor = yOf(-3);
  const polyPoints = pts.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.cumulativeScore).toFixed(1)}`).join(' ');
  const areaPath =
    pts.length > 1
      ? `M ${xOf(0).toFixed(1)},${yZero.toFixed(1)} ` +
        pts.map((d, i) => `L ${xOf(i).toFixed(1)},${yOf(d.cumulativeScore).toFixed(1)}`).join(' ') +
        ` L ${xOf(pts.length - 1).toFixed(1)},${yZero.toFixed(1)} Z`
      : '';

  const ticks = Array.from(new Set([maxVal, 0, minVal])).sort((a, b) => b - a);
  const firstDate = (pts[0].date || '').slice(5);
  const midDate = pts.length > 2 ? (pts[Math.floor(pts.length / 2)].date || '').slice(5) : '';
  const lastDate = (pts[pts.length - 1].date || '').slice(5);

  return `
    <svg class="trend-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="弱者分數走勢圖">
      <defs>
        <linearGradient id="mkvScoreFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#9e632b" stop-opacity="0.22" />
          <stop offset="100%" stop-color="#9e632b" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      ${ticks
        .map((t) => {
          const y = yOf(t).toFixed(1);
          const isZero = t === 0;
          return `
            <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isZero ? '#7d6d5f' : '#dfd6ca'}" stroke-width="${isZero ? 1.2 : 1}" ${isZero ? 'stroke-dasharray="4 3"' : ''} />
            <text x="${padL - 6}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" font-size="11" font-weight="700" fill="#7d6d5f">${t > 0 ? `+${t}` : t}</text>
          `;
        })
        .join('')}
      ${
        minVal <= -3
          ? `<line x1="${padL}" y1="${yFloor.toFixed(1)}" x2="${W - padR}" y2="${yFloor.toFixed(1)}" stroke="#9e632b" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2 3" />`
          : ''
      }
      ${areaPath ? `<path d="${areaPath}" fill="url(#mkvScoreFill)" />` : ''}
      ${
        pts.length > 1
          ? `<polyline points="${polyPoints}" fill="none" stroke="#1c1611" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />`
          : ''
      }
      ${pts
        .map((d, i) => {
          const cx = xOf(i).toFixed(1);
          const cy = yOf(d.cumulativeScore).toFixed(1);
          const fill = d.shortGameUnscored
            ? '#faf8f5'
            : d.appliedDelta > 0
              ? '#8c3424'
              : d.appliedDelta < 0
                ? '#9e632b'
                : '#1c1611';
          const stroke = d.shortGameUnscored ? '#7d6d5f' : '#faf8f5';
          const tip = `${d.dateTime} · ${d.championName} · ${d.shortGameUnscored ? '未滿8:00不計分' : d.appliedDelta > 0 ? '+1分' : d.appliedDelta < 0 ? '-1分' : '0分'} · 累計 ${d.cumulativeScore} 分`;
          return `<circle cx="${cx}" cy="${cy}" r="4.2" fill="${fill}" stroke="${stroke}" stroke-width="1.5"><title>${escapeHtml(tip)}</title></circle>`;
        })
        .join('')}
      <text x="${padL}" y="${H - 6}" text-anchor="start" font-size="11" font-weight="700" fill="#7d6d5f">${escapeHtml(firstDate)}</text>
      ${midDate ? `<text x="${(padL + plotW / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="11" font-weight="700" fill="#7d6d5f">${escapeHtml(midDate)}</text>` : ''}
      <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="11" font-weight="700" fill="#7d6d5f">${escapeHtml(lastDate)}</text>
    </svg>
  `;
}

function renderDamageTrendSvg(history, avgDamage) {
  if (!history || history.length === 0) {
    return `<div class="lol-muted" style="padding:28px 0; text-align:center;">暫無傷害走勢</div>`;
  }
  const pts = history.slice(-18);
  const W = 460;
  const H = 190;
  const padL = 40;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxDmg = Math.max(10000, ...pts.map((d) => d.damageToChampions || 0));
  const yOf = (v) => padT + ((maxDmg - v) / maxDmg) * plotH;
  const slotW = plotW / pts.length;
  const barW = Math.max(8, Math.min(24, slotW * 0.62));
  const avgY = yOf(avgDamage || 0);

  const fmtK = (n) => `${Math.round(n / 1000)}k`;
  const firstDate = (pts[0].date || '').slice(5);
  const lastDate = (pts[pts.length - 1].date || '').slice(5);

  return `
    <svg class="trend-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="最近每場傷害走勢圖">
      ${[maxDmg, maxDmg / 2, 0]
        .map((v) => {
          const y = yOf(v).toFixed(1);
          return `
            <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${v === 0 ? '#7d6d5f' : '#dfd6ca'}" stroke-width="1" />
            <text x="${padL - 6}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" font-size="11" font-weight="700" fill="#7d6d5f">${fmtK(v)}</text>
          `;
        })
        .join('')}
      ${pts
        .map((d, i) => {
          const dmg = Number(d.damageToChampions) || 0;
          const x = padL + i * slotW + (slotW - barW) / 2;
          const y = yOf(dmg);
          const h = Math.max(2, padT + plotH - y);
          const fill = d.win ? '#1c1611' : '#c6b8a6';
          const tip = `${d.dateTime} · ${d.championName} (${d.win ? '勝' : '敗'}) · 傷害 ${formatNumber(dmg)} · KDA ${d.kills}/${d.deaths}/${d.assists}`;
          return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${fill}"><title>${escapeHtml(tip)}</title></rect>`;
        })
        .join('')}
      ${
        avgDamage > 0
          ? `
        <line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${W - padR}" y2="${avgY.toFixed(1)}" stroke="#9e632b" stroke-width="1.6" stroke-dasharray="5 3" />
        <text x="${W - padR}" y="${Math.max(12, avgY - 4).toFixed(1)}" text-anchor="end" font-size="11" font-weight="800" fill="#9e632b">均 ${formatNumber(avgDamage)}</text>
      `
          : ''
      }
      <text x="${padL}" y="${H - 6}" text-anchor="start" font-size="11" font-weight="700" fill="#7d6d5f">${escapeHtml(firstDate)}</text>
      <text x="${(padL + plotW / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="11" font-weight="700" fill="#7d6d5f">深色勝 · 淺色敗</text>
      <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="11" font-weight="700" fill="#7d6d5f">${escapeHtml(lastDate)}</text>
    </svg>
  `;
}

function renderPlayerDetailView(player, allPlayers, assets) {
  const scoreTone = player.penaltyPoints > 0 ? 'val-neg' : player.penaltyPoints < 0 ? 'val-pos' : '';
  const topAugs = (player.personalAugments || []).slice(0, 15);
  const topChamps = (player.champStats || []).slice(0, 12);
  const recent = player.recentMatches || [];

  return `
    <div class="player-detail-bar">
      <button type="button" class="btn btn-outline btn-sm" data-action="select-lol-player" data-riot-id="">← 返回排行榜</button>
      <select class="select" style="width:auto; min-width:190px;" data-action="jump-lol-player" aria-label="切換玩家">
        ${allPlayers
          .map(
            (p) =>
              `<option value="${escapeHtml(p.riotId)}" ${p.riotId === player.riotId ? 'selected' : ''}>${escapeHtml(p.riotId)}</option>`
          )
          .join('')}
      </select>
    </div>

    <div class="player-detail-identity">
      <h2 class="player-detail-name">${escapeHtml(player.riotId)}</h2>
      ${player.rank ? `<span class="metric-pill is-dark tabular">#${player.rank}</span>` : ''}
      ${renderWeaknessPill(player.penaltyPoints, player.games > 0)}
      <span class="tabular" style="font-size:14px; font-weight:700; color:var(--text-secondary);">
        開黑 ${player.games} 場 · ${player.wins} 勝 ${player.losses} 敗 (${player.games > 0 ? formatPct1(player.winRate) : '—'})
      </span>
    </div>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">個人數據總覽</h2>
      </div>
      <div class="player-kpi-grid">
        <div>
          <div class="detail-stat-label">弱者分數</div>
          <div class="detail-stat-val tabular ${scoreTone}">${player.penaltyPoints} 分（+${player.penaltyAdded || 0} / -${player.carryReduced || 0}）</div>
        </div>
        <div>
          <div class="detail-stat-label">勝率</div>
          <div class="detail-stat-val tabular">${player.games > 0 ? formatPct1(player.winRate) : '—'}（${player.wins}勝 ${player.losses}敗）</div>
        </div>
        <div>
          <div class="detail-stat-label">場均傷害 · 隊內佔比</div>
          <div class="detail-stat-val tabular">${player.games > 0 ? `${formatNumber(player.avgDamage)} · ${formatPct1(player.avgDamageShare)}` : '—'}</div>
        </div>
        <div>
          <div class="detail-stat-label">場均死亡 · KDA</div>
          <div class="detail-stat-val tabular">${player.games > 0 ? `${formatDecimal(player.avgDeaths, 1)} 死 · ${formatDecimal(player.kda, 2)}` : '—'}</div>
        </div>
        <div>
          <div class="detail-stat-label">場均擊殺 / 死亡 / 助攻</div>
          <div class="detail-stat-val tabular">${player.games > 0 ? `${formatDecimal(player.avgKills, 1)} / ${formatDecimal(player.avgDeaths, 1)} / ${formatDecimal(player.avgAssists, 1)}` : '—'}</div>
        </div>
        <div>
          <div class="detail-stat-label">場均承傷</div>
          <div class="detail-stat-val tabular">${player.games > 0 ? formatNumber(player.avgDamageTaken) : '—'}</div>
        </div>
        <div>
          <div class="detail-stat-label">SUP 豁免次數</div>
          <div class="detail-stat-val tabular">${player.supportExemptCount} 次</div>
        </div>
        <div>
          <div class="detail-stat-label">質變次數 · 勝率</div>
          <div class="detail-stat-val tabular">${player.transmuteTotal} 次${player.transmuteGames > 0 ? ` · ${formatPct1(player.transmuteWinRate)}` : ''}</div>
        </div>
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">走勢 Trend</h2>
      </div>
      <div class="trend-grid">
        <div class="trend-panel">
          <div class="trend-panel-head">
            <h3 class="trend-panel-title">弱者分數走勢</h3>
            ${renderWeaknessPill(player.penaltyPoints, player.games > 0)}
          </div>
          ${renderScoreTrendSvg(player.history)}
        </div>
        <div class="trend-panel">
          <div class="trend-panel-head">
            <h3 class="trend-panel-title">每場傷害走勢</h3>
            <span class="metric-pill is-neutral tabular">均 ${player.games > 0 ? formatNumber(player.avgDamage) : '—'}</span>
          </div>
          ${renderDamageTrendSvg(player.history, player.avgDamage)}
        </div>
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">個人增幅裝置統計</h2>
        <span class="metric-pill is-pos tabular">質變 ${player.transmuteTotal} 次</span>
      </div>
      ${
        topAugs.length === 0
          ? `<div class="editorial-card" style="color:var(--text-tertiary);">暫無增幅紀錄</div>`
          : `
        <div class="pub-table">
          <div class="pub-head pub-cols-aug">
            <div>增幅裝置</div>
            <div class="align-right">次數</div>
            <div class="align-center">勝率</div>
            <div class="align-right">場均傷害</div>
          </div>
          ${topAugs
            .map(
              (a) => `
                <div class="pub-row pub-cols-aug">
                  <div style="min-width:0;">
                    ${renderAugmentTag(a, assets)}
                  </div>
                  <div class="align-right tabular" style="font-weight:800;">${a.picks}</div>
                  <div class="align-center">${renderWinRatePill(a.winRate, a.picks > 0)}</div>
                  <div class="align-right tabular" style="font-weight:700;">${formatNumber(a.avgDamage)}</div>
                </div>
              `
            )
            .join('')}
        </div>
      `
      }
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">常用英雄統計</h2>
      </div>
      ${
        topChamps.length === 0
          ? `<div class="editorial-card" style="color:var(--text-tertiary);">暫無英雄紀錄</div>`
          : `
        <div class="pub-table">
          <div class="pub-head pub-cols-champ">
            <div>英雄</div>
            <div class="align-right">場數</div>
            <div class="align-center">勝率</div>
            <div class="align-right">場均傷害</div>
            <div class="align-right">KDA</div>
          </div>
          ${topChamps
            .map(
              (c) => `
            <div class="pub-row pub-cols-champ">
              <div class="lol-champ-name">${escapeHtml(c.name)}</div>
              <div class="align-right tabular" style="font-weight:800;">${c.games}</div>
              <div class="align-center">${renderWinRatePill(c.winRate, c.games > 0)}</div>
              <div class="align-right tabular" style="font-weight:700;">${formatNumber(c.avgDamage)}</div>
              <div class="align-right tabular" style="font-weight:700;">${formatDecimal(c.kda, 2)}</div>
            </div>
          `
            )
            .join('')}
        </div>
      `
      }
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">近期開黑對戰（近 10 場）</h2>
      </div>
      ${
        recent.length === 0
          ? `<div class="editorial-card" style="color:var(--text-tertiary);">暫無對戰紀錄</div>`
          : `
        <div class="pub-table">
          <div class="pub-head pub-cols-recent">
            <div>日期</div>
            <div>英雄</div>
            <div class="align-right">KDA</div>
            <div class="align-right">傷害</div>
            <div class="align-right">分數</div>
          </div>
          ${recent
            .map((m) => {
              const badge = m.shortGameUnscored
                ? `<span class="lol-unscored-badge">&lt;8:00</span>`
                : m.penaltyPoints > 0
                  ? `<span class="lol-penalty-badge tabular">+1</span>`
                  : m.penaltyPoints < 0
                    ? `<span class="lol-carry-badge tabular">-1</span>`
                    : m.supportExempt
                      ? `<span class="lol-sup-badge is-exempt">SUP</span>`
                      : `<span class="metric-pill is-neutral tabular" style="min-width:36px; height:22px; font-size:12px;">0</span>`;
              return `
                <div class="pub-row pub-cols-recent">
                  <div class="tabular" style="font-size:13px; color:var(--text-tertiary);">${escapeHtml((m.date || '').slice(5))}</div>
                  <div style="display:flex; align-items:center; gap:6px; min-width:0;">
                    <span class="lol-wl-badge ${m.win ? 'is-win' : 'is-loss'}">${m.win ? '勝' : '敗'}</span>
                    <span class="lol-champ-name" style="font-size:15px;">${escapeHtml(m.championName)}</span>
                  </div>
                  <div class="align-right tabular" style="font-weight:700;">${m.kills}/${m.deaths}/${m.assists}</div>
                  <div class="align-right tabular" style="font-weight:700;">${formatNumber(m.damageToChampions)}</div>
                  <div class="align-right">${badge}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      `
      }
    </section>
  `;
}

function renderStandingRow(p) {
  const isLeader = p.rank === 1 && p.games > 0;
  return `
    <div class="ledger-item ${isLeader ? 'is-leader' : ''}">
      <button type="button" class="lol-rank-row" data-action="select-lol-player" data-riot-id="${escapeHtml(p.riotId)}">
        <span class="rank-num tabular">${p.rank ?? '—'}</span>
        <span class="player-name is-single-line">${escapeHtml(p.riotId)}</span>
        <span class="cell-primary align-right tabular">${p.games} 場</span>
        <span class="align-right">${renderWeaknessPill(p.penaltyPoints, p.games > 0)}</span>
      </button>
    </div>
  `;
}

function renderStandingsTab(state, standings) {
  const selectedId = state.lolSelectedPlayer || '';
  if (selectedId) {
    const target = standings.allOrdered.find((p) => p.riotId === selectedId);
    if (target) {
      return renderPlayerDetailView(target, standings.allOrdered, state.lolAssets);
    }
  }

  return `
    <div class="toolbar-row">
      ${renderPeriodSegmented()}
      <button type="button" class="btn btn-outline btn-sm" data-action="export-lol-excel">匯出 Excel</button>
    </div>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">排名</h2>
      </div>
      ${
        standings.allOrdered.length === 0
          ? `<div class="editorial-card" style="color: var(--text-tertiary);">暫無追蹤玩家</div>`
          : `
        <div class="ledger-card">
          <div class="lol-rank-head">
            <div>#</div>
            <div>玩家</div>
            <div class="align-right">場數</div>
            <div class="align-right">弱者分數</div>
          </div>
          ${
            standings.qualified.length > 0
              ? standings.qualified.map((p) => renderStandingRow(p)).join('')
              : `<div class="lol-empty-row">暫未有玩家達 ${standings.threshold} 場門檻</div>`
          }
          ${
            standings.unqualified.length > 0
              ? `
            <div class="lol-divider-row">未達門檻（&lt; ${standings.threshold} 場）</div>
            ${standings.unqualified.map((p) => renderStandingRow(p)).join('')}
          `
              : ''
          }
        </div>
      `
      }
    </section>
  `;
}

function renderParticipantRow(p, isTracked, hideScoreBadges = false, assets = null) {
  const winCls = p.win ? 'is-win' : 'is-loss';
  const kdaText = `${p.kills} / ${p.deaths} / ${p.assists}`;
  const penaltyBadge = hideScoreBadges
    ? ''
    : p.penaltyPoints > 0
      ? `<span class="lol-penalty-badge tabular">+1 分</span>`
      : p.penaltyPoints < 0
        ? `<span class="lol-carry-badge tabular">-1 分</span>`
        : '';
  const supBadge = hideScoreBadges
    ? ''
    : p.supportExempt
      ? `<span class="lol-sup-badge is-exempt">SUP 豁免</span>`
      : p.isSupport
        ? `<span class="lol-sup-badge">SUP</span>`
        : '';

  return `
    <div class="lol-player-row ${isTracked ? 'is-tracked' : ''}">
      <div class="lol-player-top">
        <div class="lol-player-id">
          <span class="lol-wl-badge ${winCls}">${p.win ? '勝' : '敗'}</span>
          <span class="lol-champ-name">${escapeHtml(p.championName)}</span>
          <span class="lol-riot-id">${escapeHtml(p.canonicalRiotId || p.riotId)}</span>
          ${penaltyBadge}
          ${supBadge}
        </div>
        <div class="lol-player-metrics tabular">
          <span class="lol-metric-kda">${kdaText}</span>
          <span class="lol-metric-dmg">傷害 <strong>${formatNumber(p.damageToChampions)}</strong> (${formatPct1(p.damageShare)})</span>
          <span class="lol-metric-taken">承傷 ${formatNumber(p.damageTaken)}</span>
        </div>
      </div>
      <div class="lol-player-extras">
        ${renderAugmentTags(p.augments, assets)}
        ${renderItemTags(p.items, assets)}
      </div>
    </div>
  `;
}

function renderMatchListTab(state, matches, trackedIndex, title, filterKey) {
  const isSoloTab = filterKey === 'lolSoloPlayer';
  const assets = state.lolAssets;
  const filterVal = state[filterKey] || 'ALL';
  const filtered =
    filterVal === 'ALL'
      ? matches
      : matches.filter((m) =>
          (m.trackedParticipants || []).some((p) => (p.canonicalRiotId || p.riotId) === filterVal)
        );

  return `
    <div class="toolbar-row">
      ${renderPeriodSegmented()}
      <span class="tabular" style="font-size:14px; font-weight:700; color:var(--text-secondary);">共 ${filtered.length} 場</span>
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
              const hideScoreBadges = isSoloTab || Boolean(m.shortGameUnscored);

              return `
                <article class="lol-match-card">
                  <div class="lol-match-head">
                    <div class="lol-match-meta">
                      <span class="round-date tabular">${escapeHtml(m.dateTime || m.date)}</span>
                      <span class="round-meta tabular">${formatDuration(m.durationSec)}</span>
                      <span class="round-meta">${partySize >= 4 ? `${partySize} 人開黑` : partySize === 1 ? '單排' : `${partySize} 人散排`}</span>
                      ${!isSoloTab && m.shortGameUnscored ? `<span class="lol-unscored-badge">未滿 8:00 不計分</span>` : ''}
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
                      ${friends.map((p) => renderParticipantRow(p, true, hideScoreBadges, assets)).join('')}
                    </div>
                  `
                      : `
                    <div class="lol-match-body">
                      <div class="lol-team-block">
                        <div class="lol-team-label ${blueWin ? 'is-win' : 'is-loss'}">藍隊 · ${blueWin ? '勝' : '敗'}</div>
                        ${blueTeam
                          .map((p) => {
                            const tp = matchTrackedPlayer(p, trackedIndex);
                            return renderParticipantRow(
                              tp ? { ...p, canonicalRiotId: tp.riotId } : p,
                              Boolean(tp),
                              hideScoreBadges,
                              assets
                            );
                          })
                          .join('')}
                      </div>
                      <div class="lol-team-block">
                        <div class="lol-team-label ${redWin ? 'is-win' : 'is-loss'}">紅隊 · ${redWin ? '勝' : '敗'}</div>
                        ${redTeam
                          .map((p) => {
                            const tp = matchTrackedPlayer(p, trackedIndex);
                            return renderParticipantRow(
                              tp ? { ...p, canonicalRiotId: tp.riotId } : p,
                              Boolean(tp),
                              hideScoreBadges,
                              assets
                            );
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
  const assets = state.lolAssets;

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
    .map(
      (a) => `
        <div class="fan-row">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            ${renderAugmentTag(a, assets)}
          </div>
          <div class="lol-aug-stat-val tabular" style="display:flex; align-items:center; gap:8px;">
            <strong>${a.picks} 次</strong>
            ${renderWinRatePill(a.winRate, a.picks > 0)}
          </div>
        </div>
      `
    )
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
        ${renderPeriodSegmented()}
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
              <span class="metric-pill ${leaders.maxTransmute > 0 && p.transmuteTotal === leaders.maxTransmute ? 'is-pos' : 'is-neutral'} tabular">${p.transmuteTotal}</span>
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
          <button type="button" class="btn btn-primary" data-action="copy-lol-autosync-cmd" data-origin="${escapeHtml(origin)}">複製自動同步指令</button>
          <a href="/api/lol/sync-script/autosync.command" class="btn btn-outline" download="MKV_AutoSync_LoL.command">下載自動同步檔 (.command)</a>
          <button type="button" class="btn btn-outline" data-action="copy-lol-sync-cmd" data-origin="${escapeHtml(origin)}">手動同步指令</button>
          <button type="button" class="btn btn-ghost" data-action="copy-lol-uninstall-cmd" data-origin="${escapeHtml(origin)}">停用自動同步</button>
        </div>
      </div>
    </section>
  `;
}

export function renderLolView(state) {
  const allMatches = (state.lolMatches || []).filter((m) => String(m.date || '') >= '2027-01-01');
  const periodMatches = filterMatchesByPeriod(allMatches, '2027');
  const { party, solo, index } = classifyMatches(periodMatches, state.lolPlayers || []);
  const allClassified = classifyMatches(allMatches, state.lolPlayers || []);

  const threshold = state.lolConfig?.minGamesThreshold || 5;
  const standings = computeLolStandings(state.lolPlayers || [], party, threshold, 'penalty');
  const augPool = state.lolAugScope === 'all' ? [...party, ...solo] : party;
  const augmentStats = computeAugmentStats(state.lolPlayers || [], augPool, state.lolAugPlayer || 'ALL');
  const { awards } = standings;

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
            <h1 class="hero-title">英雄聯盟 · 2027</h1>
            <div class="hero-cta-group">
              <button type="button" class="btn btn-primary" data-action="switch-lol-tab" data-tab="party">開黑紀錄</button>
              <button type="button" class="btn btn-outline-dark" data-action="switch-lol-tab" data-tab="augments">增幅統計</button>
            </div>
          </div>

          <div class="hero-awards-rail">
            <div class="hero-row-label">頂尖排行榜</div>
            <div class="hero-awards-grid">
              <div class="kpi-item hero-award-item is-featured">
                <div class="kpi-label">弱者</div>
                <div class="kpi-value is-highlight">${awards.penaltyKing ? escapeHtml(shortName(awards.penaltyKing.riotId)) : '—'}</div>
                <div class="kpi-sub tabular">${awards.penaltyKing ? `${awards.penaltyKing.penaltyPoints} 分` : '—'}</div>
              </div>
              <div class="kpi-item hero-award-item">
                <div class="kpi-label">輸出王</div>
                <div class="kpi-value">${awards.dmgKing ? escapeHtml(shortName(awards.dmgKing.riotId)) : '—'}</div>
                <div class="kpi-sub tabular">${awards.dmgKing ? `均 ${formatNumber(awards.dmgKing.avgDamage)}` : '—'}</div>
              </div>
              <div class="kpi-item hero-award-item">
                <div class="kpi-label">送頭王</div>
                <div class="kpi-value">${awards.deathKing ? escapeHtml(shortName(awards.deathKing.riotId)) : '—'}</div>
                <div class="kpi-sub tabular">${awards.deathKing ? `均 ${formatDecimal(awards.deathKing.avgDeaths, 1)} 死` : '—'}</div>
              </div>
              <div class="kpi-item hero-award-item">
                <div class="kpi-label">質變王</div>
                <div class="kpi-value">${awards.transmuteKing ? escapeHtml(shortName(awards.transmuteKing.riotId)) : '—'}</div>
                <div class="kpi-sub tabular">${awards.transmuteKing ? `${awards.transmuteKing.transmuteTotal} 次` : '—'}</div>
              </div>
              <div class="kpi-item hero-award-item">
                <div class="kpi-label">沙包王</div>
                <div class="kpi-value">${awards.tankKing ? escapeHtml(shortName(awards.tankKing.riotId)) : '—'}</div>
                <div class="kpi-sub tabular">${awards.tankKing ? `均 ${formatNumber(awards.tankKing.avgDamageTaken)}` : '—'}</div>
              </div>
            </div>
          </div>

          <div class="hero-records-rail">
            <div class="hero-records-grid">
              <div class="kpi-item">
                <div class="kpi-label">開黑總場數</div>
                <div class="kpi-value tabular">${standings.totalPartyMatches}</div>
                <div class="kpi-sub tabular">2027 賽季</div>
              </div>
              <div class="kpi-item">
                <div class="kpi-label">單場最高傷害</div>
                <div class="kpi-value tabular">${awards.singleGameDmg ? formatNumber(awards.singleGameDmg.maxDamage) : '—'}</div>
                <div class="kpi-sub">${awards.singleGameDmg ? `${escapeHtml(shortName(awards.singleGameDmg.riotId))}${awards.singleGameDmg.maxDamageChamp ? ` · ${escapeHtml(awards.singleGameDmg.maxDamageChamp)}` : ''}` : '—'}</div>
              </div>
              <div class="kpi-item">
                <div class="kpi-label">單場最多死亡</div>
                <div class="kpi-value tabular">${awards.singleGameDeaths ? `${awards.singleGameDeaths.maxDeaths} 死` : '—'}</div>
                <div class="kpi-sub">${awards.singleGameDeaths ? `${escapeHtml(shortName(awards.singleGameDeaths.riotId))}${awards.singleGameDeaths.maxDeathsChamp ? ` · ${escapeHtml(awards.singleGameDeaths.maxDeathsChamp)}` : ''}` : '—'}</div>
              </div>
              <div class="kpi-item">
                <div class="kpi-label">單場最高承傷</div>
                <div class="kpi-value tabular">${awards.singleGameTaken ? formatNumber(awards.singleGameTaken.maxTaken) : '—'}</div>
                <div class="kpi-sub">${awards.singleGameTaken ? `${escapeHtml(shortName(awards.singleGameTaken.riotId))}${awards.singleGameTaken.maxTakenChamp ? ` · ${escapeHtml(awards.singleGameTaken.maxTakenChamp)}` : ''}` : '—'}</div>
              </div>
              <div class="kpi-item">
                <div class="kpi-label">單場最高擊殺</div>
                <div class="kpi-value tabular">${awards.singleGameKills ? `${awards.singleGameKills.maxKills} 殺` : '—'}</div>
                <div class="kpi-sub">${awards.singleGameKills ? `${escapeHtml(shortName(awards.singleGameKills.riotId))}${awards.singleGameKills.maxKillsChamp ? ` · ${escapeHtml(awards.singleGameKills.maxKillsChamp)}` : ''}` : '—'}</div>
              </div>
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
