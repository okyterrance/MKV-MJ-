import './styles.css';
import { api } from './api.js';
import { exportSeasonExcel, round2 } from './scoring.js';
import { exportLolExcel } from './lolScoring.js';
import { renderHubView } from './modules/hub.js';
import { renderLolAugmentListHtml, renderLolView } from './modules/lol.js';
import {
  escapeHtml,
  getSeasonRounds,
  computeRoundBalance,
  renderBalanceHtml,
  renderFanListHtml,
  renderMahjongView,
} from './modules/mahjong.js';

const ROUTE_STORAGE_KEY = 'mkv_active_route';
const VALID_MODULES = new Set(['hub', 'mahjong', 'lol']);
const VALID_MJ_TABS = new Set(['standings', 'rounds', 'fan', 'settings']);
const VALID_LOL_TABS = new Set(['standings', 'party', 'solo', 'augments', 'settings']);

function parseRouteString(raw) {
  const cleaned = String(raw || '').replace(/^#\/?/, '').trim();
  if (!cleaned) return null;
  const [modRaw, tabRaw] = cleaned.split('/');
  const mod = VALID_MODULES.has(modRaw) ? modRaw : null;
  if (!mod) return null;
  if (mod === 'mahjong') {
    return { activeModule: 'mahjong', mahjongTab: VALID_MJ_TABS.has(tabRaw) ? tabRaw : 'standings' };
  }
  if (mod === 'lol') {
    return { activeModule: 'lol', lolTab: VALID_LOL_TABS.has(tabRaw) ? tabRaw : 'standings' };
  }
  return { activeModule: 'hub' };
}

function loadInitialRoute() {
  const fromHash = parseRouteString(window.location.hash);
  if (fromHash) return fromHash;
  try {
    const fromStorage = parseRouteString(window.localStorage.getItem(ROUTE_STORAGE_KEY));
    if (fromStorage) return fromStorage;
  } catch {
    // Ignore storage access errors
  }
  return { activeModule: 'hub', mahjongTab: 'standings', lolTab: 'standings' };
}

function currentRouteHash() {
  if (state.activeModule === 'lol') return `#lol/${state.lolTab}`;
  if (state.activeModule === 'mahjong') return `#mahjong/${state.mahjongTab}`;
  return '#hub';
}

function persistRoute() {
  const hash = currentRouteHash();
  try {
    window.localStorage.setItem(ROUTE_STORAGE_KEY, hash);
  } catch {
    // Ignore storage errors
  }
  if (window.location.hash !== hash) {
    try {
      window.history.replaceState(null, '', hash);
    } catch {
      window.location.hash = hash;
    }
  }
}

const initialRoute = loadInitialRoute();

const state = {
  checkingAuth: true,
  authenticated: false,
  loadingData: false,
  refreshingData: false,

  pinDigits: ['', '', '', ''],
  pinError: '',
  pinSubmitting: false,

  // Active portal module: 'hub' | 'mahjong' | 'lol'
  activeModule: initialRoute.activeModule || 'hub',
  // Active Mahjong tab: 'standings' | 'rounds' | 'fan' | 'settings'
  mahjongTab: initialRoute.mahjongTab || 'standings',
  activeSeasonId: '2027',
  expandedPlayers: new Set(),

  seasons: [],
  players: [],
  rounds: [],
  fanRules: [],

  // League of Legends (ARAM: Mayhem) state
  lolTab: initialRoute.lolTab || 'standings',
  lolPeriod: '2027',
  lolSortBy: 'penalty',
  lolConfig: { minGamesThreshold: 5, syncToken: '', lastSyncAt: '', lastSyncSummary: '' },
  lolPlayers: [],
  lolMatches: [],
  lolAssets: { items: {}, augments: {} },
  lolSelectedPlayer: '',
  lolExpandedPlayers: new Set(),
  lolExpandedMatches: new Set(),
  lolPartyPlayer: 'ALL',
  lolSoloPlayer: 'ALL',
  lolAugScope: 'party',
  lolAugPlayer: 'ALL',
  lolAugSearch: '',
  lolAugRarity: 'ALL',
  newLolRiotId: '',

  // Round logging state (direct fan input + pure hand stats)
  roundDate: new Date().toISOString().slice(0, 10),
  roundNote: '',
  selectedRoundPlayers: [],
  roundInputs: {},
  roundHandStats: {},
  roundFilterPlayer: 'ALL',
  submittingRound: false,

  newPlayerName: '',
  fanSearch: '',
  fanCategory: '全部',
  toast: null,
};

let latestMahjongContext = null;
let latestLolContext = null;
let pendingViewTransition = null; // 'module' | 'tab' | null

let topBarEl = null;
let topBarTimer = null;

function ensureTopBar() {
  if (topBarEl && document.body.contains(topBarEl)) return topBarEl;
  const el = document.createElement('div');
  el.className = 'mkv-top-bar';
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  topBarEl = el;
  return el;
}

function pulseTopBar() {
  const el = ensureTopBar();
  if (topBarTimer) clearTimeout(topBarTimer);
  el.style.transition = 'none';
  el.style.opacity = '1';
  el.style.transform = 'scaleX(0.08)';
  void el.offsetWidth;
  el.style.transition = 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)';
  el.style.transform = 'scaleX(1)';
  topBarTimer = setTimeout(() => {
    el.style.transition = 'opacity 180ms ease';
    el.style.opacity = '0';
    topBarTimer = setTimeout(() => {
      el.style.transition = 'none';
      el.style.transform = 'scaleX(0)';
    }, 190);
  }, 220);
}

function startTopBar() {
  const el = ensureTopBar();
  if (topBarTimer) clearTimeout(topBarTimer);
  el.style.transition = 'none';
  el.style.opacity = '1';
  el.style.transform = 'scaleX(0.08)';
  void el.offsetWidth;
  el.style.transition = 'transform 700ms cubic-bezier(0.16, 1, 0.3, 1)';
  el.style.transform = 'scaleX(0.76)';
}

function finishTopBar() {
  const el = ensureTopBar();
  if (topBarTimer) clearTimeout(topBarTimer);
  el.style.transition = 'transform 180ms ease-out';
  el.style.transform = 'scaleX(1)';
  topBarTimer = setTimeout(() => {
    el.style.transition = 'opacity 180ms ease';
    el.style.opacity = '0';
    topBarTimer = setTimeout(() => {
      el.style.transition = 'none';
      el.style.transform = 'scaleX(0)';
    }, 190);
  }, 180);
}

function showToast(text, type = 'info') {
  state.toast = { text, type };
  render();
  setTimeout(() => {
    if (state.toast?.text === text) {
      state.toast = null;
      render();
    }
  }, 4000);
}

async function loadLeagueData() {
  state.loadingData = true;
  startTopBar();
  render();
  try {
    const [data, lolData] = await Promise.all([api.getData(), api.getLolData()]);
    state.seasons = data.seasons || [];
    state.players = data.players || [];
    state.rounds = data.rounds || [];
    state.fanRules = data.fanRules || [];

    state.lolConfig = lolData.config || { minGamesThreshold: 5, syncToken: '', lastSyncAt: '', lastSyncSummary: '' };
    state.lolPlayers = lolData.players || [];
    state.lolMatches = lolData.matches || [];
    state.lolAssets = lolData.assets || state.lolAssets;
    persistRoute();
    pendingViewTransition = 'module';
  } catch (err) {
    if (err.status === 401) {
      state.authenticated = false;
    } else {
      showToast(err.message || '載入資料失敗', 'error');
    }
  } finally {
    state.loadingData = false;
    finishTopBar();
    render();
  }
}

async function refreshLolData() {
  try {
    const lolData = await api.getLolData();
    state.lolConfig = lolData.config || state.lolConfig;
    state.lolPlayers = lolData.players || [];
    state.lolMatches = lolData.matches || [];
    state.lolAssets = lolData.assets || state.lolAssets;
    render();
  } catch (err) {
    if (err.status === 401) {
      state.authenticated = false;
      render();
    }
  }
}

async function refreshActiveModuleData() {
  if (state.refreshingData) return;
  state.refreshingData = true;
  startTopBar();
  render();
  try {
    if (state.activeModule === 'lol') {
      const lolData = await api.getLolData();
      state.lolConfig = lolData.config || state.lolConfig;
      state.lolPlayers = lolData.players || [];
      state.lolMatches = lolData.matches || [];
      state.lolAssets = lolData.assets || state.lolAssets;
    } else if (state.activeModule === 'mahjong') {
      const data = await api.getData();
      state.seasons = data.seasons || [];
      state.players = data.players || [];
      state.rounds = data.rounds || [];
      state.fanRules = data.fanRules || [];
    } else {
      await loadLeagueData();
    }
    pendingViewTransition = 'tab';
  } catch (err) {
    if (err.status === 401) {
      state.authenticated = false;
    } else {
      showToast(err.message || '更新失敗', 'error');
    }
  } finally {
    state.refreshingData = false;
    finishTopBar();
    render();
  }
}

async function submitPin() {
  const pin = state.pinDigits.join('');
  if (!/^\d{4}$/.test(pin) || state.pinSubmitting) return;
  state.pinSubmitting = true;
  state.pinError = '';
  startTopBar();
  render();
  try {
    await api.verifyPin(pin);
    state.authenticated = true;
    state.pinDigits = ['', '', '', ''];
    await loadLeagueData();
  } catch (err) {
    finishTopBar();
    state.pinError = err.message || 'PIN 碼不正確';
    state.pinDigits = ['', '', '', ''];
    state.pinSubmitting = false;
    render();
    const first = document.getElementById('pin-0');
    if (first) first.focus();
  } finally {
    state.pinSubmitting = false;
  }
}

function updateBalanceInPlace() {
  const bal = computeRoundBalance(state);
  const box = document.getElementById('round-balance-container');
  if (box) box.innerHTML = renderBalanceHtml(bal);
  const btn = document.getElementById('round-submit-btn');
  if (btn) btn.disabled = !bal.isBalanced || state.submittingRound;
}

function renderPinScreen() {
  return `
    <div class="pin-screen">
      <form id="pin-form" class="pin-card" autocomplete="off">
        <h1 class="pin-brand">MK Village</h1>
        <label class="pin-label" for="pin-0">PIN</label>
        ${state.pinError ? `<div class="pin-error" role="alert">${escapeHtml(state.pinError)}</div>` : ''}
        <div class="pin-boxes">
          ${[0, 1, 2, 3]
            .map(
              (idx) => `
            <input
              id="pin-${idx}"
              class="pin-digit tabular"
              type="password"
              inputmode="numeric"
              pattern="[0-9]*"
              maxlength="1"
              data-pin-idx="${idx}"
              value="${escapeHtml(state.pinDigits[idx])}"
              aria-label="PIN 第 ${idx + 1} 位"
              ${idx === 0 ? 'autofocus' : ''}
            />
          `
            )
            .join('')}
        </div>
        <button type="submit" class="btn btn-primary btn-full" ${state.pinSubmitting ? 'disabled' : ''}>
          ${state.pinSubmitting ? '驗證中...' : '進入'}
        </button>
      </form>
    </div>
  `;
}

function renderHeader() {
  const moduleLabel =
    state.activeModule === 'mahjong'
      ? 'MAHJONG'
      : state.activeModule === 'lol'
        ? 'LOL'
        : '';

  const mjTabs = [
    { id: 'standings', label: '排名' },
    { id: 'rounds', label: '入番數' },
    { id: 'fan', label: '番表' },
    { id: 'settings', label: '設定' },
  ];

  const lolTabs = [
    { id: 'standings', label: '排名' },
    { id: 'party', label: '開黑紀錄' },
    { id: 'solo', label: '散排紀錄' },
    { id: 'augments', label: '增幅統計' },
    { id: 'settings', label: '設定' },
  ];

  return `
    <header class="site-header">
      <div class="container header-inner">
        <button type="button" class="brand-mark" data-action="enter-module" data-module="hub">
          <span class="brand-wordmark">MK Village</span>
          ${moduleLabel ? `<span class="brand-module">${moduleLabel}</span>` : ''}
        </button>
        <div class="header-actions">
          ${
            state.activeModule !== 'hub'
              ? `<button type="button" class="btn btn-outline btn-sm" data-action="refresh-data" ${state.refreshingData ? 'disabled' : ''}>${state.refreshingData ? '更新中...' : '↻ 更新'}</button>`
              : ''
          }
          ${
            state.activeModule !== 'hub'
              ? `<button type="button" class="btn btn-outline btn-sm" data-action="enter-module" data-module="hub">切換</button>`
              : ''
          }
          <button type="button" class="btn btn-outline btn-sm" data-action="logout">鎖定</button>
        </div>
      </div>
      ${
        state.activeModule === 'mahjong'
          ? `
        <nav class="nav-bar" aria-label="麻雀導覽">
          <div class="container">
            <ul class="nav-list">
              ${mjTabs
                .map(
                  (t) => `
                <li>
                  <button type="button" class="nav-tab ${state.mahjongTab === t.id ? 'is-active' : ''}" data-action="switch-mj-tab" data-tab="${t.id}">
                    ${t.label}
                  </button>
                </li>
              `
                )
                .join('')}
            </ul>
          </div>
        </nav>
      `
          : state.activeModule === 'lol'
            ? `
        <nav class="nav-bar" aria-label="英雄聯盟導覽">
          <div class="container">
            <ul class="nav-list">
              ${lolTabs
                .map(
                  (t) => `
                <li>
                  <button type="button" class="nav-tab ${state.lolTab === t.id ? 'is-active' : ''}" data-action="switch-lol-tab" data-tab="${t.id}">
                    ${t.label}
                  </button>
                </li>
              `
                )
                .join('')}
            </ul>
          </div>
        </nav>
      `
            : ''
      }
    </header>
  `;
}

function render() {
  const appEl = document.getElementById('app');
  if (!appEl) return;

  if (state.checkingAuth) {
    appEl.innerHTML = `<div class="pin-screen"><div class="pin-card"><h1 class="pin-brand" style="margin:0;">MK Village</h1></div></div>`;
    return;
  }

  if (!state.authenticated) {
    appEl.innerHTML = renderPinScreen();
    bindPinEvents();
    return;
  }

  let bodyHtml = '';
  latestMahjongContext = null;
  latestLolContext = null;

  if (state.loadingData && state.seasons.length === 0) {
    bodyHtml = `<main class="main-content"><div class="container"><div class="editorial-card">載入中...</div></div></main>`;
  } else if (state.activeModule === 'hub') {
    bodyHtml = renderHubView();
  } else if (state.activeModule === 'lol') {
    const lol = renderLolView(state);
    latestLolContext = lol;
    bodyHtml = lol.html;
  } else {
    const mj = renderMahjongView(state);
    latestMahjongContext = mj;
    bodyHtml = mj.html;
  }

  const transitionKind = pendingViewTransition;
  pendingViewTransition = null;
  const stageClass =
    transitionKind === 'module'
      ? 'view-stage view-enter-module'
      : transitionKind === 'tab'
        ? 'view-stage view-enter-tab'
        : 'view-stage';

  appEl.innerHTML = `
    ${renderHeader()}
    <div class="${stageClass}">
      ${bodyHtml}
    </div>
    <footer class="site-footer">
      <div class="container footer-inner">
        <span class="footer-brand">MK Village</span>
        <span>mkvillage.com</span>
      </div>
    </footer>
  `;

  bindAppEvents();
}

function bindPinEvents() {
  const form = document.getElementById('pin-form');
  const inputs = Array.from(document.querySelectorAll('.pin-digit'));

  inputs.forEach((input, idx) => {
    input.oninput = (e) => {
      const digits = e.target.value.replace(/\D/g, '');
      if (!digits) {
        state.pinDigits[idx] = '';
        e.target.value = '';
        return;
      }
      // Handle paste or autofill of 4 digits
      if (digits.length >= 4) {
        for (let i = 0; i < 4; i++) {
          state.pinDigits[i] = digits[i];
          if (inputs[i]) inputs[i].value = digits[i];
        }
        submitPin();
        return;
      }
      const ch = digits.slice(-1);
      state.pinDigits[idx] = ch;
      e.target.value = ch;
      if (idx < 3 && inputs[idx + 1]) {
        inputs[idx + 1].focus();
      } else if (state.pinDigits.every((d) => /^\d$/.test(d))) {
        submitPin();
      }
    };

    input.onkeydown = (e) => {
      if (e.key === 'Backspace' && !e.target.value && idx > 0) {
        state.pinDigits[idx - 1] = '';
        inputs[idx - 1].value = '';
        inputs[idx - 1].focus();
      }
    };
  });

  if (form) {
    form.onsubmit = (e) => {
      e.preventDefault();
      submitPin();
    };
  }
}

function bindAppEvents() {
  const appEl = document.getElementById('app');
  if (!appEl) return;

  appEl.onclick = async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'logout') {
      await api.logout();
      state.authenticated = false;
      state.pinDigits = ['', '', '', ''];
      render();
    } else if (action === 'refresh-data') {
      await refreshActiveModuleData();
      showToast('已更新最新資料');
    } else if (action === 'enter-module') {
      const nextMod = btn.dataset.module;
      if (nextMod !== state.activeModule) {
        pendingViewTransition = 'module';
        pulseTopBar();
      }
      state.activeModule = nextMod;
      persistRoute();
      render();
      window.scrollTo({ top: 0 });
      if (state.activeModule === 'lol') {
        refreshLolData();
      }
    } else if (action === 'switch-mj-tab') {
      const nextTab = btn.dataset.tab;
      if (nextTab !== state.mahjongTab) {
        pendingViewTransition = 'tab';
        pulseTopBar();
      }
      state.mahjongTab = nextTab;
      persistRoute();
      render();
      window.scrollTo({ top: 0 });
    } else if (action === 'switch-lol-tab') {
      const nextTab = btn.dataset.tab;
      if (nextTab !== state.lolTab || state.lolSelectedPlayer) {
        pendingViewTransition = 'tab';
        pulseTopBar();
      }
      state.lolTab = nextTab;
      state.lolSelectedPlayer = '';
      persistRoute();
      render();
      window.scrollTo({ top: 0 });
    } else if (action === 'select-lol-player') {
      const rid = btn.dataset.riotId || '';
      if (rid !== state.lolSelectedPlayer) {
        pendingViewTransition = 'tab';
        pulseTopBar();
      }
      state.lolSelectedPlayer = rid;
      render();
      window.scrollTo({ top: 0 });
    } else if (action === 'switch-lol-period') {
      state.lolPeriod = btn.dataset.period;
      state.lolExpandedPlayers.clear();
      state.lolExpandedMatches.clear();
      render();
    } else if (action === 'switch-lol-sort') {
      state.lolSortBy = btn.dataset.sort;
      render();
    } else if (action === 'switch-lol-aug-scope') {
      const nextScope = btn.dataset.scope;
      if (nextScope !== state.lolAugScope) {
        pendingViewTransition = 'tab';
        pulseTopBar();
      }
      state.lolAugScope = nextScope;
      render();
    } else if (action === 'toggle-lol-player') {
      const rid = btn.dataset.riotId;
      if (state.lolExpandedPlayers.has(rid)) state.lolExpandedPlayers.delete(rid);
      else state.lolExpandedPlayers.add(rid);
      render();
    } else if (action === 'toggle-lol-match') {
      const gid = btn.dataset.gameId;
      if (state.lolExpandedMatches.has(gid)) state.lolExpandedMatches.delete(gid);
      else state.lolExpandedMatches.add(gid);
      render();
    } else if (action === 'select-lol-aug-rarity') {
      state.lolAugRarity = btn.dataset.rarity;
      render();
    } else if (action === 'export-lol-excel') {
      if (!latestLolContext) return;
      exportLolExcel(
        state.lolPeriod,
        latestLolContext.standings,
        latestLolContext.party,
        latestLolContext.solo,
        latestLolContext.augmentStats
      );
      const label = state.lolPeriod === 'ALL' ? 'All' : state.lolPeriod;
      showToast(`已匯出 MK_Village_LoL_${label}.xlsx`);
    } else if (action === 'delete-lol-player') {
      if (!window.confirm('確定從追蹤名單移除此 Riot ID？')) return;
      try {
        await api.deleteLolPlayer(btn.dataset.playerId);
        state.lolPlayers = state.lolPlayers.filter((p) => p.id !== btn.dataset.playerId);
        showToast('已移除追蹤玩家');
      } catch (err) {
        showToast(err.message || '移除失敗', 'error');
      }
    } else if (action === 'copy-lol-autosync-cmd') {
      const origin = btn.dataset.origin || window.location.origin;
      const token = state.lolConfig?.syncToken || '';
      const cmd = `curl -sSL -H "Authorization: Bearer ${token}" "${origin}/api/lol/sync-script/install-autosync" | bash`;
      try {
        await navigator.clipboard.writeText(cmd);
        showToast('已複製自動同步安裝指令（貼到 Mac 終端機執行一次即可）');
      } catch {
        window.prompt('複製以下指令貼到 Mac 終端機執行：', cmd);
      }
    } else if (action === 'copy-lol-uninstall-cmd') {
      const origin = btn.dataset.origin || window.location.origin;
      const token = state.lolConfig?.syncToken || '';
      const cmd = `curl -sSL -H "Authorization: Bearer ${token}" "${origin}/api/lol/sync-script/uninstall-autosync" | bash`;
      try {
        await navigator.clipboard.writeText(cmd);
        showToast('已複製停用自動同步指令');
      } catch {
        window.prompt('複製以下指令貼到 Mac 終端機執行：', cmd);
      }
    } else if (action === 'copy-lol-sync-cmd') {
      const origin = btn.dataset.origin || window.location.origin;
      const token = state.lolConfig?.syncToken || '';
      const cmd = `curl -sSL -H "Authorization: Bearer ${token}" "${origin}/api/lol/sync-script/raw" | python3 -`;
      try {
        await navigator.clipboard.writeText(cmd);
        showToast('已複製手動同步指令');
      } catch {
        window.prompt('複製以下指令貼到 Mac 終端機執行：', cmd);
      }
    } else if (action === 'rotate-lol-token') {
      if (!window.confirm('重設 Token 後，舊同步檔會失效，確定繼續？')) return;
      try {
        const res = await api.rotateLolSyncToken();
        state.lolConfig = { ...state.lolConfig, syncToken: res.syncToken };
        showToast('Sync Token 已重設，請重新下載同步檔');
      } catch (err) {
        showToast(err.message || '重設失敗', 'error');
      }
    } else if (action === 'switch-season') {
      const nextSeason = btn.dataset.season;
      if (nextSeason !== state.activeSeasonId) {
        pendingViewTransition = 'tab';
        pulseTopBar();
      }
      state.activeSeasonId = nextSeason;
      state.selectedRoundPlayers = [];
      state.roundInputs = {};
      state.roundHandStats = {};
      state.roundFilterPlayer = 'ALL';
      state.expandedPlayers.clear();
      render();
    } else if (action === 'toggle-player') {
      const name = btn.dataset.player;
      if (state.expandedPlayers.has(name)) state.expandedPlayers.delete(name);
      else state.expandedPlayers.add(name);
      render();
    } else if (action === 'toggle-round-player') {
      const name = btn.dataset.player;
      if (state.selectedRoundPlayers.includes(name)) {
        state.selectedRoundPlayers = state.selectedRoundPlayers.filter((n) => n !== name);
        delete state.roundInputs[name];
        delete state.roundHandStats[name];
      } else {
        state.selectedRoundPlayers = [...state.selectedRoundPlayers, name];
        state.roundHandStats[name] = { wins: 0, selfDraw: 0, dealIn: 0, special: 0 };
      }
      render();
    } else if (action === 'toggle-sign') {
      const name = btn.dataset.player;
      const cur = String(state.roundInputs[name] ?? '').trim();
      let nextVal = '-';
      if (cur.startsWith('-')) nextVal = cur.slice(1);
      else if (cur === '') nextVal = '-';
      else nextVal = `-${cur}`;
      state.roundInputs[name] = nextVal;
      const inputEl = document.getElementById(`fan-${name}`);
      if (inputEl) {
        inputEl.value = nextVal;
        inputEl.focus();
      }
      updateBalanceInPlace();
    } else if (action === 'step-stat') {
      const name = btn.dataset.player;
      const statKey = btn.dataset.stat;
      const delta = Number(btn.dataset.delta) || 0;
      if (!state.roundHandStats[name]) {
        state.roundHandStats[name] = { wins: 0, selfDraw: 0, dealIn: 0, special: 0 };
      }
      const next = Math.max(0, Math.min(200, (state.roundHandStats[name][statKey] || 0) + delta));
      state.roundHandStats[name][statKey] = next;
      const disp = appEl.querySelector(`[data-stat-display="${CSS.escape(`${name}:${statKey}`)}"]`);
      if (disp) disp.textContent = String(next);
    } else if (action === 'auto-balance') {
      const bal = computeRoundBalance(state);
      if (bal.canAutoBalance && bal.emptyPlayer) {
        const valStr = String(round2(-bal.runningSum));
        state.roundInputs[bal.emptyPlayer] = valStr;
        const inputEl = document.getElementById(`fan-${bal.emptyPlayer}`);
        if (inputEl) inputEl.value = valStr;
        updateBalanceInPlace();
      }
    } else if (action === 'clear-round-form') {
      state.selectedRoundPlayers = [];
      state.roundInputs = {};
      state.roundHandStats = {};
      state.roundNote = '';
      render();
    } else if (action === 'delete-round') {
      if (!window.confirm('確定刪除此圈紀錄？')) return;
      try {
        await api.deleteRound(btn.dataset.roundId);
        state.rounds = state.rounds.filter((r) => r.id !== btn.dataset.roundId);
        showToast('已刪除紀錄');
      } catch (err) {
        showToast(err.message || '刪除失敗', 'error');
      }
    } else if (action === 'delete-player') {
      if (!window.confirm('確定移除此玩家？')) return;
      try {
        await api.deletePlayer(btn.dataset.playerId);
        state.players = state.players.filter((p) => p.id !== btn.dataset.playerId);
        showToast('已移除玩家');
      } catch (err) {
        showToast(err.message || '移除失敗', 'error');
      }
    } else if (action === 'select-fan-cat') {
      state.fanCategory = btn.dataset.cat;
      render();
    } else if (action === 'export-excel') {
      if (!latestMahjongContext) return;
      exportSeasonExcel(
        latestMahjongContext.season,
        latestMahjongContext.result,
        getSeasonRounds(state, latestMahjongContext.season.id),
        state.fanRules
      );
      showToast(`已匯出 MK_Village_${latestMahjongContext.season.year}.xlsx`);
    }
  };

  // In-place input bindings (zero DOM destruction during typing — critical for iOS Safari)
  appEl.querySelectorAll('[data-score-player]').forEach((input) => {
    input.oninput = (e) => {
      const pName = e.target.dataset.scorePlayer;
      // Allow optional leading minus and decimal digits
      const cleaned = e.target.value.replace(/[^0-9.-]/g, '');
      if (cleaned !== e.target.value) e.target.value = cleaned;
      state.roundInputs[pName] = cleaned;
      updateBalanceInPlace();
    };
  });

  const roundDateEl = document.getElementById('round-date');
  if (roundDateEl) roundDateEl.onchange = (e) => (state.roundDate = e.target.value);

  const roundNoteEl = document.getElementById('round-note');
  if (roundNoteEl) roundNoteEl.oninput = (e) => (state.roundNote = e.target.value);

  const filterSel = appEl.querySelector('[data-action="filter-round-player"]');
  if (filterSel) {
    filterSel.onchange = (e) => {
      state.roundFilterPlayer = e.target.value;
      render();
    };
  }

  appEl.querySelectorAll('[data-action="filter-lol-player"]').forEach((sel) => {
    sel.onchange = (e) => {
      const key = e.target.dataset.filterKey;
      if (key) {
        state[key] = e.target.value;
        render();
      }
    };
  });

  const jumpLolSel = appEl.querySelector('[data-action="jump-lol-player"]');
  if (jumpLolSel) {
    jumpLolSel.onchange = (e) => {
      state.lolSelectedPlayer = e.target.value || '';
      pendingViewTransition = 'tab';
      pulseTopBar();
      render();
      window.scrollTo({ top: 0 });
    };
  }

  const lolAugSearch = document.getElementById('lol-aug-search-input');
  if (lolAugSearch) {
    lolAugSearch.oninput = (e) => {
      state.lolAugSearch = e.target.value;
      const listEl = document.getElementById('lol-aug-list-container');
      if (listEl && latestLolContext) {
        listEl.innerHTML = renderLolAugmentListHtml(state, latestLolContext.augmentStats.augments);
      }
    };
  }

  const newLolRiotIdEl = document.getElementById('new-lol-riot-id');
  if (newLolRiotIdEl) newLolRiotIdEl.oninput = (e) => (state.newLolRiotId = e.target.value);

  const addLolPlayerForm = document.getElementById('add-lol-player-form');
  if (addLolPlayerForm) {
    addLolPlayerForm.onsubmit = async (e) => {
      e.preventDefault();
      const riotId = state.newLolRiotId.trim();
      if (!riotId) return;
      try {
        const created = await api.addLolPlayer(riotId);
        state.lolPlayers.push(created);
        state.newLolRiotId = '';
        showToast(`已加入「${created.riotId}」並自動重算全部紀錄`);
      } catch (err) {
        showToast(err.message || '加入失敗', 'error');
      }
    };
  }

  const lolConfigForm = document.getElementById('lol-config-form');
  if (lolConfigForm) {
    lolConfigForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const updated = await api.updateLolConfig({
          minGamesThreshold: Number(e.target.minGamesThreshold.value),
        });
        state.lolConfig = { ...state.lolConfig, ...updated };
        showToast('排名門檻已更新');
      } catch (err) {
        showToast(err.message || '更新失敗', 'error');
      }
    };
  }

  const fanSearch = document.getElementById('fan-search-input');
  if (fanSearch) {
    fanSearch.oninput = (e) => {
      state.fanSearch = e.target.value;
      const listEl = document.getElementById('fan-list-container');
      if (listEl) listEl.innerHTML = renderFanListHtml(state);
    };
  }

  const newPlayerEl = document.getElementById('new-player-name');
  if (newPlayerEl) newPlayerEl.oninput = (e) => (state.newPlayerName = e.target.value);

  const addPlayerForm = document.getElementById('add-player-form');
  if (addPlayerForm) {
    addPlayerForm.onsubmit = async (e) => {
      e.preventDefault();
      const name = state.newPlayerName.trim();
      if (!name) return;
      try {
        const created = await api.addPlayer(state.activeSeasonId, name);
        state.players.push(created);
        state.newPlayerName = '';
        showToast(`已加入「${created.name}」`);
      } catch (err) {
        showToast(err.message || '加入失敗', 'error');
      }
    };
  }

  const roundForm = document.getElementById('round-form');
  if (roundForm) {
    roundForm.onsubmit = async (e) => {
      e.preventDefault();
      const bal = computeRoundBalance(state);
      if (!bal.isBalanced || state.submittingRound) return;

      const scores = {};
      for (const name of state.selectedRoundPlayers) {
        scores[name] = round2(Number(state.roundInputs[name]));
      }

      state.submittingRound = true;
      updateBalanceInPlace();
      try {
        const created = await api.addRound({
          seasonId: state.activeSeasonId,
          date: state.roundDate,
          scores,
          handStats: state.roundHandStats,
          note: state.roundNote.trim(),
        });
        state.rounds.push(created);
        state.selectedRoundPlayers = [];
        state.roundInputs = {};
        state.roundHandStats = {};
        state.roundNote = '';
        showToast(`已儲存第 ${created.roundNumber} 圈`);
      } catch (err) {
        showToast(err.message || '儲存失敗', 'error');
      } finally {
        state.submittingRound = false;
        render();
      }
    };
  }

  const changePinForm = document.getElementById('change-pin-form');
  if (changePinForm) {
    changePinForm.onsubmit = async (e) => {
      e.preventDefault();
      const curPin = e.target.currentPin.value.trim();
      const newPin = e.target.newPin.value.trim();
      try {
        await api.changePin(curPin, newPin);
        e.target.reset();
        showToast('PIN 碼已更新');
      } catch (err) {
        showToast(err.message || '更新 PIN 碼失敗', 'error');
      }
    };
  }

  const seasonConfigForm = document.getElementById('season-config-form');
  if (seasonConfigForm) {
    seasonConfigForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const updated = await api.updateSeason(state.activeSeasonId, {
          basePointsPerRound: Number(e.target.basePointsPerRound.value),
          attendanceThreshold: Number(e.target.attendanceThresholdPct.value) / 100,
          hkdDivisor: Number(e.target.hkdDivisor.value),
        });
        const idx = state.seasons.findIndex((s) => s.id === updated.id);
        if (idx >= 0) {
          state.seasons[idx] = { ...state.seasons[idx], ...updated };
        }
        showToast('計分參數已更新');
      } catch (err) {
        showToast(err.message || '更新失敗', 'error');
      }
    };
  }
}

async function boot() {
  render();
  try {
    const status = await api.getAuthStatus();
    state.authenticated = Boolean(status?.authenticated);
  } catch {
    state.authenticated = false;
  } finally {
    state.checkingAuth = false;
  }
  if (state.authenticated) {
    await loadLeagueData();
  } else {
    render();
  }
}

window.addEventListener('hashchange', () => {
  const parsed = parseRouteString(window.location.hash);
  if (!parsed) return;
  const modChanged = parsed.activeModule !== state.activeModule;
  const tabChanged =
    (parsed.mahjongTab && parsed.mahjongTab !== state.mahjongTab) ||
    (parsed.lolTab && parsed.lolTab !== state.lolTab);
  state.activeModule = parsed.activeModule;
  if (parsed.mahjongTab) state.mahjongTab = parsed.mahjongTab;
  if (parsed.lolTab) state.lolTab = parsed.lolTab;
  if (state.authenticated) {
    if (modChanged || tabChanged) {
      pendingViewTransition = modChanged ? 'module' : 'tab';
      pulseTopBar();
    }
    render();
  }
});

boot();
