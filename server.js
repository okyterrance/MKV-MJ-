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

// Load full league state (authenticated)
app.get('/api/data', requirePinAuth, async (_req, res) => {
  try {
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

    res.json({ seasons, players, rounds, fanRules });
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
    const existingSnap = await db.collection('players').where('seasonId', '==', seasonId).get();
    const existing = existingSnap.docs.map((d) => d.data());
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
    res.status(201).json({
      id: ref.id,
      seasonId,
      name,
      active: true,
      order: nextOrder,
    });
  } catch (err) {
    console.error('Add player error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Delete a player (only if 0 rounds played in that season)
app.delete('/api/players/:id', requirePinAuth, async (req, res) => {
  try {
    const ref = db.collection('players').doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'NOT_FOUND' });
    const player = snap.data();

    const roundsSnap = await db.collection('rounds').where('seasonId', '==', player.seasonId).get();
    const hasRounds = roundsSnap.docs.some((d) => {
      const sc = d.data().scores || {};
      return Object.prototype.hasOwnProperty.call(sc, player.name);
    });
    if (hasRounds) {
      return res.status(400).json({ error: 'HAS_ROUNDS', message: '已有出賽紀錄的玩家不可刪除。' });
    }
    await ref.delete();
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
    const existingSnap = await db.collection('rounds').where('seasonId', '==', seasonId).get();
    const nextNum =
      existingSnap.docs.reduce((max, d) => Math.max(max, Number(d.data().roundNumber) || 0), 0) + 1;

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

    res.status(201).json({
      id: ref.id,
      seasonId,
      date,
      roundNumber: nextNum,
      scores,
      handStats,
      note,
    });
  } catch (err) {
    console.error('Create round error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// Delete a round
app.delete('/api/rounds/:id', requirePinAuth, async (req, res) => {
  try {
    const ref = db.collection('rounds').doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'NOT_FOUND' });
    await ref.delete();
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
    const ref = db.collection('seasons').doc(seasonId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'NOT_FOUND' });
    await ref.update({
      basePointsPerRound: round2(basePointsPerRound),
      attendanceThreshold: round2(attendanceThreshold),
      hkdDivisor: round2(hkdDivisor),
      updatedAt: FieldValue.serverTimestamp(),
    });
    res.json({
      id: seasonId,
      basePointsPerRound: round2(basePointsPerRound),
      attendanceThreshold: round2(attendanceThreshold),
      hkdDivisor: round2(hkdDivisor),
    });
  } catch (err) {
    console.error('Update season error:', err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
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
