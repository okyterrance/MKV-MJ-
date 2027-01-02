import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8')
);
const seedData = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'seed-data.json'), 'utf8')
);

const INITIAL_2027_PLAYERS = [
  { name: 'Bao', order: 1 },
  { name: 'Kwan', order: 2 },
  { name: 'Terrance', order: 3 },
  { name: 'John Choi', order: 4 },
  { name: 'Him', order: 5 },
  { name: 'Harry', order: 6 },
  { name: 'Jo9', order: 7 },
  { name: '青雲哥', order: 8 },
];

const DEFAULT_PIN = '2027';
const SESSION_COOKIE = 'mkv_session';
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days

// Initialize Firebase Admin SDK with named Enterprise Firestore database
const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

// Simple in-memory rate limiter for PIN attempts (10 failures / 10 min per IP)
const failedAttempts = new Map();
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 10;

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    return { allowed: true };
  }
  if (entry.count >= MAX_ATTEMPTS) {
    const retrySec = Math.ceil((RATE_WINDOW_MS - (now - entry.windowStart)) / 1000);
    return { allowed: false, retrySec };
  }
  return { allowed: true };
}

function recordFailedAttempt(ip) {
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    failedAttempts.set(ip, { count: 1, windowStart: now });
  } else {
    entry.count += 1;
  }
}

function clearFailedAttempts(ip) {
  failedAttempts.delete(ip);
}

function hashPin(pin, salt) {
  return crypto.scryptSync(pin, salt, 64).toString('hex');
}

function safeEqualHex(a, b) {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function signSessionToken(secret, pinVersion) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SEC;
  const payload = `${exp}.${pinVersion}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifySessionToken(token, secret, expectedPinVersion) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expStr, verStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  if (verStr !== String(expectedPinVersion)) return false;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${expStr}.${verStr}`)
    .digest('hex');
  return safeEqualHex(sig, expectedSig);
}

function setSessionCookie(req, res, token) {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    Boolean(process.env.K_SERVICE);
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    Boolean(process.env.K_SERVICE);
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

let cachedConfig = null;
let bootstrapPromise = null;

async function ensureBootstrapped() {
  if (bootstrapPromise) return bootstrapPromise;
  bootstrapPromise = (async () => {
    const cfgRef = db.collection('app_config').doc('access');
    const cfgSnap = await cfgRef.get();
    if (!cfgSnap.exists) {
      const pinSalt = crypto.randomBytes(16).toString('hex');
      const pinHash = hashPin(DEFAULT_PIN, pinSalt);
      const sessionSecret = crypto.randomBytes(32).toString('hex');
      const cfgData = {
        pinSalt,
        pinHash,
        sessionSecret,
        pinVersion: 1,
        updatedAt: FieldValue.serverTimestamp(),
      };
      await cfgRef.set(cfgData);
      cachedConfig = { pinSalt, pinHash, sessionSecret, pinVersion: 1 };
    } else {
      const d = cfgSnap.data();
      cachedConfig = {
        pinSalt: d.pinSalt,
        pinHash: d.pinHash,
        sessionSecret: d.sessionSecret,
        pinVersion: d.pinVersion || 1,
      };
    }

    // Seed seasons, players, 2026 history, and fan table if 2027 season missing
    const s2027 = await db.collection('seasons').doc('2027').get();
    if (!s2027.exists) {
      const ops = [];
      ops.push({
        ref: db.collection('seasons').doc('2027'),
        data: {
          id: '2027',
          name: 'MK Village 2027',
          year: 2027,
          basePointsPerRound: 4,
          attendanceThreshold: 0.45,
          hkdDivisor: 3,
          isArchived: false,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
      ops.push({
        ref: db.collection('seasons').doc('2026'),
        data: {
          id: '2026',
          name: 'MK Village 2026',
          year: 2026,
          basePointsPerRound: 4,
          attendanceThreshold: 0.45,
          hkdDivisor: 3,
          isArchived: true,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
      });

      for (const p of INITIAL_2027_PLAYERS) {
        ops.push({
          ref: db.collection('players').doc(`2027_${p.order}_${encodeURIComponent(p.name)}`),
          data: {
            seasonId: '2027',
            name: p.name,
            active: true,
            order: p.order,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
        });
      }

      seedData.players2026.forEach((name, idx) => {
        ops.push({
          ref: db.collection('players').doc(`2026_${idx + 1}_${encodeURIComponent(name)}`),
          data: {
            seasonId: '2026',
            name,
            active: true,
            order: idx + 1,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
        });
      });

      for (const r of seedData.rounds2026) {
        ops.push({
          ref: db.collection('rounds').doc(`2026_r_${String(r.roundIndex).padStart(3, '0')}`),
          data: {
            seasonId: '2026',
            date: r.date,
            roundNumber: r.roundIndex,
            scores: r.scores,
            handStats: {},
            note: '',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
        });
      }

      for (const f of seedData.fanTable) {
        ops.push({
          ref: db.collection('fan_rules').doc(f.id),
          data: {
            order: f.order,
            category: f.category,
            name: f.name,
            fan: String(f.fan),
            unit: f.unit || '番',
            remarks: f.remarks || '',
            updatedAt: FieldValue.serverTimestamp(),
          },
        });
      }

      for (let i = 0; i < ops.length; i += 400) {
        const batch = db.batch();
        for (const item of ops.slice(i, i + 400)) {
          batch.set(item.ref, item.data, { merge: true });
        }
        await batch.commit();
      }
    }
    return cachedConfig;
  })().catch((err) => {
    bootstrapPromise = null;
    throw err;
  });
  return bootstrapPromise;
}

async function getAccessConfig(forceRefresh = false) {
  if (!cachedConfig || forceRefresh) {
    await ensureBootstrapped();
    if (forceRefresh) {
      const snap = await db.collection('app_config').doc('access').get();
      if (snap.exists) {
        const d = snap.data();
        cachedConfig = {
          pinSalt: d.pinSalt,
          pinHash: d.pinHash,
          sessionSecret: d.sessionSecret,
          pinVersion: d.pinVersion || 1,
        };
      }
    }
  }
  return cachedConfig;
}

async function requirePinAuth(req, res, next) {
  try {
    const cfg = await getAccessConfig();
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (verifySessionToken(token, cfg.sessionSecret, cfg.pinVersion)) {
      return next();
    }
    // Re-check Firestore in case another instance updated pinVersion
    const freshCfg = await getAccessConfig(true);
    if (verifySessionToken(token, freshCfg.sessionSecret, freshCfg.pinVersion)) {
      return next();
    }
    return res.status(401).json({ error: 'UNAUTHORIZED' });
  } catch (err) {
    console.error('Auth middleware error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR' });
  }
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

const INITIAL_LOL_PLAYERS = [
  { riotId: 'backstreetnecgaz#後街礫架', order: 1 },
];

let cachedLolConfig = null;
let lolBootstrapPromise = null;

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

async function ensureLolBootstrapped() {
  if (lolBootstrapPromise) return lolBootstrapPromise;
  lolBootstrapPromise = (async () => {
    const cfgRef = db.collection('lol_config').doc('main');
    const cfgSnap = await cfgRef.get();
    let alreadyPurged = false;
    if (!cfgSnap.exists) {
      const syncToken = crypto.randomBytes(24).toString('hex');
      const cfgData = {
        minGamesThreshold: 5,
        syncToken,
        lastSyncAt: '',
        lastSyncSummary: '',
        purgedPre2027: true,
        updatedAt: FieldValue.serverTimestamp(),
      };
      await cfgRef.set(cfgData);
      alreadyPurged = true;
      cachedLolConfig = {
        minGamesThreshold: 5,
        syncToken,
        lastSyncAt: '',
        lastSyncSummary: '',
      };
    } else {
      const d = cfgSnap.data();
      alreadyPurged = Boolean(d.purgedPre2027);
      let syncToken = String(d.syncToken || '').trim();
      if (!syncToken) {
        syncToken = crypto.randomBytes(24).toString('hex');
        await cfgRef.update({ syncToken, updatedAt: FieldValue.serverTimestamp() });
      }
      cachedLolConfig = {
        minGamesThreshold: Math.max(1, Math.min(100, Math.floor(Number(d.minGamesThreshold ?? 5)))),
        syncToken,
        lastSyncAt: String(d.lastSyncAt || ''),
        lastSyncSummary: String(d.lastSyncSummary || ''),
      };
    }

    const playersSnap = await db.collection('lol_players').limit(1).get();
    if (playersSnap.empty) {
      for (const p of INITIAL_LOL_PLAYERS) {
        await db.collection('lol_players').add({
          riotId: p.riotId,
          puuid: '',
          active: true,
          order: p.order,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }

    // One-time purge of any pre-2027 LoL matches (never re-scans once marked done)
    if (!alreadyPurged) {
      const oldMatchesSnap = await db.collection('lol_matches').where('date', '<', '2027-01-01').get();
      if (!oldMatchesSnap.empty) {
        const docs = oldMatchesSnap.docs;
        for (let i = 0; i < docs.length; i += 400) {
          const batch = db.batch();
          for (const doc of docs.slice(i, i + 400)) {
            batch.delete(doc.ref);
          }
          await batch.commit();
        }
        console.log(`Purged ${docs.length} pre-2027 LoL match documents.`);
      }
      await cfgRef.update({ purgedPre2027: true, updatedAt: FieldValue.serverTimestamp() });
    }

    return cachedLolConfig;
  })().catch((err) => {
    lolBootstrapPromise = null;
    throw err;
  });
  return lolBootstrapPromise;
}

async function getLolConfig(forceRefresh = false) {
  if (!cachedLolConfig || forceRefresh) {
    await ensureLolBootstrapped();
    if (forceRefresh) {
      const snap = await db.collection('lol_config').doc('main').get();
      if (snap.exists) {
        const d = snap.data();
        cachedLolConfig = {
          minGamesThreshold: Math.max(1, Math.min(100, Math.floor(Number(d.minGamesThreshold ?? 5)))),
          syncToken: String(d.syncToken || ''),
          lastSyncAt: String(d.lastSyncAt || ''),
          lastSyncSummary: String(d.lastSyncSummary || ''),
        };
      }
    }
  }
  return cachedLolConfig;
}

async function requirePinOrSyncAuth(req, res, next) {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const candidate = authHeader.slice(7).trim();
    if (candidate) {
      try {
        const cfg = await getLolConfig();
        if (cfg.syncToken && safeEqualHex(sha256Hex(candidate), sha256Hex(cfg.syncToken))) {
          return next();
        }
        const freshCfg = await getLolConfig(true);
        if (freshCfg.syncToken && safeEqualHex(sha256Hex(candidate), sha256Hex(freshCfg.syncToken))) {
          return next();
        }
        return res.status(401).json({ error: 'INVALID_SYNC_TOKEN', message: 'Sync Token 無效，請重新下載同步檔。' });
      } catch (err) {
        console.error('Sync auth error:', err);
        return res.status(500).json({ error: 'SERVER_ERROR' });
      }
    }
  }
  return requirePinAuth(req, res, next);
}

function detectTransmuteMeta(name, rawIsTransmute, rawType) {
  const n = String(name || '');
  const lower = n.toLowerCase();
  const isTransmute =
    Boolean(rawIsTransmute) || n.includes('質變') || n.includes('质变') || lower.includes('transmute');
  if (!isTransmute) return { isTransmute: false, transmuteType: '' };
  const allowed = new Set(['prismatic', 'chaos', 'gold', 'silver', 'other']);
  if (allowed.has(String(rawType || ''))) {
    return { isTransmute: true, transmuteType: String(rawType) };
  }
  if (n.includes('稜鏡') || n.includes('棱镜') || lower.includes('prismatic')) {
    return { isTransmute: true, transmuteType: 'prismatic' };
  }
  if (n.includes('大混亂') || n.includes('混沌') || lower.includes('chaos')) {
    return { isTransmute: true, transmuteType: 'chaos' };
  }
  if (n.includes('金') || lower.includes('gold')) {
    return { isTransmute: true, transmuteType: 'gold' };
  }
  if (n.includes('銀') || lower.includes('silver')) {
    return { isTransmute: true, transmuteType: 'silver' };
  }
  return { isTransmute: true, transmuteType: 'other' };
}

function sanitizeLolMatch(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const gameId = String(raw.gameId ?? '').trim();
  if (!/^\d{1,30}$/.test(gameId)) return null;

  const gameCreation = Math.max(0, Math.floor(Number(raw.gameCreation) || 0));
  const date = String(raw.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '2027-01-01') return null;
  const dateTime = String(raw.dateTime || `${date} 00:00`).trim().slice(0, 20);
  const year = /^\d{4}$/.test(String(raw.year || '')) ? String(raw.year) : date.slice(0, 4);
  if (year < '2027') return null;
  const durationSec = Math.max(0, Math.min(86400, Math.floor(Number(raw.durationSec) || 0)));
  const queueId = Math.max(0, Math.floor(Number(raw.queueId) || 2400));
  const gameMode = String(raw.gameMode || 'KIWI').trim().slice(0, 30);

  const rawParticipants = Array.isArray(raw.participants) ? raw.participants.slice(0, 12) : [];
  if (rawParticipants.length === 0) return null;

  const participants = rawParticipants.map((p) => {
    const items = Array.isArray(p?.items)
      ? p.items
          .slice(0, 6)
          .map((it) => ({
            id: Math.max(0, Math.floor(Number(it?.id) || 0)),
            name: String(it?.name || '').trim().slice(0, 60),
            ...(it?.isSupport ? { isSupport: true } : {}),
          }))
          .filter((it) => it.id > 0)
      : [];

    const augments = Array.isArray(p?.augments)
      ? p.augments
          .slice(0, 6)
          .map((aug) => {
            const name = String(aug?.name || '').trim().slice(0, 80);
            const rarityRaw = String(aug?.rarity || 'silver').toLowerCase();
            const rarity = ['silver', 'gold', 'prismatic'].includes(rarityRaw) ? rarityRaw : 'silver';
            const tm = detectTransmuteMeta(name, aug?.isTransmute, aug?.transmuteType);
            return {
              id: Math.max(0, Math.floor(Number(aug?.id) || 0)),
              name: name || `增幅 #${Math.floor(Number(aug?.id) || 0)}`,
              rarity,
              isTransmute: tm.isTransmute,
              transmuteType: tm.transmuteType,
            };
          })
          .filter((aug) => aug.id > 0)
      : [];

    const dmg = Math.max(0, Math.min(10000000, Math.floor(Number(p?.damageToChampions) || 0)));
    const rawShare = Number(p?.damageShare);
    const damageShare =
      Number.isFinite(rawShare) && rawShare >= 0 && rawShare <= 1
        ? Math.round(rawShare * 10000) / 10000
        : 0;

    return {
      puuid: String(p?.puuid || '').trim().slice(0, 128),
      riotId: String(p?.riotId || '?').trim().slice(0, 80),
      teamId: Number(p?.teamId) === 200 ? 200 : 100,
      win: Boolean(p?.win),
      championId: Math.max(0, Math.floor(Number(p?.championId) || 0)),
      championName: String(p?.championName || '?').trim().slice(0, 40),
      kills: Math.max(0, Math.min(500, Math.floor(Number(p?.kills) || 0))),
      deaths: Math.max(0, Math.min(500, Math.floor(Number(p?.deaths) || 0))),
      assists: Math.max(0, Math.min(500, Math.floor(Number(p?.assists) || 0))),
      damageToChampions: dmg,
      damageShare,
      damageTaken: Math.max(0, Math.min(10000000, Math.floor(Number(p?.damageTaken) || 0))),
      items,
      augments,
    };
  });

  return {
    gameId,
    gameCreation,
    date,
    dateTime,
    year,
    durationSec,
    queueId,
    gameMode,
    participants,
  };
}

function getRequestOrigin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'mkvillage.com')
    .split(',')[0]
    .trim();
  const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
  const proto = isLocal ? 'http' : 'https';
  return `${proto}://${host}`;
}

function sanitizeHandStats(rawStats, allowedPlayers) {
  const clean = {};
  if (!rawStats || typeof rawStats !== 'object') return clean;
  for (const playerName of allowedPlayers) {
    const st = rawStats[playerName];
    if (!st || typeof st !== 'object') continue;
    const wins = Math.max(0, Math.min(200, Math.floor(Number(st.wins) || 0)));
    const selfDraw = Math.max(0, Math.min(200, Math.floor(Number(st.selfDraw) || 0)));
    const dealIn = Math.max(0, Math.min(200, Math.floor(Number(st.dealIn) || 0)));
    const special = Math.max(0, Math.min(200, Math.floor(Number(st.special) || 0)));
    if (wins || selfDraw || dealIn || special) {
      clean[playerName] = { wins, selfDraw, dealIn, special };
    }
  }
  return clean;
}

const app = express();
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
const distDir = path.join(__dirname, 'dist');

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use('/api/lol/sync', express.json({ limit: '4mb' }));
app.use(express.json({ limit: '64kb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'mk-village' });
});

// Check session status
app.get('/api/auth/status', async (req, res) => {
  try {
    const cfg = await getAccessConfig();
    const cookies = parseCookies(req);
    const ok = verifySessionToken(cookies[SESSION_COOKIE], cfg.sessionSecret, cfg.pinVersion);
    res.json({ authenticated: ok });
  } catch (err) {
    console.error('Auth status error:', err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: err.message });
  }
});

// Verify 4-digit PIN
app.post('/api/auth/verify-pin', async (req, res) => {
  const ip = getClientIp(req);
  const limit = checkRateLimit(ip);
  if (!limit.allowed) {
    return res.status(429).json({
      error: 'TOO_MANY_ATTEMPTS',
      message: `嘗試次數過多，請於 ${limit.retrySec} 秒後再試。`,
    });
  }

  const pin = String(req.body?.pin ?? '').trim();
  if (!/^\d{4}$/.test(pin)) {
    return res.status(400).json({ error: 'INVALID_PIN_FORMAT', message: '請輸入 4 位數字 PIN。' });
  }

  try {
    const cfg = await getAccessConfig(true);
    const candidateHash = hashPin(pin, cfg.pinSalt);
    if (!safeEqualHex(candidateHash, cfg.pinHash)) {
      recordFailedAttempt(ip);
      return res.status(401).json({ error: 'WRONG_PIN', message: 'PIN 碼不正確。' });
    }
    clearFailedAttempts(ip);
    const token = signSessionToken(cfg.sessionSecret, cfg.pinVersion);
    setSessionCookie(req, res, token);
    return res.json({ authenticated: true });
  } catch (err) {
    console.error('Verify PIN error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: '伺服器暫時未能驗證，請重試。' });
  }
});

// Lock / Logout
app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ authenticated: false });
});

// Change 4-digit PIN (authenticated)
app.post('/api/auth/change-pin', requirePinAuth, async (req, res) => {
  const currentPin = String(req.body?.currentPin ?? '').trim();
  const newPin = String(req.body?.newPin ?? '').trim();
  if (!/^\d{4}$/.test(currentPin) || !/^\d{4}$/.test(newPin)) {
    return res.status(400).json({ error: 'INVALID_PIN', message: 'PIN 碼必須為 4 位數字。' });
  }

  try {
    const cfg = await getAccessConfig(true);
    if (!safeEqualHex(hashPin(currentPin, cfg.pinSalt), cfg.pinHash)) {
      return res.status(401).json({ error: 'WRONG_PIN', message: '目前 PIN 碼不正確。' });
    }
    const newSalt = crypto.randomBytes(16).toString('hex');
    const newHash = hashPin(newPin, newSalt);
    const nextVersion = (cfg.pinVersion || 1) + 1;

    await db.collection('app_config').doc('access').update({
      pinSalt: newSalt,
      pinHash: newHash,
      pinVersion: nextVersion,
      updatedAt: FieldValue.serverTimestamp(),
    });
    cachedConfig = {
      ...cfg,
      pinSalt: newSalt,
      pinHash: newHash,
      pinVersion: nextVersion,
    };
    const token = signSessionToken(cachedConfig.sessionSecret, nextVersion);
    setSessionCookie(req, res, token);
    return res.json({ ok: true });
  } catch (err) {
    console.error('Change PIN error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

let cachedMjData = null;
let mjLoadPromise = null;

async function loadMjDataCached() {
  if (cachedMjData) return cachedMjData;
  if (mjLoadPromise) return mjLoadPromise;

  mjLoadPromise = (async () => {
    await ensureBootstrapped();
    const [seasonsSnap, playersSnap, roundsSnap, fanSnap] = await Promise.all([
      db.collection('seasons').get(),
      db.collection('players').get(),
      db.collection('rounds').get(),
      db.collection('fan_rules').get(),
    ]);

    const seasons = seasonsSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: data.name || `MK Village ${d.id}`,
          year: Number(data.year) || Number(d.id) || 2027,
          basePointsPerRound: Number(data.basePointsPerRound ?? 4),
          attendanceThreshold: Number(data.attendanceThreshold ?? 0.45),
          hkdDivisor: Number(data.hkdDivisor ?? 3),
          isArchived: Boolean(data.isArchived),
        };
      })
      .sort((a, b) => b.year - a.year);

    const players = playersSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        seasonId: data.seasonId,
        name: data.name,
        active: data.active !== false,
        order: Number(data.order ?? 999),
      };
    });

    const rounds = roundsSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        seasonId: data.seasonId,
        date: data.date,
        roundNumber: Number(data.roundNumber ?? 0),
        scores: data.scores || {},
        handStats: data.handStats || {},
        note: data.note || '',
      };
    });

    const fanRules = fanSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          order: Number(data.order ?? 0),
          category: data.category || '',
          name: data.name || '',
          fan: String(data.fan ?? ''),
          unit: data.unit || '番',
          remarks: data.remarks || '',
        };
      })
      .sort((a, b) => a.order - b.order);

    cachedMjData = { seasons, players, rounds, fanRules };
    return cachedMjData;
  })().finally(() => {
    mjLoadPromise = null;
  });

  return mjLoadPromise;
}

// Load full league state (authenticated — served from in-memory cache after first read)
app.get('/api/data', requirePinAuth, async (_req, res) => {
  try {
    const data = await loadMjDataCached();
    res.json(data);
  } catch (err) {
    console.error('Load data error:', err);
    res.status(500).json({ error: 'LOAD_FAILED', message: '無法載入資料。' });
  }
});

// Add a new player to a season
app.post('/api/players', requirePinAuth, async (req, res) => {
  const seasonId = String(req.body?.seasonId ?? '2027').trim();
  const name = String(req.body?.name ?? '').trim().slice(0, 50);
  if (!/^[0-9]{4}(-[a-z0-9]+)?$/.test(seasonId)) {
    return res.status(400).json({ error: 'INVALID_SEASON' });
  }
  if (!name) {
    return res.status(400).json({ error: 'INVALID_NAME', message: '請輸入玩家名稱。' });
  }

  try {
    const mj = await loadMjDataCached();
    const existing = mj.players.filter((p) => p.seasonId === seasonId);
    if (existing.some((p) => String(p.name).toLowerCase() === name.toLowerCase())) {
      return res.status(409).json({ error: 'DUPLICATE_PLAYER', message: `「${name}」已在名單中。` });
    }
    const nextOrder = existing.reduce((m, p) => Math.max(m, Number(p.order) || 0), 0) + 1;
    const ref = await db.collection('players').add({
      seasonId,
      name,
      active: true,
      order: nextOrder,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    const created = { id: ref.id, seasonId, name, active: true, order: nextOrder };
    mj.players.push(created);
    res.status(201).json(created);
  } catch (err) {
    console.error('Add player error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Delete a player (only if 0 rounds played in that season)
app.delete('/api/players/:id', requirePinAuth, async (req, res) => {
  try {
    const mj = await loadMjDataCached();
    const player = mj.players.find((p) => p.id === req.params.id);
    if (!player) return res.status(404).json({ error: 'NOT_FOUND' });

    const hasRounds = mj.rounds.some(
      (r) => r.seasonId === player.seasonId && Object.prototype.hasOwnProperty.call(r.scores || {}, player.name)
    );
    if (hasRounds) {
      return res.status(400).json({ error: 'HAS_ROUNDS', message: '已有出賽紀錄的玩家不可刪除。' });
    }
    await db.collection('players').doc(req.params.id).delete();
    mj.players = mj.players.filter((p) => p.id !== req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete player error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Log a new mahjong round (direct fan input + optional hand stats)
app.post('/api/rounds', requirePinAuth, async (req, res) => {
  const seasonId = String(req.body?.seasonId ?? '2027').trim();
  const date = String(req.body?.date ?? '').trim();
  const note = String(req.body?.note ?? '').trim().slice(0, 200);
  const rawScores = req.body?.scores;
  const rawHandStats = req.body?.handStats;

  if (!/^[0-9]{4}(-[a-z0-9]+)?$/.test(seasonId)) {
    return res.status(400).json({ error: 'INVALID_SEASON' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'INVALID_DATE', message: '日期格式不正確。' });
  }
  if (!rawScores || typeof rawScores !== 'object') {
    return res.status(400).json({ error: 'INVALID_SCORES' });
  }

  const entries = Object.entries(rawScores);
  if (entries.length < 2 || entries.length > 12) {
    return res.status(400).json({ error: 'INVALID_PLAYER_COUNT', message: '請至少選擇 2 位玩家。' });
  }

  const scores = {};
  let sum = 0;
  for (const [k, v] of entries) {
    const cleanName = String(k).trim().slice(0, 50);
    const num = Number(v);
    if (!cleanName || !Number.isFinite(num) || num < -100000 || num > 100000) {
      return res.status(400).json({ error: 'INVALID_FAN_VALUE', message: `「${cleanName}」的番數無效。` });
    }
    scores[cleanName] = round2(num);
    sum += scores[cleanName];
  }

  if (Math.abs(round2(sum)) > 0.01) {
    return res.status(400).json({
      error: 'NOT_ZERO_SUM',
      message: `各家番數總和必須為 0（目前差額：${round2(sum)}）。`,
    });
  }

  const handStats = sanitizeHandStats(rawHandStats, Object.keys(scores));

  try {
    const mj = await loadMjDataCached();
    const nextNum =
      mj.rounds
        .filter((r) => r.seasonId === seasonId)
        .reduce((max, r) => Math.max(max, Number(r.roundNumber) || 0), 0) + 1;

    const ref = await db.collection('rounds').add({
      seasonId,
      date,
      roundNumber: nextNum,
      scores,
      handStats,
      note,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    const created = { id: ref.id, seasonId, date, roundNumber: nextNum, scores, handStats, note };
    mj.rounds.push(created);
    res.status(201).json(created);
  } catch (err) {
    console.error('Create round error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Delete a round
app.delete('/api/rounds/:id', requirePinAuth, async (req, res) => {
  try {
    const mj = await loadMjDataCached();
    const exists = mj.rounds.some((r) => r.id === req.params.id);
    if (!exists) return res.status(404).json({ error: 'NOT_FOUND' });
    await db.collection('rounds').doc(req.params.id).delete();
    mj.rounds = mj.rounds.filter((r) => r.id !== req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete round error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Update season scoring parameters
app.patch('/api/seasons/:id', requirePinAuth, async (req, res) => {
  const seasonId = req.params.id;
  const basePointsPerRound = Number(req.body?.basePointsPerRound);
  const attendanceThreshold = Number(req.body?.attendanceThreshold);
  const hkdDivisor = Number(req.body?.hkdDivisor);

  if (
    !Number.isFinite(basePointsPerRound) ||
    basePointsPerRound < 0 ||
    basePointsPerRound > 100 ||
    !Number.isFinite(attendanceThreshold) ||
    attendanceThreshold < 0.05 ||
    attendanceThreshold > 1 ||
    !Number.isFinite(hkdDivisor) ||
    hkdDivisor < 0.1 ||
    hkdDivisor > 100
  ) {
    return res.status(400).json({ error: 'INVALID_PARAMS', message: '計分參數超出有效範圍。' });
  }

  try {
    const mj = await loadMjDataCached();
    const target = mj.seasons.find((s) => s.id === seasonId);
    if (!target) return res.status(404).json({ error: 'NOT_FOUND' });
    const patch = {
      basePointsPerRound: round2(basePointsPerRound),
      attendanceThreshold: round2(attendanceThreshold),
      hkdDivisor: round2(hkdDivisor),
    };
    await db.collection('seasons').doc(seasonId).update({
      ...patch,
      updatedAt: FieldValue.serverTimestamp(),
    });
    Object.assign(target, patch);
    res.json({ id: seasonId, ...patch });
  } catch (err) {
    console.error('Update season error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// ============================================================================
// League of Legends (ARAM: Mayhem / KIWI) API
// ============================================================================
const CDRAGON_BASE = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/';
let cachedLolAssets = null;
let cachedLolAssetsAt = 0;
let lolAssetsPromise = null;
const LOL_ASSETS_TTL_MS = 12 * 60 * 60 * 1000;

function toCdragonUrl(rawPath) {
  const p = String(rawPath || '').trim();
  if (!p) return '';
  const rel = p.replace(/^\/lol-game-data\/assets\//i, '').replace(/^\/+/, '').toLowerCase();
  return rel ? `${CDRAGON_BASE}${rel}` : '';
}

async function getLolAssetIcons() {
  const now = Date.now();
  if (cachedLolAssets && now - cachedLolAssetsAt < LOL_ASSETS_TTL_MS) {
    return cachedLolAssets;
  }
  if (lolAssetsPromise) return lolAssetsPromise;

  lolAssetsPromise = (async () => {
    const items = {};
    const augments = {};
    const fetchJson = async (url) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: { 'User-Agent': 'MKV-LoL-Assets/1.0' },
        });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const [itemsData, augsData] = await Promise.all([
      fetchJson(`${CDRAGON_BASE}v1/items.json`),
      fetchJson(`${CDRAGON_BASE}v1/cherry-augments.json`),
    ]);

    if (Array.isArray(itemsData)) {
      for (const it of itemsData) {
        const id = Math.floor(Number(it?.id) || 0);
        const url = toCdragonUrl(it?.iconPath);
        if (id > 0 && url) items[String(id)] = url;
      }
    }

    if (Array.isArray(augsData)) {
      for (const aug of augsData) {
        const id = Math.floor(Number(aug?.id) || 0);
        const url = toCdragonUrl(aug?.augmentSmallIconPath || aug?.augmentLargeIconPath);
        if (id > 0 && url) augments[String(id)] = url;
      }
    }

    if (Object.keys(items).length > 0 || Object.keys(augments).length > 0) {
      cachedLolAssets = { items, augments };
      cachedLolAssetsAt = Date.now();
    }
    return cachedLolAssets || { items, augments };
  })().finally(() => {
    lolAssetsPromise = null;
  });

  return lolAssetsPromise;
}

let cachedLolData = null;
let lolDataLoadPromise = null;

async function loadLolDataCached() {
  if (cachedLolData) return cachedLolData;
  if (lolDataLoadPromise) return lolDataLoadPromise;

  lolDataLoadPromise = (async () => {
    await ensureLolBootstrapped();
    const [playersSnap, matchesSnap] = await Promise.all([
      db.collection('lol_players').get(),
      db.collection('lol_matches').get(),
    ]);

    const players = playersSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          riotId: String(data.riotId || ''),
          puuid: String(data.puuid || ''),
          active: data.active !== false,
          order: Number(data.order ?? 999),
        };
      })
      .sort((a, b) => a.order - b.order);

    const matches = matchesSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          gameId: String(data.gameId || d.id),
          gameCreation: Number(data.gameCreation || 0),
          date: String(data.date || ''),
          dateTime: String(data.dateTime || data.date || ''),
          year: String(data.year || (data.date ? data.date.slice(0, 4) : '')),
          durationSec: Number(data.durationSec || 0),
          queueId: Number(data.queueId || 2400),
          gameMode: String(data.gameMode || 'KIWI'),
          participants: Array.isArray(data.participants) ? data.participants : [],
        };
      })
      .filter((m) => m.date >= '2027-01-01')
      .sort((a, b) => b.gameCreation - a.gameCreation);

    const matchIds = new Set(matches.map((m) => m.gameId));
    cachedLolData = { players, matches, matchIds };
    return cachedLolData;
  })().finally(() => {
    lolDataLoadPromise = null;
  });

  return lolDataLoadPromise;
}

app.get('/api/lol/data', requirePinAuth, async (_req, res) => {
  try {
    const [config, lol, allAssets] = await Promise.all([
      getLolConfig(false),
      loadLolDataCached(),
      getLolAssetIcons().catch(() => ({ items: {}, augments: {} })),
    ]);

    // Send only icon URLs actually referenced by returned matches to keep payload compact
    const usedItems = {};
    const usedAugments = {};
    for (const m of lol.matches) {
      for (const p of m.participants) {
        for (const it of p.items || []) {
          const k = String(it.id || '');
          const baseK = String(Math.floor(Number(it.id) || 0) % 10000);
          const url = allAssets.items[k] || allAssets.items[baseK];
          if (k && url) usedItems[k] = url;
        }
        for (const aug of p.augments || []) {
          const k = String(aug.id || '');
          const url = allAssets.augments[k];
          if (k && url) usedAugments[k] = url;
        }
      }
    }

    res.json({
      config,
      players: lol.players,
      matches: lol.matches,
      assets: { items: usedItems, augments: usedAugments },
    });
  } catch (err) {
    console.error('Load LoL data error:', err);
    res.status(500).json({ error: 'LOAD_FAILED', message: '無法載入英雄聯盟資料。' });
  }
});

app.post('/api/lol/players', requirePinAuth, async (req, res) => {
  const riotId = String(req.body?.riotId ?? '')
    .trim()
    .replace(/\s*#\s*/g, '#')
    .slice(0, 80);
  if (!riotId || !riotId.includes('#')) {
    return res.status(400).json({ error: 'INVALID_RIOT_ID', message: '請輸入完整 Riot ID（例：名稱#TAG）。' });
  }

  try {
    const lol = await loadLolDataCached();
    const targetKey = riotId.toLowerCase();
    if (lol.players.some((p) => String(p.riotId || '').trim().replace(/\s*#\s*/g, '#').toLowerCase() === targetKey)) {
      return res.status(409).json({ error: 'DUPLICATE_PLAYER', message: `「${riotId}」已在追蹤名單中。` });
    }

    // Automatically resolve PUUID from already-synced cached matches (0 Firestore reads)
    let resolvedPuuid = '';
    for (const m of lol.matches) {
      for (const part of m.participants || []) {
        const pKey = String(part?.riotId || '').trim().replace(/\s*#\s*/g, '#').toLowerCase();
        if (pKey === targetKey && part?.puuid) {
          resolvedPuuid = String(part.puuid).trim();
          break;
        }
      }
      if (resolvedPuuid) break;
    }

    const nextOrder = lol.players.reduce((m, p) => Math.max(m, Number(p.order) || 0), 0) + 1;
    const ref = await db.collection('lol_players').add({
      riotId,
      puuid: resolvedPuuid,
      active: true,
      order: nextOrder,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    const created = { id: ref.id, riotId, puuid: resolvedPuuid, active: true, order: nextOrder };
    lol.players.push(created);
    lol.players.sort((a, b) => a.order - b.order);
    res.status(201).json(created);
  } catch (err) {
    console.error('Add LoL player error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

app.delete('/api/lol/players/:id', requirePinAuth, async (req, res) => {
  try {
    const lol = await loadLolDataCached();
    const exists = lol.players.some((p) => p.id === req.params.id);
    if (!exists) return res.status(404).json({ error: 'NOT_FOUND' });
    await db.collection('lol_players').doc(req.params.id).delete();
    lol.players = lol.players.filter((p) => p.id !== req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete LoL player error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

app.patch('/api/lol/config', requirePinAuth, async (req, res) => {
  const minGamesThreshold = Math.floor(Number(req.body?.minGamesThreshold));
  if (!Number.isFinite(minGamesThreshold) || minGamesThreshold < 1 || minGamesThreshold > 100) {
    return res.status(400).json({ error: 'INVALID_PARAMS', message: '場數門檻須為 1 至 100 之間。' });
  }
  try {
    const cfg = await getLolConfig(false);
    await db.collection('lol_config').doc('main').update({
      minGamesThreshold,
      updatedAt: FieldValue.serverTimestamp(),
    });
    cachedLolConfig = { ...cfg, minGamesThreshold };
    res.json({ minGamesThreshold });
  } catch (err) {
    console.error('Update LoL config error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

app.post('/api/lol/config/rotate-token', requirePinAuth, async (_req, res) => {
  try {
    const cfg = await getLolConfig(false);
    const syncToken = crypto.randomBytes(24).toString('hex');
    await db.collection('lol_config').doc('main').update({
      syncToken,
      updatedAt: FieldValue.serverTimestamp(),
    });
    cachedLolConfig = { ...cfg, syncToken };
    res.json({ syncToken });
  } catch (err) {
    console.error('Rotate LoL token error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

app.delete('/api/lol/matches/:gameId', requirePinAuth, async (req, res) => {
  const gameId = String(req.params.gameId || '').trim();
  if (!/^\d{1,30}$/.test(gameId)) return res.status(400).json({ error: 'INVALID_GAME_ID' });
  try {
    const lol = await loadLolDataCached();
    if (!lol.matchIds.has(gameId)) return res.status(404).json({ error: 'NOT_FOUND' });
    await db.collection('lol_matches').doc(gameId).delete();
    lol.matchIds.delete(gameId);
    lol.matches = lol.matches.filter((m) => m.gameId !== gameId);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete LoL match error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Mac LCU Sync: served from in-memory cache (0 Firestore reads after cold start)
app.get('/api/lol/sync/roster', requirePinOrSyncAuth, async (_req, res) => {
  try {
    const lol = await loadLolDataCached();
    const players = lol.players.filter((p) => p.active);
    const existingGameIds = Array.from(lol.matchIds);
    res.json({ players, existingGameIds });
  } catch (err) {
    console.error('LoL sync roster error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Mac LCU Sync: ingest deduplicated ARAM: Mayhem matches + resolved PUUIDs (0 reads, 0 idle writes)
app.post('/api/lol/sync', requirePinOrSyncAuth, async (req, res) => {
  const resolvedPlayers = Array.isArray(req.body?.resolvedPlayers) ? req.body.resolvedPlayers.slice(0, 50) : [];
  const rawMatches = Array.isArray(req.body?.matches) ? req.body.matches.slice(0, 100) : [];

  try {
    const [cfg, lol] = await Promise.all([getLolConfig(false), loadLolDataCached()]);

    // Update newly resolved PUUIDs on tracked players (checked against cache: 0 Firestore reads)
    let pUpdates = 0;
    if (resolvedPlayers.length > 0) {
      const pBatch = db.batch();
      for (const rp of resolvedPlayers) {
        const docId = String(rp?.id || '').trim();
        const puuid = String(rp?.puuid || '').trim().slice(0, 128);
        const riotId = String(rp?.riotId || '').trim().slice(0, 80);
        if (!docId || !puuid) continue;
        const target = lol.players.find((p) => p.id === docId);
        if (!target) continue;
        if (target.puuid === puuid && (!riotId || target.riotId === riotId)) continue;
        const ref = db.collection('lol_players').doc(docId);
        const patch = { puuid, updatedAt: FieldValue.serverTimestamp() };
        if (riotId) patch.riotId = riotId;
        pBatch.update(ref, patch);
        target.puuid = puuid;
        if (riotId) target.riotId = riotId;
        pUpdates += 1;
      }
      if (pUpdates > 0) await pBatch.commit();
    }

    // Sanitize & deduplicate matches in memory against cached matchIds (0 Firestore reads)
    const sanitizedMap = new Map();
    for (const rm of rawMatches) {
      const clean = sanitizeLolMatch(rm);
      if (clean && !sanitizedMap.has(clean.gameId)) {
        sanitizedMap.set(clean.gameId, clean);
      }
    }

    const candidates = Array.from(sanitizedMap.values());
    let added = 0;
    let skipped = 0;
    const newlyAdded = [];

    if (candidates.length > 0) {
      const batch = db.batch();
      for (const m of candidates) {
        if (lol.matchIds.has(m.gameId)) {
          skipped += 1;
          continue;
        }
        batch.set(db.collection('lol_matches').doc(m.gameId), {
          ...m,
          createdAt: FieldValue.serverTimestamp(),
        });
        newlyAdded.push(m);
        added += 1;
      }
      if (added > 0) {
        await batch.commit();
        for (const m of newlyAdded) {
          lol.matchIds.add(m.gameId);
          lol.matches.push(m);
        }
        lol.matches.sort((a, b) => b.gameCreation - a.gameCreation);
      }
    }

    const totalMatches = lol.matches.length;
    const nowIso = new Date().toISOString();
    const summary = added > 0 ? `新增 ${added} 場` : '無新場次';

    // Only write lastSyncAt to Firestore when data actually changed; idle heartbeats stay in memory
    if (added > 0 || pUpdates > 0) {
      await db.collection('lol_config').doc('main').update({
        lastSyncAt: nowIso,
        lastSyncSummary: summary,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    cachedLolConfig = { ...cfg, lastSyncAt: nowIso, lastSyncSummary: summary };

    res.json({ ok: true, added, skipped, totalMatches });
  } catch (err) {
    console.error('LoL sync ingest error:', err);
    res.status(500).json({ error: 'SERVER_ERROR', message: '同步寫入失敗。' });
  }
});

// Download ready-to-run macOS .command file (single self-contained file)
app.get('/api/lol/sync-script/command', requirePinAuth, async (req, res) => {
  try {
    const cfg = await getLolConfig(false);
    const origin = getRequestOrigin(req);
    const pySource = fs.readFileSync(path.join(__dirname, 'scripts', 'sync_lol.py'), 'utf8');
    const safeUrl = origin.replace(/'/g, '');
    const safeToken = String(cfg.syncToken || '').replace(/'/g, '');

    const commandBody = [
      '#!/bin/bash',
      `export MKV_URL='${safeUrl}'`,
      `export MKV_SYNC_TOKEN='${safeToken}'`,
      "python3 - <<'MKV_PY_EOF'",
      pySource.trimEnd(),
      'MKV_PY_EOF',
      'echo ""',
      'read -n 1 -s -r -p "完成。按任意鍵關閉視窗..."',
      'echo ""',
      '',
    ].join('\n');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="MKV_Sync_LoL.command"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(commandBody);
  } catch (err) {
    console.error('Download sync command error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Serve ready-to-pipe Python sync script for Mac Terminal one-liner
app.get('/api/lol/sync-script/raw', requirePinOrSyncAuth, async (req, res) => {
  try {
    const cfg = await getLolConfig(false);
    const origin = getRequestOrigin(req);
    const pySource = fs.readFileSync(path.join(__dirname, 'scripts', 'sync_lol.py'), 'utf8');
    const patched = pySource
      .replace(
        'DEFAULT_MKV_URL = os.environ.get("MKV_URL", "https://mkvillage.com").rstrip("/")',
        `DEFAULT_MKV_URL = os.environ.get("MKV_URL", ${JSON.stringify(origin)}).rstrip("/")`
      )
      .replace(
        'DEFAULT_SYNC_TOKEN = os.environ.get("MKV_SYNC_TOKEN", "").strip()',
        `DEFAULT_SYNC_TOKEN = os.environ.get("MKV_SYNC_TOKEN", ${JSON.stringify(String(cfg.syncToken || ''))}).strip()`
      );

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(patched);
  } catch (err) {
    console.error('Serve raw sync script error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

function buildMacAutoSyncInstaller(origin, syncToken, pauseAtEnd = false) {
  const safeUrl = String(origin || 'https://mkvillage.com').replace(/'/g, '').replace(/\/+$/, '');
  const safeToken = String(syncToken || '').replace(/'/g, '');
  const lines = [
    '#!/bin/bash',
    'set -euo pipefail',
    '',
    'APP_DIR="$HOME/Library/Application Support/MKVillage"',
    'AGENT_DIR="$HOME/Library/LaunchAgents"',
    'LOG_DIR="$HOME/Library/Logs"',
    'PLIST="$AGENT_DIR/com.mkvillage.lol-sync.plist"',
    'RUNNER="$APP_DIR/run_sync.sh"',
    'CONFIG="$APP_DIR/config.env"',
    'LOG_FILE="$LOG_DIR/MKVillage-LoL-Sync.log"',
    'LABEL="com.mkvillage.lol-sync"',
    '',
    'mkdir -p "$APP_DIR" "$AGENT_DIR" "$LOG_DIR"',
    '',
    'PYTHON_BIN="$(command -v python3 || true)"',
    'if [ -z "$PYTHON_BIN" ]; then',
    '  for cand in /opt/homebrew/bin/python3 /usr/local/bin/python3 /Library/Frameworks/Python.framework/Versions/Current/bin/python3 /usr/bin/python3; do',
    '    if [ -x "$cand" ]; then PYTHON_BIN="$cand"; break; fi',
    '  done',
    'fi',
    'if [ -z "$PYTHON_BIN" ]; then',
    '  echo "❌ 搵唔到 python3，請先安裝 Python 3。"',
    '  exit 1',
    'fi',
    '',
    'cat > "$CONFIG" <<MKV_CFG_EOF',
    `MKV_URL='${safeUrl}'`,
    `MKV_SYNC_TOKEN='${safeToken}'`,
    'PYTHON_BIN="$PYTHON_BIN"',
    'MKV_CFG_EOF',
    'chmod 600 "$CONFIG"',
    '',
    'cat > "$RUNNER" <<\'MKV_RUN_EOF\'',
    '#!/bin/bash',
    'export PATH="/opt/homebrew/bin:/usr/local/bin:/Library/Frameworks/Python.framework/Versions/Current/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"',
    '',
    'if ! pgrep -f "LeagueClientUx" >/dev/null 2>&1; then',
    '  exit 0',
    'fi',
    '',
    'LOCK_DIR="/tmp/mkv_lol_sync.lock"',
    'if ! mkdir "$LOCK_DIR" 2>/dev/null; then',
    '  OLD_PID="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"',
    '  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then',
    '    exit 0',
    '  fi',
    '  rm -rf "$LOCK_DIR"',
    '  mkdir "$LOCK_DIR" 2>/dev/null || exit 0',
    'fi',
    'echo $$ > "$LOCK_DIR/pid"',
    'trap \'rm -rf "$LOCK_DIR"\' EXIT',
    '',
    'APP_DIR="$HOME/Library/Application Support/MKVillage"',
    'LOG_FILE="$HOME/Library/Logs/MKVillage-LoL-Sync.log"',
    '# shellcheck source=/dev/null',
    'source "$APP_DIR/config.env"',
    '',
    'PY="${PYTHON_BIN:-$(command -v python3 || echo /usr/bin/python3)}"',
    'TMP_PY="$APP_DIR/sync_lol.py.tmp"',
    'if curl -fsSL --max-time 15 -H "Authorization: Bearer ${MKV_SYNC_TOKEN}" "${MKV_URL}/api/lol/sync-script/raw" -o "$TMP_PY" 2>/dev/null; then',
    '  if head -n 1 "$TMP_PY" | grep -q "python3"; then',
    '    mv "$TMP_PY" "$APP_DIR/sync_lol.py"',
    '  else',
    '    rm -f "$TMP_PY"',
    '  fi',
    'else',
    '  rm -f "$TMP_PY"',
    'fi',
    '',
    'if [ ! -f "$APP_DIR/sync_lol.py" ]; then',
    '  echo "[$(date "+%Y-%m-%d %H:%M:%S")] ❌ 無法下載同步腳本"',
    '  exit 1',
    'fi',
    '',
    'echo "=== [$(date "+%Y-%m-%d %H:%M:%S")] Auto Sync ==="',
    'MKV_URL="$MKV_URL" MKV_SYNC_TOKEN="$MKV_SYNC_TOKEN" "$PY" "$APP_DIR/sync_lol.py"',
    '',
    'if [ -f "$LOG_FILE" ] && [ "$(wc -l < "$LOG_FILE" | tr -d " ")" -gt 600 ]; then',
    '  tail -n 300 "$LOG_FILE" > "${LOG_FILE}.trim" && mv "${LOG_FILE}.trim" "$LOG_FILE"',
    'fi',
    'MKV_RUN_EOF',
    'chmod 700 "$RUNNER"',
    '',
    '# Pre-fetch sync_lol.py immediately so local cache is ready',
    `curl -fsSL --max-time 20 -H "Authorization: Bearer ${safeToken}" "${safeUrl}/api/lol/sync-script/raw" -o "$APP_DIR/sync_lol.py"`,
    '',
    'cat > "$PLIST" <<MKV_PLIST_EOF',
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    '  <string>com.mkvillage.lol-sync</string>',
    '  <key>ProgramArguments</key>',
    '  <array>',
    '    <string>/bin/bash</string>',
    '    <string>$RUNNER</string>',
    '  </array>',
    '  <key>StartInterval</key>',
    '  <integer>120</integer>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>ProcessType</key>',
    '  <string>Background</string>',
    '  <key>StandardOutPath</key>',
    '  <string>$LOG_FILE</string>',
    '  <key>StandardErrorPath</key>',
    '  <string>$LOG_FILE</string>',
    '</dict>',
    '</plist>',
    'MKV_PLIST_EOF',
    '',
    'if pgrep -f "LeagueClientUx" >/dev/null 2>&1; then',
    '  echo "🔄 偵測到 LoL 運行中，即時同步一次..."',
    '  "$RUNNER" || true',
    '  echo ""',
    'fi',
    '',
    'UID_NUM="$(id -u)"',
    'launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || launchctl unload "$PLIST" >/dev/null 2>&1 || true',
    'launchctl bootstrap "gui/$UID_NUM" "$PLIST" >/dev/null 2>&1 || launchctl load -w "$PLIST"',
    '',
    'echo "✅ 已啟用 MK Village 英雄聯盟背景自動同步！"',
    'echo "   • 每 2 分鐘檢查一次（只喺開住 LoL 客戶端時同步，唔開 LoL 零耗電）"',
    'echo "   • 開機自動啟動，腳本會自動跟網站更新"',
    'echo "   • 日誌位置：$LOG_FILE"',
    'if ! pgrep -f "LeagueClientUx" >/dev/null 2>&1; then',
    '  echo "ℹ️  目前未開 LoL，下次開 LoL 就會自動開始同步。"',
    'fi',
  ];

  if (pauseAtEnd) {
    lines.push('echo ""', 'read -n 1 -s -r -p "完成。按任意鍵關閉視窗..."', 'echo ""');
  }
  lines.push('');
  return lines.join('\n');
}

app.get('/api/lol/sync-script/install-autosync', requirePinOrSyncAuth, async (req, res) => {
  try {
    const cfg = await getLolConfig(false);
    const origin = getRequestOrigin(req);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildMacAutoSyncInstaller(origin, cfg.syncToken, false));
  } catch (err) {
    console.error('Serve autosync installer error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

app.get('/api/lol/sync-script/autosync.command', requirePinAuth, async (req, res) => {
  try {
    const cfg = await getLolConfig(false);
    const origin = getRequestOrigin(req);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="MKV_AutoSync_LoL.command"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildMacAutoSyncInstaller(origin, cfg.syncToken, true));
  } catch (err) {
    console.error('Download autosync command error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

app.get('/api/lol/sync-script/uninstall-autosync', requirePinOrSyncAuth, async (_req, res) => {
  const script = [
    '#!/bin/bash',
    'set -euo pipefail',
    'LABEL="com.mkvillage.lol-sync"',
    'PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"',
    'UID_NUM="$(id -u)"',
    'launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || launchctl unload "$PLIST" >/dev/null 2>&1 || true',
    'rm -f "$PLIST"',
    'rm -rf "$HOME/Library/Application Support/MKVillage" "/tmp/mkv_lol_sync.lock"',
    'echo "✅ 已停用並移除 MK Village 英雄聯盟背景自動同步。"',
    '',
  ].join('\n');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(script);
});

// Static assets & SPA fallback
app.use(
  express.static(distDir, {
    maxAge: '1d',
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`MK Village running at http://localhost:${PORT}`);
});
