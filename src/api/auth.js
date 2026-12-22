// 127.0.0.1 ไม่ได้กันแอปอื่นบนเครื่องเดียวกัน จึงต้องมีรหัสของ Dashboard
const crypto = require('crypto');
const { loadSecret } = require('../secrets');

const KEY = loadSecret('DASHBOARD_KEY');
const COOKIE = 'dk';

const matches = (value) => typeof value === 'string' && value.length === KEY.length &&
  crypto.timingSafeEqual(Buffer.from(value), Buffer.from(KEY));

/** เปิดลิงก์ ?key=... แล้วเก็บรหัสใน cookie และเอารหัสออกจาก URL */
function login(req, res, next) {
  if (req.method !== 'GET' || !matches(req.query.key)) return next();
  res.cookie(COOKIE, KEY, { httpOnly: true, sameSite: 'strict', maxAge: 365 * 24 * 3600 * 1000 });
  res.redirect(req.path);
}

function requireKey(req, res, next) {
  const cookie = String(req.headers.cookie || '').split(';').map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`));
  if (matches(req.headers['x-dashboard-key']) || matches(cookie?.slice(COOKIE.length + 1))) return next();
  res.status(401).json({ error: 'เปิดหน้านี้ด้วยลิงก์ที่มี ?key= จากเทอร์มินัล' });
}

module.exports = { KEY, login, requireKey };
