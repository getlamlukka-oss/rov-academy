// API จำลองสำหรับฝึก: รับส่งผ่าน HTTP จริง แต่ฟังเฉพาะ 127.0.0.1
// คำใน Token: expired, verify, captcha, fail, flaky, slow, newquiz, redeemtimeout
const express = require('express');
const data = require('../src/workers/mock_data');

const MIN_INTERVAL_MS = 400; // คำขอจาก Token เดียวกันถี่กว่านี้จะได้ 429
const SLOW_MS = 3000;

function createMockApi() {
  const app = express();
  const lastSeen = new Map();
  const flakyDone = new Set();
  app.use(express.json({ limit: '16kb' }));

  app.use('/api', (req, res, next) => {
    const token = String(req.headers.authorization || req.headers.cookie || '').replace(/^Bearer\s+/i, '');
    const reply = (status, body) => {
      console.log(`[MOCK API] ${req.method} ${req.baseUrl}${req.path} -> ${status}`);
      res.status(status).json(body);
    };
    req.token = token;
    req.reply = reply;

    if (!token || /expired/i.test(token)) return reply(401, { error: 'token expired' });
    const now = Date.now();
    const tooFast = now - (lastSeen.get(token) || 0) < MIN_INTERVAL_MS;
    lastSeen.set(token, now);
    if (tooFast || /captcha/i.test(token)) return reply(429, { captcha: true });
    if (/verify/i.test(token)) return reply(200, { verification_required: true });
    if (/fail/i.test(token)) return reply(500, { error: 'server error' });
    if (/flaky/i.test(token) && !flakyDone.has(token)) {
      flakyDone.add(token); // ล้มครั้งแรกครั้งเดียว
      return reply(503, { error: 'try again' });
    }
    if (/slow/i.test(token)) return setTimeout(next, SLOW_MS);
    next();
  });

  app.get('/api/chapters', (req, res) => req.reply(200, { chapters: data.chapterList(req.token).map((id) => ({ id })) }));
  app.get('/api/quiz', (req, res) => {
    try {
      req.reply(200, { quiz: data.quiz(String(req.query.chapterId)) });
    } catch {
      req.reply(404, { error: 'unknown chapter' });
    }
  });
  app.post('/api/quiz/submit', (req, res) => req.reply(200, {
    passed: data.passed(req.body?.chapterId, req.body?.answers),
  }));
  app.post('/api/reward/redeem', (req, res) => {
    // ตัดการเชื่อมต่อ = ฝั่งผู้ส่งไม่รู้ว่าแลกสำเร็จหรือไม่
    if (/redeemtimeout/i.test(req.token)) return req.socket.destroy();
    req.reply(200, { success: true, reward: 'ของรางวัลจำลอง' });
  });
  return app;
}

module.exports = { createMockApi };
