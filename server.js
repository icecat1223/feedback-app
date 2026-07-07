require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const cookieParser = require('cookie-parser');
const db = require('./db');

const app = express();

// 部署在 Render 這類平台時,前面會有一層反向代理,
// 開啟 trust proxy 才能正確拿到「顧客真正的 IP」,以及判斷連線是否為 HTTPS。
app.set('trust proxy', true);

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || '';

// 意見類型的白名單,前端下拉選單也要跟這裡一致
const ALLOWED_TYPES = ['服務態度', '產品/餐點品質', '環境/衛生', '價格', '等候時間', '其他'];
const MAX_MESSAGE_LENGTH = 200;
const MAX_ITEM_NAME_LENGTH = 50;

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- 顧客送出表單的防灌水機制 ----------
const SUBMIT_WINDOW_MS = 15 * 60 * 1000; // 15 分鐘
const SUBMIT_MAX = 5; // 15 分鐘內最多 5 次
const submitAttempts = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  const timestamps = (submitAttempts.get(ip) || []).filter((t) => now - t < SUBMIT_WINDOW_MS);
  timestamps.push(now);
  submitAttempts.set(ip, timestamps);
  return timestamps.length > SUBMIT_MAX;
}

// ---------- 後台登入的防猜密碼機制 ----------
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 分鐘
const LOGIN_MAX = 5; // 15 分鐘內最多失敗 5 次
const loginFailures = new Map();

// 只「檢查」目前是否已超過失敗次數上限,不會把這次呼叫也算進去
function isLoginRateLimited(ip) {
  const now = Date.now();
  const timestamps = (loginFailures.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
  loginFailures.set(ip, timestamps);
  return timestamps.length >= LOGIN_MAX;
}

// 密碼「答錯」的時候才呼叫這個,把這次失敗記下來
function recordLoginFailure(ip) {
  const now = Date.now();
  const timestamps = (loginFailures.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
  timestamps.push(now);
  loginFailures.set(ip, timestamps);
}

// ---------- 後台登入狀態(滑動式過期) ----------
// key: sessionId, value: 最後一次有動作的時間
// 只要在時限內持續有操作,時間就會一直被延長,不會突然被登出。
const sessions = new Map();
const SESSION_IDLE_TIMEOUT = 4 * 60 * 60 * 1000; // 連續 4 小時沒有任何動作才登出

function setSessionCookie(req, res, sessionId) {
  res.cookie('session', sessionId, {
    httpOnly: true, // 關鍵:JavaScript完全讀不到這個cookie,就算被XSS攻擊也偷不走
    secure: req.secure, // 有HTTPS時才要求加密傳輸(部署到Render後會自動生效)
    sameSite: 'strict', // 防止跨網站偽造請求(CSRF)
    maxAge: SESSION_IDLE_TIMEOUT,
  });
}

// 定期清掉太舊的紀錄,避免這些 Map 一直長大佔記憶體
setInterval(() => {
  const now = Date.now();

  for (const [ip, timestamps] of submitAttempts.entries()) {
    const fresh = timestamps.filter((t) => now - t < SUBMIT_WINDOW_MS);
    if (fresh.length === 0) submitAttempts.delete(ip);
    else submitAttempts.set(ip, fresh);
  }

  for (const [ip, timestamps] of loginFailures.entries()) {
    const fresh = timestamps.filter((t) => now - t < LOGIN_WINDOW_MS);
    if (fresh.length === 0) loginFailures.delete(ip);
    else loginFailures.set(ip, fresh);
  }

  for (const [sessionId, lastActive] of sessions.entries()) {
    if (now - lastActive > SESSION_IDLE_TIMEOUT) {
      sessions.delete(sessionId);
    }
  }
}, 15 * 60 * 1000).unref();

// ---------- 顧客:送出意見回饋 ----------
app.post('/api/feedback', async (req, res) => {
  const ip = req.ip;

  if (isRateLimited(ip)) {
    return res.status(429).json({ error: '提交次數過多,請稍後再試' });
  }

  const { rating, types, itemName, message, website } = req.body || {};

  // 蜜罐欄位:一般使用者看不到也不會填,若有值代表很可能是機器人。
  if (website) {
    return res.json({ success: true });
  }

  const ratingNum = Number(rating);
  if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
    return res.status(400).json({ error: '請選擇 1 到 5 顆星' });
  }

  if (!Array.isArray(types) || types.length === 0 || !types.every((t) => ALLOWED_TYPES.includes(t))) {
    return res.status(400).json({ error: '請至少選擇一種意見類型' });
  }

  if (typeof message !== 'string' || message.trim().length === 0) {
    return res.status(400).json({ error: '請輸入意見內容' });
  }

  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({ error: `意見內容不能超過 ${MAX_MESSAGE_LENGTH} 字` });
  }

  // 品項名稱是選填欄位
  let cleanItemName = null;
  if (itemName !== undefined && itemName !== null && itemName !== '') {
    if (typeof itemName !== 'string') {
      return res.status(400).json({ error: '品項名稱格式錯誤' });
    }
    const trimmedItemName = itemName.trim();
    if (trimmedItemName.length > MAX_ITEM_NAME_LENGTH) {
      return res.status(400).json({ error: `品項名稱不能超過 ${MAX_ITEM_NAME_LENGTH} 字` });
    }
    if (trimmedItemName.length > 0) {
      cleanItemName = trimmedItemName;
    }
  }

  const entry = {
    id: crypto.randomUUID(),
    rating: ratingNum,
    types,
    itemName: cleanItemName,
    message: message.trim(),
    createdAt: new Date().toISOString(),
    isRead: false,
  };

  try {
    await db.insertFeedback(entry);
    res.json({ success: true });
  } catch (err) {
    console.error('寫入資料庫失敗:', err.message);
    res.status(500).json({ error: '伺服器發生錯誤,請稍後再試' });
  }
});

// ---------- 後台:登入 ----------
app.post('/api/admin/login', async (req, res) => {
  const ip = req.ip;

  if (isLoginRateLimited(ip)) {
    return res.status(429).json({ error: '嘗試次數過多,請 15 分鐘後再試' });
  }

  const { password } = req.body || {};

  if (!password || !ADMIN_PASSWORD_HASH) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: '密碼錯誤' });
  }

  const match = await bcrypt.compare(password, ADMIN_PASSWORD_HASH);
  if (!match) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: '密碼錯誤' });
  }

  const sessionId = crypto.randomUUID();
  sessions.set(sessionId, Date.now());
  setSessionCookie(req, res, sessionId);
  res.json({ success: true });
});

// ---------- 後台:登出 ----------
app.post('/api/admin/logout', (req, res) => {
  const sessionId = req.cookies.session;
  if (sessionId) {
    sessions.delete(sessionId);
  }
  res.clearCookie('session');
  res.json({ success: true });
});

// ---------- 後台:驗證中介層(滑動式過期,操作一次就自動延長時效) ----------
function requireAdmin(req, res, next) {
  const sessionId = req.cookies.session;
  const lastActive = sessionId ? sessions.get(sessionId) : undefined;

  if (!sessionId || lastActive === undefined || Date.now() - lastActive > SESSION_IDLE_TIMEOUT) {
    if (sessionId) sessions.delete(sessionId);
    return res.status(401).json({ error: '請重新登入' });
  }

  sessions.set(sessionId, Date.now());
  setSessionCookie(req, res, sessionId); // 順便延長cookie本身的存活時間
  next();
}

// ---------- 後台:取得所有意見回饋 ----------
app.get('/api/admin/feedback', requireAdmin, async (req, res) => {
  try {
    const list = await db.getAllFeedback();
    res.json(list);
  } catch (err) {
    console.error('讀取資料庫失敗:', err.message);
    res.status(500).json({ error: '伺服器發生錯誤,請稍後再試' });
  }
});

// ---------- 後台:切換已讀/未讀 ----------
app.patch('/api/admin/feedback/:id/read', requireAdmin, async (req, res) => {
  try {
    const entry = await db.toggleReadById(req.params.id);
    if (!entry) {
      return res.status(404).json({ error: '找不到這筆意見' });
    }
    res.json(entry);
  } catch (err) {
    console.error('更新資料庫失敗:', err.message);
    res.status(500).json({ error: '伺服器發生錯誤,請稍後再試' });
  }
});

// ---------- 後台:匯出 CSV ----------
app.get('/api/admin/export', requireAdmin, async (req, res) => {
  let list;
  try {
    list = await db.getAllFeedback();
  } catch (err) {
    console.error('讀取資料庫失敗:', err.message);
    return res.status(500).json({ error: '伺服器發生錯誤,請稍後再試' });
  }

  function escapeCsv(field) {
    const str = String(field === undefined || field === null ? '' : field);
    if (/[",\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  const header = ['時間', '星等', '類型', '品項名稱', '意見內容', '已讀'];
  const rows = list.map((f) => [
    new Date(f.createdAt).toLocaleString('zh-TW'),
    f.rating,
    (f.types || []).join('、'),
    f.itemName || '',
    f.message,
    f.isRead ? '是' : '否',
  ]);

  const csvLines = [header, ...rows].map((row) => row.map(escapeCsv).join(','));
  const csvContent = '\uFEFF' + csvLines.join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="feedback.csv"');
  res.send(csvContent);
});

async function start() {
  try {
    await db.ensureSchema();
  } catch (err) {
    console.error('無法連線到資料庫,請確認 DATABASE_URL 是否正確設定:', err.message);
    process.exit(1);
  }

  app.listen(PORT, () => {
    console.log(`伺服器已啟動,監聽埠號 ${PORT}`);
  });
}

start();
