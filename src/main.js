import './styles.css';
import seedData from '../seed-data.json';
import {
  auth,
  db,
  ADMIN_EMAIL,
  OperationType,
  handleFirestoreError,
  signInWithGoogle,
  signOutUser,
  getStandaloneUrl,
  isEmbeddedIframe,
} from './firebase.js';
import { computeStandings, exportSeasonExcel, formatPct, formatSigned, round2 } from './scoring.js';
import { onAuthStateChanged } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore';

const INITIAL_2027_PLAYERS = [
  { name: 'Bao', team: '巴塞隆納', order: 1 },
  { name: 'Kwan', team: '熱刺', order: 2 },
  { name: 'Terrance', team: '兵工廠', order: 3 },
  { name: 'John Choi', team: '皇家馬德里', order: 4 },
  { name: 'Him', team: '利物浦', order: 5 },
  { name: 'Harry', team: '巴黎聖日耳門', order: 6 },
  { name: 'Jo9', team: '曼聯', order: 7 },
  { name: '青雲哥', team: '待定', order: 8 },
];

const state = {
  authReady: false,
  user: null,
  isAdmin: false,
  isMember: false,
  membershipChecked: false,
  seeding: false,
  authError: '',
  showPopupFallback: false,
  toast: null, // { type: 'info' | 'error', text: string }

  activeTab: 'standings', // 'standings' | 'rounds' | 'fan' | 'admin'
  activeSeasonId: '2027',
  expandedPlayers: new Set(),
  showTeamsPanel: false,
  showTeamPool: false,

  seasons: [],
  players: [],
  rounds: [],
  fanRules: [],
  invites: [],

  // Round logging form state
  roundDate: new Date().toISOString().slice(0, 10),
  roundNote: '',
  selectedRoundPlayers: [],
  roundInputs: {},
  roundFilterPlayer: 'ALL',
  submittingRound: false,

  // New player form state
  newPlayerName: '',
  newPlayerTeam: '待定',

  // Fan table filters
  fanSearch: '',
  fanCategory: '全部',

  // Admin invite form
  inviteEmail: '',
  inviteLabel: '',
};

let unsubListeners = [];

function clearListeners() {
  for (const unsub of unsubListeners) {
    try {
      unsub();
    } catch {
      // ignore cleanup error
    }
  }
  unsubListeners = [];
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(text, type = 'info') {
  state.toast = { text, type };
  render();
  setTimeout(() => {
    if (state.toast?.text === text) {
      state.toast = null;
      render();
    }
  }, 4500);
}

function getCurrentSeason() {
  return (
    state.seasons.find((s) => s.id === state.activeSeasonId) || {
      id: state.activeSeasonId,
      name: `${state.activeSeasonId} 賽季`,
      year: Number(state.activeSeasonId) || 2027,
      basePointsPerRound: 4,
      attendanceThreshold: 0.45,
      hkdDivisor: 3,
      topZoneCount: 4,
      relegationCount: 2,
      isArchived: state.activeSeasonId === '2026',
    }
  );
}

function getSeasonPlayers(seasonId = state.activeSeasonId) {
  return state.players
    .filter((p) => p.seasonId === seasonId)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
}

function getSeasonRounds(seasonId = state.activeSeasonId) {
  return state.rounds
    .filter((r) => r.seasonId === seasonId)
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return (b.roundNumber || 0) - (a.roundNumber || 0);
    });
}

async function seedInitialData(user) {
  state.seeding = true;
  render();
  try {
    const uid = user.uid;
    const ops = [];

    // 1. Seasons 2027 & 2026
    ops.push({
      ref: doc(db, 'seasons', '2027'),
      data: {
        id: '2027',
        name: '摸文風聯 2027 賽季',
        year: 2027,
        basePointsPerRound: 4,
        attendanceThreshold: 0.45,
        hkdDivisor: 3,
        topZoneCount: 4,
        relegationCount: 2,
        isArchived: false,
        ownerId: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
    ops.push({
      ref: doc(db, 'seasons', '2026'),
      data: {
        id: '2026',
        name: '摸文風聯 2026 歷史賽季',
        year: 2026,
        basePointsPerRound: 4,
        attendanceThreshold: 0.45,
        hkdDivisor: 3,
        topZoneCount: 4,
        relegationCount: 2,
        isArchived: true,
        ownerId: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });

    // 2. 2027 Players (8 candidates)
    for (const p of INITIAL_2027_PLAYERS) {
      ops.push({
        ref: doc(db, 'players', `2027_${p.order}_${encodeURIComponent(p.name)}`),
        data: {
          seasonId: '2027',
          name: p.name,
          team: p.team,
          active: true,
          order: p.order,
          ownerId: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }

    // 3. 2026 Historical Players (10 players)
    seedData.players2026.forEach((name, idx) => {
      ops.push({
        ref: doc(db, 'players', `2026_${idx + 1}_${encodeURIComponent(name)}`),
        data: {
          seasonId: '2026',
          name,
          team: seedData.playerTeams[name] || '待定',
          active: true,
          order: idx + 1,
          ownerId: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    });

    // 4. 2026 Historical Rounds (117 rounds)
    for (const r of seedData.rounds2026) {
      ops.push({
        ref: doc(db, 'rounds', `2026_r_${String(r.roundIndex).padStart(3, '0')}`),
        data: {
          seasonId: '2026',
          date: r.date,
          roundNumber: r.roundIndex,
          scores: r.scores,
          note: '',
          createdBy: uid,
          createdByName: '2026 歷史匯入',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }

    // 5. Fan Rules (136 rules)
    for (const f of seedData.fanTable) {
      ops.push({
        ref: doc(db, 'fan_rules', f.id),
        data: {
          order: f.order,
          category: f.category,
          name: f.name,
          fan: String(f.fan),
          unit: f.unit || '番',
          remarks: f.remarks || '',
          ownerId: uid,
          updatedAt: serverTimestamp(),
        },
      });
    }

    // Commit in chunks of 400
    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      for (const item of ops.slice(i, i + 400)) {
        batch.set(item.ref, item.data, { merge: true });
      }
      await batch.commit();
    }
    showToast('已完成 2027 新賽季、2026 歷史數據及 136 項番表初始化！');
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.WRITE, 'seed');
    showToast(`初始化資料失敗：${info.error}`, 'error');
  } finally {
    state.seeding = false;
    render();
  }
}

function subscribeClubData() {
  clearListeners();

  unsubListeners.push(
    onSnapshot(
      collection(db, 'seasons'),
      (snap) => {
        state.seasons = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (b.year || 0) - (a.year || 0));
        render();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'seasons');
      }
    )
  );

  unsubListeners.push(
    onSnapshot(
      collection(db, 'players'),
      (snap) => {
        state.players = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        render();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'players');
      }
    )
  );

  unsubListeners.push(
    onSnapshot(
      collection(db, 'rounds'),
      (snap) => {
        state.rounds = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        render();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'rounds');
      }
    )
  );

  unsubListeners.push(
    onSnapshot(
      collection(db, 'fan_rules'),
      (snap) => {
        state.fanRules = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.order || 0) - (b.order || 0));
        render();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'fan_rules');
      }
    )
  );

  if (state.isAdmin) {
    unsubListeners.push(
      onSnapshot(
        collection(db, 'club_invites'),
        (snap) => {
          state.invites = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (a.email || '').localeCompare(b.email || ''));
          render();
        },
        (err) => {
          handleFirestoreError(err, OperationType.LIST, 'club_invites');
        }
      )
    );
  }
}

async function handleAuthChange(user) {
  clearListeners();
  state.user = user;
  state.authReady = true;
  state.isAdmin = false;
  state.isMember = false;
  state.membershipChecked = false;
  state.seasons = [];
  state.players = [];
  state.rounds = [];
  state.fanRules = [];
  state.invites = [];

  if (!user) {
    state.membershipChecked = true;
    render();
    return;
  }

  const emailLower = (user.email || '').trim().toLowerCase();
  const isVerified = user.emailVerified === true;
  const isAdmin = isVerified && emailLower === ADMIN_EMAIL;

  state.isAdmin = isAdmin;

  if (isAdmin) {
    state.isMember = true;
    state.membershipChecked = true;
    render();
    try {
      const seasonSnap = await getDoc(doc(db, 'seasons', '2027'));
      if (!seasonSnap.exists()) {
        await seedInitialData(user);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, 'seasons/2027');
    }
    subscribeClubData();
    return;
  }

  if (isVerified && emailLower) {
    try {
      const inviteSnap = await getDoc(doc(db, 'club_invites', emailLower));
      state.isMember = inviteSnap.exists();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `club_invites/${emailLower}`);
      state.isMember = false;
    }
  }

  state.membershipChecked = true;
  render();

  if (state.isMember) {
    subscribeClubData();
  }
}

// ============================================================================
// Actions (Firestore Mutations)
// ============================================================================

async function triggerSignIn() {
  state.authError = '';
  if (isEmbeddedIframe()) {
    state.showPopupFallback = true;
  }
  render();
  try {
    await signInWithGoogle();
  } catch (err) {
    const code = err?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain'
    ) {
      state.showPopupFallback = true;
    }
    state.authError =
      code === 'auth/unauthorized-domain'
        ? '此網址的登入授權正在同步中，請稍候約 60 秒再重新整理頁面，或按下方連結於獨立瀏覽器分頁登入。'
        : `登入未能完成（${code || err?.message || '請重試'}）。`;
    render();
  }
}

async function handleSubmitRound(event) {
  event.preventDefault();
  if (!state.user || !state.isMember) {
    await triggerSignIn();
    return;
  }

  const chosen = state.selectedRoundPlayers;
  if (chosen.length < 2) {
    showToast('請至少選擇 2 位出賽玩家（一般為 4 位）。', 'error');
    return;
  }

  const scores = {};
  let sum = 0;
  for (const name of chosen) {
    const raw = state.roundInputs[name];
    if (raw === '' || raw === undefined || raw === null || Number.isNaN(Number(raw))) {
      showToast(`請填寫「${name}」的番數。`, 'error');
      return;
    }
    const val = round2(Number(raw));
    scores[name] = val;
    sum += val;
  }

  sum = round2(sum);
  if (Math.abs(sum) > 0.01) {
    showToast(`各家番數總和必須為 0（目前差額：${formatSigned(sum)}）。`, 'error');
    return;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(state.roundDate)) {
    showToast('請選擇正確日期。', 'error');
    return;
  }

  state.submittingRound = true;
  render();
  try {
    const existing = getSeasonRounds(state.activeSeasonId);
    const nextNum = existing.reduce((max, r) => Math.max(max, Number(r.roundNumber) || 0), 0) + 1;
    await addDoc(collection(db, 'rounds'), {
      seasonId: state.activeSeasonId,
      date: state.roundDate,
      roundNumber: nextNum,
      scores,
      note: (state.roundNote || '').trim().slice(0, 200),
      createdBy: state.user.uid,
      createdByName: (state.user.displayName || state.user.email || '成員').slice(0, 100),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    state.selectedRoundPlayers = [];
    state.roundInputs = {};
    state.roundNote = '';
    showToast(`已記錄第 ${nextNum} 圈番數！聯賽排名已即時更新。`);
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.CREATE, 'rounds');
    showToast(`記錄失敗：${info.error}`, 'error');
  } finally {
    state.submittingRound = false;
    render();
  }
}

async function handleDeleteRound(roundId) {
  if (!window.confirm('確定要刪除此圈紀錄？刪除後總分與排名會即時重新計算。')) return;
  try {
    await deleteDoc(doc(db, 'rounds', roundId));
    showToast('已刪除該圈紀錄。');
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.DELETE, `rounds/${roundId}`);
    showToast(`刪除失敗：${info.error}`, 'error');
  }
}

async function handleAddPlayer(event) {
  event.preventDefault();
  if (!state.user || !state.isMember) {
    await triggerSignIn();
    return;
  }
  const name = state.newPlayerName.trim().slice(0, 50);
  const team = (state.newPlayerTeam || '待定').trim().slice(0, 50);
  if (!name) {
    showToast('請輸入新玩家名稱。', 'error');
    return;
  }
  const existing = getSeasonPlayers(state.activeSeasonId);
  if (existing.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    showToast(`「${name}」已經在 ${state.activeSeasonId} 賽季名單中。`, 'error');
    return;
  }

  try {
    const nextOrder = existing.reduce((m, p) => Math.max(m, Number(p.order) || 0), 0) + 1;
    await addDoc(collection(db, 'players'), {
      seasonId: state.activeSeasonId,
      name,
      team,
      active: true,
      order: nextOrder,
      ownerId: state.user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    state.newPlayerName = '';
    state.newPlayerTeam = '待定';
    showToast(`已加入新玩家「${name}」（${team}）。`);
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.CREATE, 'players');
    showToast(`加入玩家失敗：${info.error}`, 'error');
  }
}

async function handleUpdatePlayerTeam(playerId, newTeam) {
  if (!state.user || !state.isMember) return;
  try {
    await updateDoc(doc(db, 'players', playerId), {
      team: newTeam.trim().slice(0, 50) || '待定',
      updatedAt: serverTimestamp(),
    });
    showToast('已更新所屬球隊。');
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.UPDATE, `players/${playerId}`);
    showToast(`更新球隊失敗：${info.error}`, 'error');
  }
}

async function handleAddInvite(event) {
  event.preventDefault();
  if (!state.isAdmin) return;
  const email = state.inviteEmail.trim().toLowerCase();
  const label = state.inviteLabel.trim().slice(0, 60) || email.split('@')[0];
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+[.][a-zA-Z]{2,}$/.test(email)) {
    showToast('請輸入有效的電郵地址（例如 friend@gmail.com）。', 'error');
    return;
  }
  try {
    await setDoc(doc(db, 'club_invites', email), {
      email,
      label,
      ownerId: state.user.uid,
      createdAt: serverTimestamp(),
    });
    state.inviteEmail = '';
    state.inviteLabel = '';
    showToast(`已授權 ${email}（${label}）存取摸文風聯。`);
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.WRITE, `club_invites/${email}`);
    showToast(`授權失敗：${info.error}`, 'error');
  }
}

async function handleRemoveInvite(emailId) {
  if (!state.isAdmin) return;
  if (!window.confirm(`確定移除 ${emailId} 的存取權限？`)) return;
  try {
    await deleteDoc(doc(db, 'club_invites', emailId));
    showToast(`已移除 ${emailId}。`);
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.DELETE, `club_invites/${emailId}`);
    showToast(`移除失敗：${info.error}`, 'error');
  }
}

async function handleUpdateSeasonConfig(event) {
  event.preventDefault();
  if (!state.isAdmin) return;
  const form = event.target;
  const basePointsPerRound = Number(form.basePointsPerRound.value);
  const attendanceThreshold = Number(form.attendanceThresholdPct.value) / 100;
  const hkdDivisor = Number(form.hkdDivisor.value);
  const topZoneCount = Number(form.topZoneCount.value);
  const relegationCount = Number(form.relegationCount.value);

  if (
    Number.isNaN(basePointsPerRound) ||
    basePointsPerRound < 0 ||
    basePointsPerRound > 100 ||
    Number.isNaN(attendanceThreshold) ||
    attendanceThreshold < 0.05 ||
    attendanceThreshold > 1
  ) {
    showToast('請輸入有效的計分參數。', 'error');
    return;
  }

  try {
    await updateDoc(doc(db, 'seasons', state.activeSeasonId), {
      basePointsPerRound,
      attendanceThreshold: round2(attendanceThreshold),
      hkdDivisor,
      topZoneCount,
      relegationCount,
      updatedAt: serverTimestamp(),
    });
    showToast(`已更新 ${state.activeSeasonId} 賽季計分參數！`);
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.UPDATE, `seasons/${state.activeSeasonId}`);
    showToast(`更新失敗：${info.error}`, 'error');
  }
}

// ============================================================================
// Rendering
// ============================================================================

function renderZoneBlock({ zoneKey, title, rangeLabel, notes, players, showTeamInline }) {
  const rowsHtml =
    players.length === 0
      ? `<div class="round-item" style="color: var(--text-tertiary);">暫無分區成員</div>`
      : players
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
                    <div class="player-name-block">
                      <div class="player-name">
                        <span>${escapeHtml(p.name)}</span>
                        ${isLeader ? '<span class="crown-badge">至尊雀王</span>' : ''}
                      </div>
                      <div class="player-subline">
                        ${showTeamInline ? `${escapeHtml(p.team)} · ` : ''}勝率 ${formatPct(p.winRate)} · ${isExpanded ? '收起詳情' : '點擊展開'}
                      </div>
                    </div>
                  </div>
                  <div class="ledger-col-att align-right">
                    <div class="cell-primary tabular">${p.games} 圈</div>
                    <div class="cell-secondary tabular">出賽率 ${formatPct(p.attendance)}</div>
                  </div>
                  <div class="ledger-col-fan align-right">
                    <div class="cell-primary tabular ${fanClass}">${formatSigned(p.fan, p.fan % 1 !== 0 ? 1 : 0)} 番</div>
                    <div class="cell-secondary tabular">HKD ${formatSigned(p.hkd, 1)}</div>
                  </div>
                  <div class="ledger-col-score align-right">
                    <div class="score-total tabular ${scoreClass}">${p.totalScore.toFixed(2)}</div>
                    <div class="cell-secondary tabular">底 ${p.attendancePoints} / 番 ${formatSigned(p.fanPoints, 1)}</div>
                  </div>
                </button>
                ${
                  isExpanded
                    ? `
                  <div class="ledger-detail">
                    <div class="detail-grid">
                      <div>
                        <div class="detail-stat-label">出勤底分</div>
                        <div class="detail-stat-val tabular">+${p.attendancePoints.toFixed(0)} 分</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">番數分（係數 ×${p.multiplier.toFixed(2)}）</div>
                        <div class="detail-stat-val tabular ${fanClass}">${formatSigned(p.fanPoints, 2)} 分</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">場均番數 / 獲利</div>
                        <div class="detail-stat-val tabular">${formatSigned(p.avgFan, 1)} 番（HKD ${formatSigned(p.avgHkd, 1)}）</div>
                      </div>
                      <div>
                        <div class="detail-stat-label">單圈最高 / 最慘</div>
                        <div class="detail-stat-val tabular">${p.maxWin !== null ? formatSigned(p.maxWin) : '—'} / ${p.maxLose !== null ? formatSigned(p.maxLose) : '—'}</div>
                      </div>
                    </div>
                  </div>
                `
                    : ''
                }
              </div>
            `;
          })
          .join('');

  return `
    <section class="zone-block zone-${zoneKey}">
      <div class="zone-header">
        <div class="zone-title-group">
          <h2 class="zone-title">${escapeHtml(title)}</h2>
          <span class="zone-range">${escapeHtml(rangeLabel)}</span>
        </div>
        <span class="section-meta">${players.length} 位成員</span>
      </div>
      <p class="zone-notes">${notes}</p>
      <div class="ledger-head">
        <div>排名與玩家</div>
        <div class="align-right">出賽次數與比率</div>
        <div class="align-right">總番數與盈虧</div>
        <div class="align-right">聯賽總分</div>
      </div>
      <div>${rowsHtml}</div>
    </section>
  `;
}

function renderStandingsView(season, standingsResult) {
  const seasonPlayers = getSeasonPlayers(season.id);
  const assignedTeams = new Set(seasonPlayers.map((p) => p.team));
  const yearNext = Number(season.year || 2027) + 1;
  const totalPlayers = standingsResult.standings.length;
  const topEnd = Math.min(season.topZoneCount || 4, totalPlayers);
  const relCount = season.relegationCount || 2;
  const dangerStart = topEnd + 1;
  const dangerEnd = Math.max(dangerStart - 1, totalPlayers - relCount);

  return `
    <div class="toolbar-row">
      <div class="segmented" role="group" aria-label="賽季切換">
        ${['2027', '2026']
          .map(
            (sid) => `
          <button type="button" class="segmented-btn ${state.activeSeasonId === sid ? 'is-active' : ''}" data-action="switch-season" data-season="${sid}">
            ${sid} 賽季${sid === '2026' ? '（歷史）' : ''}
          </button>
        `
          )
          .join('')}
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <button type="button" class="btn btn-outline btn-sm" data-action="export-excel">匯出 ${escapeHtml(season.year)} Excel</button>
      </div>
    </div>

    ${renderZoneBlock({
      zoneKey: 'top',
      title: '頂尖聯賽區',
      rangeLabel: `Ranking 1 – ${topEnd}`,
      notes: `你們是精英，擁有最大特權。賽季尾第一名可在群組自封「摸文風聯至尊雀王」稱號；榮譽之戰將於 ${yearNext} 年年初舉行（參賽者：第一至四名）。`,
      players: standingsResult.zones.top,
      showTeamInline: state.showTeamsPanel,
    })}

    ${
      standingsResult.zones.danger.length > 0
        ? renderZoneBlock({
            zoneKey: 'danger',
            title: '危險區',
            rangeLabel: `Ranking ${dangerStart} – ${dangerEnd}`,
            notes: '危險區成員請反省自己的牌力和智商，請好好努力做返正常人。',
            players: standingsResult.zones.danger,
            showTeamInline: state.showTeamsPanel,
          })
        : ''
    }

    ${
      standingsResult.zones.relegation.length > 0
        ? renderZoneBlock({
            zoneKey: 'relegation',
            title: '準備降班區',
            rangeLabel: `Ranking ${totalPlayers - standingsResult.zones.relegation.length + 1} – ${totalPlayers}`,
            notes: `已降班成員不能和頂尖聯賽區球隊打麻雀，只可與危險區球隊作賽；如連續兩季降班區，請自行離開群組。（${season.year} 年 12 月 31 日結算）`,
            players: standingsResult.zones.relegation,
            showTeamInline: state.showTeamsPanel,
          })
        : ''
    }

    <div class="formula-box">
      <strong>${escapeHtml(season.year)} 計分公式（強化方案 B）：</strong>
      總分 = 出勤底分（每圈 +${season.basePointsPerRound} 分）＋ 番數分（達標門檻 ${Math.round(season.attendanceThreshold * 100)}%：正番未達標按比例折讓、達標後加乘；負番達標享常客護盾最多減扣一半）。金額以 1 港幣 = ${season.hkdDivisor} 番換算。
    </div>

    <!-- Hidden Teams & Add New Player Drawer (collapsed by default per requirement) -->
    <section class="collapsible-panel">
      <button type="button" class="collapsible-trigger" data-action="toggle-teams-panel" aria-expanded="${state.showTeamsPanel}">
        <div>
          <strong style="font-family: var(--font-serif); font-size: 16px;">現時球隊與玩家名單管理</strong>
          <div style="font-size: 12px; color: var(--text-tertiary); margin-top: 2px;">
            預設隱藏球隊分配 · 可在此查看／更改球隊或加入新玩家
          </div>
        </div>
        <span class="btn btn-outline btn-sm">${state.showTeamsPanel ? '隱藏名單' : '展開查看'}</span>
      </button>
      ${
        state.showTeamsPanel
          ? `
        <div class="collapsible-body">
          <h3 style="font-family: var(--font-serif); font-size: 17px; margin: 0 0 14px;">${escapeHtml(season.year)} 參賽名單與所屬球隊</h3>
          <div class="roster-grid">
            ${seasonPlayers
              .map(
                (p) => `
              <div class="roster-row">
                <strong>${escapeHtml(p.name)}</strong>
                <select class="select" style="width: 180px; padding: 6px 10px; font-size: 13px;" data-action="change-team" data-player-id="${escapeHtml(p.id)}" ${season.isArchived && !state.isAdmin ? 'disabled' : ''}>
                  <option value="待定" ${p.team === '待定' ? 'selected' : ''}>待定</option>
                  ${seedData.availableTeams
                    .map((t) => `<option value="${escapeHtml(t)}" ${p.team === t ? 'selected' : ''}>${escapeHtml(t)}</option>`)
                    .join('')}
                  ${!seedData.availableTeams.includes(p.team) && p.team && p.team !== '待定' ? `<option value="${escapeHtml(p.team)}" selected>${escapeHtml(p.team)}</option>` : ''}
                </select>
              </div>
            `
              )
              .join('')}
          </div>

          <hr style="border:none; border-top:1px solid var(--border); margin: 24px 0;" />

          <h3 style="font-family: var(--font-serif); font-size: 17px; margin: 0 0 14px;">加入新玩家</h3>
          <form id="add-player-form" class="form-grid" style="margin-bottom: 12px; align-items: end;">
            <div class="field">
              <label class="field-label" for="new-player-name">玩家名稱</label>
              <input id="new-player-name" class="input" type="text" maxlength="50" placeholder="例如：新血名稱" value="${escapeHtml(state.newPlayerName)}" required />
            </div>
            <div class="field">
              <label class="field-label" for="new-player-team">選擇球隊</label>
              <select id="new-player-team" class="select">
                <option value="待定">待定</option>
                ${seedData.availableTeams.map((t) => `<option value="${escapeHtml(t)}" ${state.newPlayerTeam === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
              </select>
            </div>
            <div style="grid-column: 1 / -1;">
              <button type="submit" class="btn btn-primary">加入 ${escapeHtml(season.year)} 賽季名單</button>
            </div>
          </form>

          <div style="margin-top: 22px;">
            <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-team-pool">
              ${state.showTeamPool ? '收起現時可用球隊池（44 隊）' : '查看現時可用球隊池（44 隊）'}
            </button>
            ${
              state.showTeamPool
                ? `
              <div class="team-pool-tags">
                ${seedData.availableTeams
                  .map((t) => `<span class="team-tag ${assignedTeams.has(t) ? 'is-assigned' : ''}">${escapeHtml(t)}</span>`)
                  .join('')}
              </div>
            `
                : ''
            }
          </div>
        </div>
      `
          : ''
      }
    </section>
  `;
}

function renderRoundsView(season) {
  const seasonPlayers = getSeasonPlayers(season.id);
  const seasonRounds = getSeasonRounds(season.id);
  const filteredRounds =
    state.roundFilterPlayer === 'ALL'
      ? seasonRounds
      : seasonRounds.filter((r) => r.scores && r.scores[state.roundFilterPlayer] !== undefined);

  // Compute live sum of currently entered values
  let enteredCount = 0;
  let runningSum = 0;
  for (const name of state.selectedRoundPlayers) {
    const raw = state.roundInputs[name];
    if (raw !== '' && raw !== undefined && raw !== null && !Number.isNaN(Number(raw))) {
      enteredCount += 1;
      runningSum += Number(raw);
    }
  }
  runningSum = round2(runningSum);
  const allFilled = state.selectedRoundPlayers.length >= 2 && enteredCount === state.selectedRoundPlayers.length;
  const isBalanced = allFilled && Math.abs(runningSum) <= 0.01;
  const canAutoBalance =
    state.selectedRoundPlayers.length >= 2 && enteredCount === state.selectedRoundPlayers.length - 1;

  return `
    <div class="toolbar-row">
      <div class="segmented">
        ${['2027', '2026']
          .map(
            (sid) => `
          <button type="button" class="segmented-btn ${state.activeSeasonId === sid ? 'is-active' : ''}" data-action="switch-season" data-season="${sid}">
            ${sid} 賽季
          </button>
        `
          )
          .join('')}
      </div>
      <span class="section-meta">共 ${seasonRounds.length} 圈紀錄</span>
    </div>

    ${
      !season.isArchived || state.isAdmin
        ? `
      <section class="section-block">
        <div class="section-header">
          <h2 class="section-title">記錄新一圈番數（${escapeHtml(season.year)}）</h2>
          <span class="section-meta">東南西北一圈 · 四家總和須等於 0</span>
        </div>

        <form id="round-form" class="editorial-card">
          <div class="form-grid">
            <div class="field">
              <label class="field-label" for="round-date">日期</label>
              <input id="round-date" class="input" type="date" value="${escapeHtml(state.roundDate)}" required />
            </div>
            <div class="field">
              <label class="field-label" for="round-note">備註（選填）</label>
              <input id="round-note" class="input" type="text" maxlength="200" placeholder="例如：十三幺／換人記分" value="${escapeHtml(state.roundNote)}" />
            </div>
          </div>

          <div class="field" style="margin-bottom: 14px;">
            <span class="field-label">選擇出賽玩家（已選 ${state.selectedRoundPlayers.length} 位）</span>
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
            <div class="score-inputs-grid">
              ${state.selectedRoundPlayers
                .map(
                  (name) => `
                <div class="score-input-box">
                  <label for="score-${escapeHtml(name)}" style="font-weight: 600;">${escapeHtml(name)}</label>
                  <input
                    id="score-${escapeHtml(name)}"
                    class="input tabular"
                    type="number"
                    step="0.5"
                    placeholder="0"
                    data-score-player="${escapeHtml(name)}"
                    value="${escapeHtml(state.roundInputs[name] ?? '')}"
                  />
                </div>
              `
                )
                .join('')}
            </div>

            <div class="balance-bar ${allFilled ? (isBalanced ? 'is-balanced' : 'is-unbalanced') : ''}">
              <div>
                <strong>零和核對：</strong>
                <span class="tabular">
                  ${
                    allFilled
                      ? isBalanced
                        ? '總和 = 0（核對正確）'
                        : `總和 = ${formatSigned(runningSum)}（須為 0）`
                      : `已填 ${enteredCount}/${state.selectedRoundPlayers.length} 位 · 目前累計 ${formatSigned(runningSum)}`
                  }
                </span>
              </div>
              ${
                canAutoBalance
                  ? `<button type="button" class="btn btn-outline btn-sm" data-action="auto-balance">自動填入最後一家（${formatSigned(-runningSum)}）</button>`
                  : ''
              }
            </div>
          `
              : `<p style="color: var(--text-tertiary); font-size: 14px; margin: 16px 0;">請點擊上方玩家名稱以輸入該圈番數。</p>`
          }

          <div style="display:flex; gap:12px; flex-wrap:wrap;">
            <button type="submit" class="btn btn-primary" ${!isBalanced || state.submittingRound ? 'disabled' : ''}>
              ${state.submittingRound ? '儲存中...' : '儲存本圈紀錄'}
            </button>
            ${
              state.selectedRoundPlayers.length > 0
                ? `<button type="button" class="btn btn-outline" data-action="clear-round-form">重設</button>`
                : ''
            }
          </div>
        </form>
      </section>
    `
        : ''
    }

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">歷史圈數明細</h2>
        <div>
          <select class="select" style="width:auto; min-width:150px; padding:6px 10px; font-size:13px;" data-action="filter-round-player" aria-label="篩選玩家">
            <option value="ALL" ${state.roundFilterPlayer === 'ALL' ? 'selected' : ''}>全部玩家（${seasonRounds.length} 圈）</option>
            ${seasonPlayers
              .map((p) => `<option value="${escapeHtml(p.name)}" ${state.roundFilterPlayer === p.name ? 'selected' : ''}>只看 ${escapeHtml(p.name)}</option>`)
              .join('')}
          </select>
        </div>
      </div>

      ${
        filteredRounds.length === 0
          ? `<div class="editorial-card" style="color: var(--text-tertiary);">暫時未有圈數紀錄。打完第一圈就喺上面入數啦！</div>`
          : `
        <div class="round-list">
          ${filteredRounds
            .map((r) => {
              const entries = Object.entries(r.scores || {}).sort((a, b) => Number(b[1]) - Number(a[1]));
              const canDelete = state.isAdmin || (state.user && r.createdBy === state.user.uid);
              return `
                <article class="round-item">
                  <div class="round-item-head">
                    <div>
                      <span class="round-date tabular">${escapeHtml(r.date)}</span>
                      <span class="section-meta" style="margin-left:10px;">第 ${r.roundNumber || '—'} 圈${r.note ? ` · ${escapeHtml(r.note)}` : ''}</span>
                    </div>
                    ${
                      canDelete
                        ? `<button type="button" class="btn btn-ghost btn-sm" data-action="delete-round" data-round-id="${escapeHtml(r.id)}">刪除</button>`
                        : ''
                    }
                  </div>
                  <div class="round-scores-grid">
                    ${entries
                      .map(([pName, val]) => {
                        const num = Number(val);
                        const cls = num > 0 ? 'val-pos' : num < 0 ? 'val-neg' : '';
                        return `
                          <div class="round-score-pill">
                            <span>${escapeHtml(pName)}</span>
                            <strong class="tabular ${cls}">${formatSigned(num, num % 1 !== 0 ? 1 : 0)}</strong>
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

function renderFanView() {
  const sourceRules = state.fanRules.length > 0 ? state.fanRules : seedData.fanTable;
  const categories = ['全部', ...Array.from(new Set(sourceRules.map((r) => r.category)))];
  const kw = state.fanSearch.trim().toLowerCase();
  const filtered = sourceRules.filter((r) => {
    const matchCat = state.fanCategory === '全部' || r.category === state.fanCategory;
    const matchKw =
      !kw ||
      r.name.toLowerCase().includes(kw) ||
      r.category.toLowerCase().includes(kw) ||
      (r.remarks || '').toLowerCase().includes(kw);
    return matchCat && matchKw;
  });

  return `
    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">摸文風聯正式番表</h2>
        <span class="section-meta">顯示 ${filtered.length} / ${sourceRules.length} 項</span>
      </div>

      <div class="fan-filter-bar">
        <input
          id="fan-search-input"
          class="input"
          type="search"
          placeholder="搜尋牌型、類別或備註（例如：清一色、叮、嚦咕、暗槓）..."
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

      <div class="fan-list">
        ${
          filtered.length === 0
            ? `<div class="fan-row"><div style="color:var(--text-tertiary);">找不到符合的番數項目。</div></div>`
            : filtered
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
                .join('')
        }
      </div>
    </section>
  `;
}

function renderAdminView(season) {
  return `
    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">自己人白名單管理</h2>
        <span class="section-meta">只有白名單內的 Google 帳戶可登入查閱及入數</span>
      </div>

      <div class="editorial-card" style="margin-bottom: 24px;">
        <form id="invite-form" class="form-grid" style="margin-bottom: 0; align-items: end;">
          <div class="field">
            <label class="field-label" for="invite-email">朋友 Google 電郵</label>
            <input id="invite-email" class="input" type="email" maxlength="320" placeholder="friend@gmail.com" value="${escapeHtml(state.inviteEmail)}" required />
          </div>
          <div class="field">
            <label class="field-label" for="invite-label">稱呼（對應玩家）</label>
            <input id="invite-label" class="input" type="text" maxlength="60" placeholder="例如：Bao / 青雲哥" value="${escapeHtml(state.inviteLabel)}" />
          </div>
          <div style="grid-column: 1 / -1;">
            <button type="submit" class="btn btn-primary">加入白名單</button>
          </div>
        </form>
      </div>

      <div class="round-list">
        <div class="round-item" style="display:flex; justify-content:space-between; align-items:center; gap:12px;">
          <div>
            <strong>${escapeHtml(ADMIN_EMAIL)}</strong>
            <div class="cell-secondary">管理員（擁有完整管理權限）</div>
          </div>
          <span class="crown-badge">ADMIN</span>
        </div>
        ${
          state.invites.length === 0
            ? `<div class="round-item" style="color: var(--text-tertiary);">尚未加入其他朋友電郵。將朋友的 Gmail 加入上方白名單，佢哋即可用 Google 登入記分。</div>`
            : state.invites
                .map(
                  (inv) => `
              <div class="round-item" style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
                <div>
                  <strong>${escapeHtml(inv.label || inv.email)}</strong>
                  <div class="cell-secondary">${escapeHtml(inv.email)}</div>
                </div>
                <button type="button" class="btn btn-outline btn-sm" data-action="remove-invite" data-email-id="${escapeHtml(inv.id)}">移除</button>
              </div>
            `
                )
                .join('')
        }
      </div>
    </section>

    <section class="section-block">
      <div class="section-header">
        <h2 class="section-title">${escapeHtml(season.year)} 賽季計分參數</h2>
        <span class="section-meta">修改後即時套用至全季排名</span>
      </div>

      <form id="season-config-form" class="editorial-card">
        <div class="form-grid">
          <div class="field">
            <label class="field-label" for="cfg-base">每圈出勤底分</label>
            <input id="cfg-base" name="basePointsPerRound" class="input tabular" type="number" step="0.5" min="0" max="100" value="${season.basePointsPerRound}" required />
          </div>
          <div class="field">
            <label class="field-label" for="cfg-threshold">達標出賽率門檻 (%)</label>
            <input id="cfg-threshold" name="attendanceThresholdPct" class="input tabular" type="number" step="1" min="5" max="100" value="${Math.round(season.attendanceThreshold * 100)}" required />
          </div>
          <div class="field">
            <label class="field-label" for="cfg-hkd">番數 / 港幣除數（3 = 每 3 番 HKD 1）</label>
            <input id="cfg-hkd" name="hkdDivisor" class="input tabular" type="number" step="0.5" min="0.5" max="100" value="${season.hkdDivisor}" required />
          </div>
          <div class="field">
            <label class="field-label" for="cfg-top">頂尖聯賽區名額</label>
            <input id="cfg-top" name="topZoneCount" class="input tabular" type="number" min="1" max="12" value="${season.topZoneCount}" required />
          </div>
          <div class="field">
            <label class="field-label" for="cfg-rel">準備降班區名額</label>
            <input id="cfg-rel" name="relegationCount" class="input tabular" type="number" min="0" max="8" value="${season.relegationCount}" required />
          </div>
        </div>
        <button type="submit" class="btn btn-dark">儲存賽季參數</button>
      </form>
    </section>
  `;
}

function renderPublicGate() {
  const standaloneUrl = getStandaloneUrl();
  return `
    <div class="auth-gate-card">
      <div class="eyebrow">PRIVATE LEAGUE PORTAL</div>
      <h2 class="auth-gate-title">摸文風聯成員登入</h2>
      <p style="color: var(--text-secondary); margin: 0 0 20px;">
        本系統僅供摸文風聯成員查閱即時聯賽排名、記錄每圈番數及管理球隊名單。請使用已獲授權的 Google 帳戶登入。
      </p>
      ${state.authError ? `<div class="notice-banner is-error">${escapeHtml(state.authError)}</div>` : ''}
      <div style="display:flex; gap:12px; flex-wrap:wrap; align-items:center;">
        <button type="button" class="btn btn-primary" data-action="sign-in">以 Google 帳戶登入</button>
        ${
          state.showPopupFallback || isEmbeddedIframe()
            ? `<a class="btn btn-outline" href="${escapeHtml(standaloneUrl)}" target="_blank" rel="noopener noreferrer">Open in Browser to Sign In</a>`
            : ''
        }
      </div>
      <div class="formula-box" style="margin-bottom:0;">
        <strong>2027 賽季新計分機制：</strong>每出賽 1 圈實袋 <strong>+4 出勤底分</strong>；番數分設 <strong>45% 達標門檻</strong>（未達標正番按比例折讓，達標正番加乘、負番享常客護盾）。
      </div>
    </div>
  `;
}

function renderUnauthorizedCard() {
  const email = state.user?.email || '';
  return `
    <div class="auth-gate-card">
      <div class="eyebrow">ACCESS RESTRICTED</div>
      <h2 class="auth-gate-title">此帳戶尚未加入成員白名單</h2>
      <p style="color: var(--text-secondary); margin: 0 0 18px;">
        你目前以 <strong>${escapeHtml(email)}</strong> 登入，但此電郵尚未獲摸文風聯管理員授權。請將此電郵發給管理員加入白名單後重新整理頁面。
      </p>
      <div style="display:flex; gap:12px; flex-wrap:wrap;">
        <button type="button" class="btn btn-primary" data-action="copy-email" data-email="${escapeHtml(email)}">複製我的電郵</button>
        <button type="button" class="btn btn-outline" data-action="sign-out">切換帳戶</button>
      </div>
    </div>
  `;
}

function render() {
  const appEl = document.getElementById('app');
  if (!appEl) return;

  const season = getCurrentSeason();
  const seasonPlayers = getSeasonPlayers(season.id);
  const seasonRounds = getSeasonRounds(season.id);
  const standingsResult = computeStandings(seasonPlayers, seasonRounds, season);

  const isAuthorized = Boolean(state.user && state.isMember);

  const navTabs = isAuthorized
    ? [
        { id: 'standings', label: '聯賽排名榜' },
        { id: 'rounds', label: '入數記分' },
        { id: 'fan', label: '正式番表' },
        ...(state.isAdmin ? [{ id: 'admin', label: '成員與設定' }] : []),
      ]
    : [
        { id: 'standings', label: '成員登入' },
        { id: 'fan', label: '正式番表' },
      ];

  const currentTab = navTabs.some((t) => t.id === state.activeTab) ? state.activeTab : navTabs[0].id;

  let mainBodyHtml = '';
  if (!state.authReady || (state.user && !state.membershipChecked) || state.seeding) {
    mainBodyHtml = `
      <div class="auth-gate-card">
        <p style="margin:0; color: var(--text-secondary);">
          ${state.seeding ? '正在初始化 2027 賽季、2026 歷史紀錄及 136 項番表...' : '正在載入聯賽資料...'}
        </p>
      </div>
    `;
  } else if (currentTab === 'fan') {
    mainBodyHtml = renderFanView();
  } else if (!state.user) {
    mainBodyHtml = renderPublicGate();
  } else if (!state.isMember) {
    mainBodyHtml = renderUnauthorizedCard();
  } else if (currentTab === 'standings') {
    mainBodyHtml = renderStandingsView(season, standingsResult);
  } else if (currentTab === 'rounds') {
    mainBodyHtml = renderRoundsView(season);
  } else if (currentTab === 'admin' && state.isAdmin) {
    mainBodyHtml = renderAdminView(season);
  }

  appEl.innerHTML = `
    <header class="site-header">
      <div class="container header-inner">
        <button type="button" class="brand-mark" data-action="go-home">
          <span class="brand-wordmark">摸文風聯</span>
          <span class="brand-sub">MKVILLAGE</span>
        </button>
        <div class="header-actions">
          ${
            state.user
              ? `
                <span class="user-chip" title="${escapeHtml(state.user.email || '')}">${escapeHtml(state.user.displayName || state.user.email)}</span>
                <button type="button" class="btn btn-outline btn-sm" data-action="sign-out">登出</button>
              `
              : `<button type="button" class="btn btn-primary btn-sm" data-action="sign-in">成員登入</button>`
          }
        </div>
      </div>
      <nav class="nav-bar" aria-label="主導覽">
        <div class="container">
          <ul class="nav-list">
            ${navTabs
              .map(
                (t) => `
              <li>
                <button type="button" class="nav-tab ${currentTab === t.id ? 'is-active' : ''}" data-action="switch-tab" data-tab="${t.id}">
                  ${escapeHtml(t.label)}
                </button>
              </li>
            `
              )
              .join('')}
          </ul>
        </div>
      </nav>
    </header>

    <section class="hero-band">
      <div class="container">
        <div class="hero-top">
          <div>
            <p class="eyebrow">${isAuthorized ? `${escapeHtml(season.year)} SEASON · OFFICIAL LEDGER` : 'MKVILLAGE MAHJONG LEAGUE · 2027'}</p>
            <h1 class="hero-title">${isAuthorized ? escapeHtml(season.name) : '摸文風聯 2027 聯賽'}</h1>
            <p class="hero-subtitle">
              每圈出勤底分 +${season.basePointsPerRound} 分 · ${Math.round(season.attendanceThreshold * 100)}% 達標門檻折讓與常客護盾機制
            </p>
          </div>
          <div class="hero-cta-group">
            ${
              isAuthorized
                ? `
                  <button type="button" class="btn btn-primary" data-action="switch-tab" data-tab="rounds">記錄新圈數</button>
                  <button type="button" class="btn btn-outline-dark" data-action="switch-tab" data-tab="fan">查閱番表</button>
                `
                : `<button type="button" class="btn btn-primary" data-action="sign-in">以 Google 帳戶登入</button>`
            }
          </div>
        </div>

        <div class="kpi-rail">
          <div class="kpi-item">
            <div class="kpi-label">本季總圈數</div>
            <div class="kpi-value tabular">${isAuthorized ? standingsResult.totalRounds : '—'}</div>
            <div class="kpi-meta">${isAuthorized ? `平均出賽率 ${formatPct(standingsResult.meanAttendance)}` : '登入後顯示即時數據'}</div>
          </div>
          <div class="kpi-item">
            <div class="kpi-label">參賽人數</div>
            <div class="kpi-value tabular">${isAuthorized ? standingsResult.activeCount : '8'}</div>
            <div class="kpi-meta">支援隨時加入新血</div>
          </div>
          <div class="kpi-item">
            <div class="kpi-label">現任至尊雀王</div>
            <div class="kpi-value is-highlight">${isAuthorized && standingsResult.leader ? escapeHtml(standingsResult.leader.name) : '虛位以待'}</div>
            <div class="kpi-meta tabular">${isAuthorized && standingsResult.leader ? `${standingsResult.leader.totalScore.toFixed(2)} 分` : '2027 賽季開鑼'}</div>
          </div>
          <div class="kpi-item">
            <div class="kpi-label">單圈最高贏番</div>
            <div class="kpi-value tabular">${isAuthorized && standingsResult.bestSingleRound ? formatSigned(standingsResult.bestSingleRound.val) : '—'}</div>
            <div class="kpi-meta">${isAuthorized && standingsResult.bestSingleRound ? escapeHtml(standingsResult.bestSingleRound.name) : '尚待刷新紀錄'}</div>
          </div>
        </div>
      </div>
    </section>

    <main class="main-content">
      <div class="container">
        ${state.toast ? `<div class="notice-banner ${state.toast.type === 'error' ? 'is-error' : ''}" role="status">${escapeHtml(state.toast.text)}</div>` : ''}
        ${mainBodyHtml}
      </div>
    </main>

    <footer class="site-footer">
      <div class="container footer-inner">
        <span class="footer-brand">摸文風聯 · MKVILLAGE.COM</span>
        <span>© 2027 MKVillage Mahjong League. Private Members Only.</span>
      </div>
    </footer>
  `;

  bindEvents(season, standingsResult);
}

function bindEvents(season, standingsResult) {
  const appEl = document.getElementById('app');
  if (!appEl) return;

  appEl.onclick = async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'sign-in') {
      await triggerSignIn();
    } else if (action === 'sign-out') {
      await signOutUser();
    } else if (action === 'go-home') {
      state.activeTab = 'standings';
      render();
    } else if (action === 'switch-tab') {
      state.activeTab = btn.dataset.tab;
      render();
    } else if (action === 'switch-season') {
      state.activeSeasonId = btn.dataset.season;
      state.selectedRoundPlayers = [];
      state.roundInputs = {};
      state.roundFilterPlayer = 'ALL';
      state.expandedPlayers.clear();
      render();
    } else if (action === 'toggle-player') {
      const name = btn.dataset.player;
      if (state.expandedPlayers.has(name)) state.expandedPlayers.delete(name);
      else state.expandedPlayers.add(name);
      render();
    } else if (action === 'toggle-teams-panel') {
      state.showTeamsPanel = !state.showTeamsPanel;
      render();
    } else if (action === 'toggle-team-pool') {
      state.showTeamPool = !state.showTeamPool;
      render();
    } else if (action === 'toggle-round-player') {
      const name = btn.dataset.player;
      if (state.selectedRoundPlayers.includes(name)) {
        state.selectedRoundPlayers = state.selectedRoundPlayers.filter((n) => n !== name);
        delete state.roundInputs[name];
      } else {
        state.selectedRoundPlayers = [...state.selectedRoundPlayers, name];
      }
      render();
    } else if (action === 'auto-balance') {
      const emptyPlayer = state.selectedRoundPlayers.find(
        (n) => state.roundInputs[n] === '' || state.roundInputs[n] === undefined
      );
      if (emptyPlayer) {
        let sum = 0;
        for (const n of state.selectedRoundPlayers) {
          if (n !== emptyPlayer) sum += Number(state.roundInputs[n]) || 0;
        }
        state.roundInputs[emptyPlayer] = String(round2(-sum));
        render();
      }
    } else if (action === 'clear-round-form') {
      state.selectedRoundPlayers = [];
      state.roundInputs = {};
      state.roundNote = '';
      render();
    } else if (action === 'delete-round') {
      await handleDeleteRound(btn.dataset.roundId);
    } else if (action === 'select-fan-cat') {
      state.fanCategory = btn.dataset.cat;
      render();
    } else if (action === 'remove-invite') {
      await handleRemoveInvite(btn.dataset.emailId);
    } else if (action === 'export-excel') {
      const rules = state.fanRules.length > 0 ? state.fanRules : seedData.fanTable;
      exportSeasonExcel(season, standingsResult, getSeasonRounds(season.id), rules);
      showToast(`已匯出 MKV_MJ_${season.year}.xlsx！`);
    } else if (action === 'copy-email') {
      try {
        await navigator.clipboard.writeText(btn.dataset.email || '');
        showToast('已複製電郵地址！');
      } catch {
        showToast('請手動複製電郵地址。');
      }
    }
  };

  // Delegated input handlers (preserving cursor focus where needed)
  const fanSearch = document.getElementById('fan-search-input');
  if (fanSearch) {
    fanSearch.oninput = (e) => {
      state.fanSearch = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const refreshed = document.getElementById('fan-search-input');
      if (refreshed) {
        refreshed.focus();
        refreshed.setSelectionRange(pos, pos);
      }
    };
  }

  const roundDateEl = document.getElementById('round-date');
  if (roundDateEl) {
    roundDateEl.onchange = (e) => {
      state.roundDate = e.target.value;
    };
  }

  const roundNoteEl = document.getElementById('round-note');
  if (roundNoteEl) {
    roundNoteEl.oninput = (e) => {
      state.roundNote = e.target.value;
    };
  }

  appEl.querySelectorAll('[data-score-player]').forEach((input) => {
    input.oninput = (e) => {
      const pName = e.target.dataset.scorePlayer;
      state.roundInputs[pName] = e.target.value;
      const activeId = e.target.id;
      const pos = e.target.selectionStart;
      render();
      const nextEl = document.getElementById(activeId);
      if (nextEl) {
        nextEl.focus();
        if (typeof pos === 'number') {
          try {
            nextEl.setSelectionRange(pos, pos);
          } catch {
            // number inputs may not support selectionRange
          }
        }
      }
    };
  });

  appEl.querySelectorAll('[data-action="change-team"]').forEach((sel) => {
    sel.onchange = (e) => handleUpdatePlayerTeam(e.target.dataset.playerId, e.target.value);
  });

  const filterPlayerSel = appEl.querySelector('[data-action="filter-round-player"]');
  if (filterPlayerSel) {
    filterPlayerSel.onchange = (e) => {
      state.roundFilterPlayer = e.target.value;
      render();
    };
  }

  const newPlayerNameEl = document.getElementById('new-player-name');
  if (newPlayerNameEl) {
    newPlayerNameEl.oninput = (e) => {
      state.newPlayerName = e.target.value;
    };
  }
  const newPlayerTeamEl = document.getElementById('new-player-team');
  if (newPlayerTeamEl) {
    newPlayerTeamEl.onchange = (e) => {
      state.newPlayerTeam = e.target.value;
    };
  }

  const inviteEmailEl = document.getElementById('invite-email');
  if (inviteEmailEl) {
    inviteEmailEl.oninput = (e) => {
      state.inviteEmail = e.target.value;
    };
  }
  const inviteLabelEl = document.getElementById('invite-label');
  if (inviteLabelEl) {
    inviteLabelEl.oninput = (e) => {
      state.inviteLabel = e.target.value;
    };
  }

  const roundForm = document.getElementById('round-form');
  if (roundForm) roundForm.onsubmit = handleSubmitRound;

  const addPlayerForm = document.getElementById('add-player-form');
  if (addPlayerForm) addPlayerForm.onsubmit = handleAddPlayer;

  const inviteForm = document.getElementById('invite-form');
  if (inviteForm) inviteForm.onsubmit = handleAddInvite;

  const seasonConfigForm = document.getElementById('season-config-form');
  if (seasonConfigForm) seasonConfigForm.onsubmit = handleUpdateSeasonConfig;
}

// Normalize 127.0.0.1 -> localhost on initial load for Firebase Auth compatibility
if (window.location.hostname === '127.0.0.1') {
  const normalized = new URL(window.location.href);
  normalized.hostname = 'localhost';
  window.location.replace(normalized.toString());
} else {
  render();
  onAuthStateChanged(auth, handleAuthChange);
}
