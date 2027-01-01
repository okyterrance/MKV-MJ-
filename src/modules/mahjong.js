import { computeStandings, formatPct, formatSigned, round2 } from '../scoring.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getCurrentSeason(state) {
  return (
    state.seasons.find((s) => s.id === state.activeSeasonId) || {
      id: state.activeSeasonId,
      name: `MK Village ${state.activeSeasonId}`,
      year: Number(state.activeSeasonId) || 2027,
      basePointsPerRound: 4,
      attendanceThreshold: 0.45,
      hkdDivisor: 3,
      isArchived: state.activeSeasonId === '2026',
    }
  );
}

export function getSeasonPlayers(state, seasonId = state.activeSeasonId) {
  return state.players
    .filter((p) => p.seasonId === seasonId)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
}

export function getSeasonRounds(state, seasonId = state.activeSeasonId) {
  return state.rounds
    .filter((r) => r.seasonId === seasonId)
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return (b.roundNumber || 0) - (a.roundNumber || 0);
    });
}

export function computeRoundBalance(state) {
  let enteredCount = 0;
  let runningSum = 0;
  let emptyPlayer = null;
  for (const name of state.selectedRoundPlayers) {
    const raw = String(state.roundInputs[name] ?? '').trim();
    if (raw !== '' && raw !== '-' && raw !== '+' && !Number.isNaN(Number(raw))) {
      enteredCount += 1;
      runningSum += Number(raw);
    } else if (emptyPlayer === null) {
      emptyPlayer = name;
    }
  }
  runningSum = round2(runningSum);
  const totalSelected = state.selectedRoundPlayers.length;
  const allFilled = totalSelected >= 2 && enteredCount === totalSelected;
  const isBalanced = allFilled && Math.abs(runningSum) <= 0.01;
  const canAutoBalance = totalSelected >= 2 && enteredCount === totalSelected - 1 && emptyPlayer !== null;
  return { enteredCount, totalSelected, runningSum, allFilled, isBalanced, canAutoBalance, emptyPlayer };
}

export function renderBalanceHtml(bal) {
  const statusText = bal.allFilled
    ? bal.isBalanced
      ? '總和 = 0'
      : `總和 = ${formatSigned(bal.runningSum)}（須為 0）`
    : `已填 ${bal.enteredCount} / ${bal.totalSelected} · 目前累計 ${formatSigned(bal.runningSum)}`;

  return `
    <div class="balance-bar ${bal.allFilled ? (bal.isBalanced ? 'is-balanced' : 'is-unbalanced') : ''}">
      <div class="tabular"><strong>番數核對：</strong>${statusText}</div>
      ${
        bal.canAutoBalance
          ? `<button type="button" class="btn btn-outline btn-sm" data-action="auto-balance">補齊 ${escapeHtml(bal.emptyPlayer)}（${formatSigned(-bal.runningSum)}）</button>`
          : ''
      }
    </div>
  `;
}

function renderStandingsTab(state, season, result) {
  const seasonPlayers = getSeasonPlayers(state, season.id);
  const playedNames = new Set(
    getSeasonRounds(state, season.id).flatMap((r) => Object.keys(r.scores || {}))
  );
  const leaders = result.handStatLeaders;
  const thresholdPct = Math.round(season.attendanceThreshold * 100);

  return `
    <div class="toolbar-row">
      <div class="segmented" role="group" aria-label="年份切換">
        ${['2027', '2026']
          .map(
            (sid) => `
          <button type="button" class="segmented-btn ${state.activeSeasonId === sid ? 'is-active' : ''}" data-action="switch-season" data-season="${sid}">
            ${sid}
          </button>
        `
          )
          .join('')}
      </div>
      <button type="button" class="btn btn-outline btn-sm" data-action="export-excel">匯出 Excel</button>
    </div>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">排名</h2>
      </div>
      <div class="ledger-card">
        <div class="ledger-head">
          <div>排名 / 玩家</div>
          <div class="align-right">出賽</div>
          <div class="align-right">番數 / HKD</div>
          <div class="align-right">分數</div>
        </div>
        ${result.standings
          .map((p) => {
            const isLeader = p.rank === 1 && p.games > 0;
            const isExpanded = state.expandedPlayers.has(p.name);
            const fanClass = p.fan > 0 ? 'val-pos' : p.fan < 0 ? 'val-neg' : '';
            const scoreClass = p.totalScore > 0 ? 'val-pos' : p.totalScore < 0 ? 'val-neg' : '';
            return `
              <div class="ledger-item ${isLeader ? 'is-leader' : ''}">
                <button type="button" class="ledger-row-main" data-action="toggle-player" data-player="${escapeHtml(p.name)}" aria-expanded="${isExpanded}">
                  <div class="player-identity">
                    <span class="rank-num tabular">${p.rank}</span>
                    <span class="player-name">${escapeHtml(p.name)}</span>
                  </div>
                  <div class="ledger-col-att align-right">
                    <div class="cell-primary tabular">${p.games} 圈</div>
                    <div class="cell-secondary tabular">${formatPct(p.attendance)}</div>
                  </div>
                  <div class="ledger-col-fan align-right">
                    <div class="cell-primary tabular ${fanClass}">${formatSigned(p.fan, p.fan % 1 !== 0 ? 1 : 0)} 番</div>
                    <div class="cell-secondary tabular">HKD ${formatSigned(p.hkd, 1)}</div>
                  </div>
                  <div class="ledger-col-score align-right">
                    <div class="score-total tabular ${scoreClass}">${p.totalScore.toFixed(2)}</div>
                  </div>
                </button>
                ${
                  isExpanded
                    ? `
                  <div class="ledger-detail">
                    <div class="detail-grid">
                      <div>
                        <div class="detail-stat-label">勝率</div>
                        <div class="detail-stat-val tabular">${formatPct(p.winRate)}</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">場均番數</div>
                        <div class="detail-stat-val tabular ${fanClass}">${formatSigned(p.avgFan, 1)}</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">場均 HKD</div>
                        <div class="detail-stat-val tabular">HKD ${formatSigned(p.avgHkd, 1)}</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">單圈最高 / 最慘</div>
                        <div class="detail-stat-val tabular">${p.maxWin !== null ? formatSigned(p.maxWin) : '—'} / ${p.maxLose !== null ? formatSigned(p.maxLose) : '—'}</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">食糊</div>
                        <div class="detail-stat-val tabular">${p.handWins}</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">自摸</div>
                        <div class="detail-stat-val tabular">${p.selfDraw}</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">出衝</div>
                        <div class="detail-stat-val tabular">${p.dealIn}</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">特別賞罰</div>
                        <div class="detail-stat-val tabular">${p.special}</div>
                      </div>
                    </div>
                  </div>
                `
                    : ''
                }
              </div>
            `;
          })
          .join('')}
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">牌局統計</h2>
      </div>
      <div class="stats-ledger">
        <div class="stats-head">
          <div>玩家</div>
          <div class="align-right">食糊</div>
          <div class="align-right">自摸</div>
          <div class="align-right">出衝</div>
          <div class="align-right">特別賞罰</div>
        </div>
        ${result.standings
          .map(
            (p) => `
          <div class="stats-row">
            <div class="stats-player-cell">${escapeHtml(p.name)}</div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">食糊</span>
              <span class="stats-cell-num tabular ${leaders.maxHandWins > 0 && p.handWins === leaders.maxHandWins ? 'is-top' : ''}">${p.handWins}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">自摸</span>
              <span class="stats-cell-num tabular ${leaders.maxSelfDraw > 0 && p.selfDraw === leaders.maxSelfDraw ? 'is-top' : ''}">${p.selfDraw}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">出衝</span>
              <span class="stats-cell-num tabular ${leaders.maxDealIn > 0 && p.dealIn === leaders.maxDealIn ? 'is-top' : ''}">${p.dealIn}</span>
            </div>
            <div class="stats-metric-cell align-right">
              <span class="stats-mobile-label">特別賞罰</span>
              <span class="stats-cell-num tabular ${leaders.maxSpecial > 0 && p.special === leaders.maxSpecial ? 'is-top' : ''}">${p.special}</span>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">計分公式</h2>
      </div>
      <div class="formula-box">
        <div><strong>總分 = 出賽圈數 × ${season.basePointsPerRound} ＋ 番數調整分</strong></div>
        <ul>
          <li>正番（≥ 0）：出賽率 &lt; ${thresholdPct}% 時 = (番數 ÷ 10) × (出賽率 ÷ ${thresholdPct}%)；達標時 = (番數 ÷ 10) × (1 ＋ 出賽率 − ${thresholdPct}%)</li>
          <li>負番（&lt; 0）：出賽率 ≤ ${thresholdPct}% 時 = 番數 ÷ 10；達標時 = (番數 ÷ 10) × MAX(0.5, 1 − (出賽率 − ${thresholdPct}%))</li>
          <li>金額：HKD = 番數 ÷ ${season.hkdDivisor}</li>
        </ul>
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">玩家名單</h2>
      </div>
      <div class="editorial-card">
        <div class="roster-list">
          ${seasonPlayers
            .map(
              (p) => `
            <span class="roster-pill">
              <span>${escapeHtml(p.name)}</span>
              ${
                !playedNames.has(p.name)
                  ? `<button type="button" class="roster-remove-btn" data-action="delete-player" data-player-id="${escapeHtml(p.id)}" aria-label="移除 ${escapeHtml(p.name)}">×</button>`
                  : ''
              }
            </span>
          `
            )
            .join('')}
        </div>
        <form id="add-player-form" class="inline-add-row">
          <input id="new-player-name" class="input" type="text" maxlength="50" placeholder="新玩家名稱" value="${escapeHtml(state.newPlayerName)}" required />
          <button type="submit" class="btn btn-primary">加入</button>
        </form>
      </div>
    </section>
  `;
}

function renderRoundsTab(state, season) {
  const seasonPlayers = getSeasonPlayers(state, season.id);
  const seasonRounds = getSeasonRounds(state, season.id);
  const filteredRounds =
    state.roundFilterPlayer === 'ALL'
      ? seasonRounds
      : seasonRounds.filter((r) => r.scores && r.scores[state.roundFilterPlayer] !== undefined);
  const bal = computeRoundBalance(state);

  const statDefs = [
    { key: 'wins', label: '食糊' },
    { key: 'selfDraw', label: '自摸' },
    { key: 'dealIn', label: '出衝' },
    { key: 'special', label: '特別賞罰' },
  ];

  return `
    <div class="toolbar-row">
      <div class="segmented" role="group" aria-label="年份切換">
        ${['2027', '2026']
          .map(
            (sid) => `
          <button type="button" class="segmented-btn ${state.activeSeasonId === sid ? 'is-active' : ''}" data-action="switch-season" data-season="${sid}">
            ${sid}
          </button>
        `
          )
          .join('')}
      </div>
      <span class="tabular" style="font-size:14px; font-weight:600; color:var(--text-secondary);">共 ${seasonRounds.length} 圈</span>
    </div>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">輸入番數（${escapeHtml(season.year)}）</h2>
      </div>

      <form id="round-form" class="editorial-card">
        <div class="form-grid">
          <div class="field">
            <label class="field-label" for="round-date">日期</label>
            <input id="round-date" class="input" type="date" value="${escapeHtml(state.roundDate)}" required />
          </div>
          <div class="field">
            <label class="field-label" for="round-note">備註</label>
            <input id="round-note" class="input" type="text" maxlength="200" placeholder="選填" value="${escapeHtml(state.roundNote)}" />
          </div>
        </div>

        <div class="field" style="margin-bottom: 14px;">
          <span class="field-label">出賽玩家（${state.selectedRoundPlayers.length}）</span>
          <div class="chip-group">
            ${seasonPlayers
              .map((p) => {
                const selected = state.selectedRoundPlayers.includes(p.name);
                return `<button type="button" class="player-chip ${selected ? 'is-selected' : ''}" data-action="toggle-round-player" data-player="${escapeHtml(p.name)}">${escapeHtml(p.name)}</button>`;
              })
              .join('')}
          </div>
        </div>

        ${
          state.selectedRoundPlayers.length > 0
            ? `
          <div class="score-cards-grid">
            ${state.selectedRoundPlayers
              .map((name) => {
                const stats = state.roundHandStats[name] || { wins: 0, selfDraw: 0, dealIn: 0, special: 0 };
                return `
                  <div class="score-player-card">
                    <div class="score-player-top">
                      <label class="score-player-name" for="fan-${escapeHtml(name)}">${escapeHtml(name)}</label>
                      <div class="fan-input-group">
                        <button type="button" class="sign-toggle-btn" data-action="toggle-sign" data-player="${escapeHtml(name)}" aria-label="正負切換">±</button>
                        <input
                          id="fan-${escapeHtml(name)}"
                          class="fan-input tabular"
                          type="text"
                          inputmode="decimal"
                          autocomplete="off"
                          placeholder="番數"
                          data-score-player="${escapeHtml(name)}"
                          value="${escapeHtml(state.roundInputs[name] ?? '')}"
                        />
                        <span class="fan-unit-suffix">番</span>
                      </div>
                    </div>

                    <div class="stat-steppers-grid">
                      ${statDefs
                        .map(
                          (sd) => `
                        <div class="stepper-item">
                          <span class="stepper-label">${sd.label}</span>
                          <div class="stepper-controls">
                            <button type="button" class="stepper-btn" data-action="step-stat" data-player="${escapeHtml(name)}" data-stat="${sd.key}" data-delta="-1" aria-label="減少${sd.label}">−</button>
                            <span class="stepper-val tabular" data-stat-display="${escapeHtml(name)}:${sd.key}">${stats[sd.key] || 0}</span>
                            <button type="button" class="stepper-btn" data-action="step-stat" data-player="${escapeHtml(name)}" data-stat="${sd.key}" data-delta="1" aria-label="增加${sd.label}">+</button>
                          </div>
                        </div>
                      `
                        )
                        .join('')}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>

          <div id="round-balance-container">${renderBalanceHtml(bal)}</div>
        `
            : ''
        }

        <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top: 8px;">
          <button id="round-submit-btn" type="submit" class="btn btn-primary" ${!bal.isBalanced || state.submittingRound ? 'disabled' : ''}>
            ${state.submittingRound ? '儲存中...' : '儲存本圈'}
          </button>
          ${
            state.selectedRoundPlayers.length > 0
              ? `<button type="button" class="btn btn-outline" data-action="clear-round-form">重設</button>`
              : ''
          }
        </div>
      </form>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">圈數紀錄</h2>
        <select class="select" style="width:auto; min-width:150px;" data-action="filter-round-player" aria-label="篩選玩家">
          <option value="ALL" ${state.roundFilterPlayer === 'ALL' ? 'selected' : ''}>全部（${seasonRounds.length}）</option>
          ${seasonPlayers
            .map((p) => `<option value="${escapeHtml(p.name)}" ${state.roundFilterPlayer === p.name ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
            .join('')}
        </select>
      </div>

      ${
        filteredRounds.length === 0
          ? `<div class="editorial-card" style="color: var(--text-tertiary);">暫無紀錄</div>`
          : `
        <div class="round-list">
          ${filteredRounds
            .map((r) => {
              const entries = Object.entries(r.scores || {}).sort((a, b) => Number(b[1]) - Number(a[1]));
              const hsMap = r.handStats || {};
              return `
                <article class="round-item">
                  <div class="round-item-head">
                    <div>
                      <span class="round-date tabular">${escapeHtml(r.date)}</span>
                      <span class="round-meta">第 ${r.roundNumber || '—'} 圈${r.note ? ` · ${escapeHtml(r.note)}` : ''}</span>
                    </div>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="delete-round" data-round-id="${escapeHtml(r.id)}">刪除</button>
                  </div>
                  <div class="round-scores-grid">
                    ${entries
                      .map(([pName, val]) => {
                        const num = Number(val);
                        const cls = num > 0 ? 'val-pos' : num < 0 ? 'val-neg' : '';
                        const hs = hsMap[pName];
                        const parts = [];
                        if (hs?.wins) parts.push(`糊 ${hs.wins}`);
                        if (hs?.selfDraw) parts.push(`摸 ${hs.selfDraw}`);
                        if (hs?.dealIn) parts.push(`衝 ${hs.dealIn}`);
                        if (hs?.special) parts.push(`賞罰 ${hs.special}`);
                        return `
                          <div class="round-score-pill">
                            <div class="round-score-pill-top">
                              <span>${escapeHtml(pName)}</span>
                              <strong class="tabular ${cls}">${formatSigned(num, num % 1 !== 0 ? 1 : 0)} 番</strong>
                            </div>
                            ${parts.length ? `<div class="round-score-stats tabular">${parts.join(' · ')}</div>` : ''}
                          </div>
                        `;
                      })
                      .join('')}
                  </div>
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

export function renderFanListHtml(state) {
  const kw = state.fanSearch.trim().toLowerCase();
  const filtered = state.fanRules.filter((r) => {
    const matchCat = state.fanCategory === '全部' || r.category === state.fanCategory;
    const matchKw =
      !kw ||
      r.name.toLowerCase().includes(kw) ||
      r.category.toLowerCase().includes(kw) ||
      (r.remarks || '').toLowerCase().includes(kw);
    return matchCat && matchKw;
  });

  if (filtered.length === 0) {
    return `<div class="fan-row"><div style="color:var(--text-tertiary);">找不到項目</div></div>`;
  }

  return filtered
    .map(
      (r) => `
    <div class="fan-row">
      <div>
        <div class="fan-cat">${escapeHtml(r.category)}</div>
        <div class="fan-name">${escapeHtml(r.name)}</div>
        ${r.remarks ? `<div class="fan-remarks">${escapeHtml(r.remarks)}</div>` : ''}
      </div>
      <div class="fan-value tabular">${escapeHtml(r.fan)} ${escapeHtml(r.unit || '番')}</div>
    </div>
  `
    )
    .join('');
}

function renderFanTab(state) {
  const categories = ['全部', ...Array.from(new Set(state.fanRules.map((r) => r.category)))];
  return `
    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">番表</h2>
      </div>
      <div class="fan-filter-bar">
        <input
          id="fan-search-input"
          class="input"
          type="search"
          placeholder="搜尋牌型..."
          value="${escapeHtml(state.fanSearch)}"
        />
        <div class="chip-group">
          ${categories
            .map(
              (cat) => `
            <button type="button" class="player-chip ${state.fanCategory === cat ? 'is-selected' : ''}" data-action="select-fan-cat" data-cat="${escapeHtml(cat)}">
              ${escapeHtml(cat)}
            </button>
          `
            )
            .join('')}
        </div>
      </div>
      <div id="fan-list-container" class="fan-list">
        ${renderFanListHtml(state)}
      </div>
    </section>
  `;
}

function renderSettingsTab(state, season) {
  return `
    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">更改 4 位數 PIN 碼</h2>
      </div>
      <form id="change-pin-form" class="editorial-card">
        <div class="form-grid">
          <div class="field">
            <label class="field-label" for="cur-pin">目前 PIN 碼</label>
            <input id="cur-pin" name="currentPin" class="input tabular" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="4 位數字" required />
          </div>
          <div class="field">
            <label class="field-label" for="new-pin">新 PIN 碼</label>
            <input id="new-pin" name="newPin" class="input tabular" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="4 位數字" required />
          </div>
        </div>
        <button type="submit" class="btn btn-primary">更新 PIN 碼</button>
      </form>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">${escapeHtml(season.year)} 計分參數</h2>
      </div>
      <form id="season-config-form" class="editorial-card">
        <div class="form-grid">
          <div class="field">
            <label class="field-label" for="cfg-base">每圈底分</label>
            <input id="cfg-base" name="basePointsPerRound" class="input tabular" type="number" step="0.5" min="0" max="100" value="${season.basePointsPerRound}" required />
          </div>
          <div class="field">
            <label class="field-label" for="cfg-threshold">達標出賽率 (%)</label>
            <input id="cfg-threshold" name="attendanceThresholdPct" class="input tabular" type="number" step="1" min="5" max="100" value="${Math.round(season.attendanceThreshold * 100)}" required />
          </div>
          <div class="field">
            <label class="field-label" for="cfg-hkd">番數 / HKD 除數</label>
            <input id="cfg-hkd" name="hkdDivisor" class="input tabular" type="number" step="0.5" min="0.5" max="100" value="${season.hkdDivisor}" required />
          </div>
        </div>
        <button type="submit" class="btn btn-dark">儲存參數</button>
      </form>
    </section>
  `;
}

export function renderMahjongView(state) {
  const season = getCurrentSeason(state);
  const seasonPlayers = getSeasonPlayers(state, season.id);
  const seasonRounds = getSeasonRounds(state, season.id);
  const result = computeStandings(seasonPlayers, seasonRounds, season);

  let bodyHtml = '';
  if (state.mahjongTab === 'standings') {
    bodyHtml = renderStandingsTab(state, season, result);
  } else if (state.mahjongTab === 'rounds') {
    bodyHtml = renderRoundsTab(state, season);
  } else if (state.mahjongTab === 'fan') {
    bodyHtml = renderFanTab(state);
  } else if (state.mahjongTab === 'settings') {
    bodyHtml = renderSettingsTab(state, season);
  }

  return {
    season,
    result,
    html: `
      <section class="hero-band">
        <div class="container">
          <div class="hero-top">
            <h1 class="hero-title">MK Village · ${escapeHtml(season.year)}</h1>
            <div class="hero-cta-group">
              <button type="button" class="btn btn-primary" data-action="switch-mj-tab" data-tab="rounds">輸入番數</button>
              <button type="button" class="btn btn-outline-dark" data-action="switch-mj-tab" data-tab="fan">番表</button>
            </div>
          </div>

          <div class="kpi-rail">
            <div class="kpi-item">
              <div class="kpi-label">總圈數</div>
              <div class="kpi-value tabular">${result.totalRounds}</div>
            </div>
            <div class="kpi-item">
              <div class="kpi-label">參賽人數</div>
              <div class="kpi-value tabular">${result.activeCount}</div>
            </div>
            <div class="kpi-item">
              <div class="kpi-label">榜首</div>
              <div class="kpi-value is-highlight">${result.leader ? escapeHtml(result.leader.name) : '—'}</div>
            </div>
            <div class="kpi-item">
              <div class="kpi-label">單圈最高</div>
              <div class="kpi-value tabular">${result.bestSingleRound ? `${formatSigned(result.bestSingleRound.val)} 番` : '—'}</div>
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
