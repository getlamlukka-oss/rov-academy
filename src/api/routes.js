const express = require('express');
const { db, addLog, updateJob, isQueuePaused, setQueuePaused, encryptToken } = require('../db/database');
const { signatureOf } = require('../workers/quiz_signature');
const { cache } = require('../workers/queue_worker');
const { ENV, ENV_CODE, DELAY_MS } = require('../workers/rov_client');

const router = express.Router();
const MODES = ['QUIZ_ONLY', 'QUIZ_AND_REDEEM'];
const STATUSES = ['PENDING', 'RUNNING', 'PAUSED_VERIFY', 'COMPLETED', 'FAILED'];
const STOPPED = ['FAILED', 'PAUSED_VERIFY'];
/** run_after ค่านี้ = พักไว้จนกว่าจะกดเริ่ม */
const HOLD = Number.MAX_SAFE_INTEGER;

const clean = (value, max) => (typeof value === 'string' && value.trim().length <= max ? value.trim() : '');
// Token/Cookie ต้องเป็น ASCII บรรทัดเดียว (ใช้เป็น HTTP header)
const cleanToken = (value) => {
  const token = clean(value, 8192);
  return /^[\x20-\x7e]+$/.test(token) ? token : '';
};
/** เริ่มนับรอบใหม่เมื่อผู้ใช้สั่งเอง */
const REQUEUE = { status: 'PENDING', progress: '', error_message: null, pending_quiz: null, attempts: 0, run_after: null };
const fail = (res, status, error) => res.status(status).json({ error });

router.param('id', (req, res, next, id) => {
  req.job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(Number(id));
  if (!req.job) return fail(res, 404, 'ไม่พบงาน');
  next();
});

// ระบุคอลัมน์ชัดเจน: ห้ามส่ง token กลับไปหน้าเว็บ
router.get('/jobs', (req, res) => {
  const jobs = db.prepare(`SELECT id, account_name, mode, status, progress, error_message, redeem_state, is_mock,
    pending_quiz, attempts, run_after, priority, chapters_done, chapters_total, answered, result,
    created_at, updated_at FROM jobs ORDER BY id DESC LIMIT 200`).all();
  for (const job of jobs) {
    job.result = job.result ? JSON.parse(job.result) : null;
    job.pending_quiz = job.status === 'PAUSED_VERIFY' && job.pending_quiz ? JSON.parse(job.pending_quiz) : null;
  }
  const summary = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status').all()) summary[row.status] = row.n;
  const { cached_chapters, total_hits } = cache.getStats();
  res.json({
    jobs, summary, queuePaused: isQueuePaused(), env: ENV, envCode: ENV_CODE, delayMs: DELAY_MS,
    cache: { cached_chapters, total_hits },
  });
});

router.post('/jobs', (req, res) => {
  const accountName = clean(req.body?.account_name, 100);
  const token = cleanToken(req.body?.token);
  const mode = req.body?.mode;
  if (!accountName || !token || !MODES.includes(mode)) {
    return fail(res, 400, 'กรอกชื่อไอดี, Token/Cookie (บรรทัดเดียว) และโหมดให้ถูกต้อง');
  }
  const { lastInsertRowid } = db.prepare('INSERT INTO jobs (account_name, token, mode, is_mock) VALUES (?, ?, ?, ?)')
    .run(accountName, encryptToken(token), mode, ENV_CODE);
  const id = Number(lastInsertRowid);
  if (req.body.hold === true) updateJob(id, { run_after: HOLD });
  addLog(`เพิ่มงานของ "${accountName}" เข้าคิว`, 'INFO', id);
  res.status(201).json({ id });
});

router.delete('/jobs/:id', (req, res) => {
  if (req.job.status === 'RUNNING') return fail(res, 409, 'ลบงานที่กำลังทำไม่ได้ รอให้จบก่อน');
  db.prepare('DELETE FROM jobs WHERE id = ?').run(req.job.id);
  addLog('ลบงานแล้ว', 'WARN', req.job.id);
  res.json({ ok: true });
});

router.post('/jobs/:id/retry', (req, res) => {
  const { job } = req;
  if (!STOPPED.includes(job.status)) return fail(res, 409, 'Retry ได้เฉพาะงานที่ล้มเหลวหรือรอยืนยัน');
  if (job.redeem_state === 'SENT') {
    if (req.body?.confirm_redeem_checked !== true) {
      return fail(res, 409, 'ยืนยันก่อนว่าตรวจในเว็บแล้วและยังไม่ได้รับรางวัล');
    }
    updateJob(job.id, { redeem_state: null });
  }
  updateJob(job.id, REQUEUE);
  addLog('สั่งทำซ้ำ', 'INFO', job.id);
  res.json({ ok: true });
});

router.put('/jobs/:id/token', (req, res) => {
  const { job } = req;
  const token = cleanToken(req.body?.token);
  if (!token) return fail(res, 400, 'Token ไม่ถูกต้อง');
  if (job.status === 'RUNNING' || job.status === 'COMPLETED') {
    return fail(res, 409, 'อัปเดต Token ของงานที่กำลังทำหรือสำเร็จแล้วไม่ได้');
  }
  updateJob(job.id, { token });
  // ผลแลกรางวัลยังไม่ชัด: ไม่เข้าคิวเอง ต้องกด Retry และยืนยัน / งานที่พักไว้ต้องพักต่อ
  const held = job.status === 'PENDING' && job.run_after >= HOLD;
  if (job.redeem_state !== 'SENT' && !held) {
    updateJob(job.id, REQUEUE);
  }
  addLog('อัปเดต Token แล้ว', 'INFO', job.id);
  res.json({ ok: true });
});

router.post('/jobs/:id/answers', (req, res) => {
  const { job } = req;
  if (job.status !== 'PAUSED_VERIFY' || !job.pending_quiz) return fail(res, 409, 'งานนี้ไม่ได้รอคำตอบ');
  const { chapterId, quiz } = JSON.parse(job.pending_quiz);
  const answers = req.body?.answers;
  const valid = Array.isArray(answers) && answers.length === quiz.length &&
    answers.every((a, i) => quiz[i].choice.some((c) => c.id === a));
  if (!valid) return fail(res, 400, 'เลือกคำตอบให้ครบทุกข้อ');

  // พักไว้ที่งานก่อน จะเข้าแคชเมื่อปลายทางรับว่าผ่านแล้วเท่านั้น
  const manual = JSON.parse(job.manual_answers || '{}');
  manual[chapterId] = { signature: signatureOf(quiz), answers };
  updateJob(job.id, { ...REQUEUE, manual_answers: JSON.stringify(manual) });
  addLog(`เลือกคำตอบของ ${chapterId} แล้ว`, 'INFO', job.id);
  res.json({ ok: true });
});

router.post('/jobs/:id/top', (req, res) => {
  if (req.job.status !== 'PENDING') return fail(res, 409, 'ลัดคิวได้เฉพาะงานที่รออยู่');
  const { top } = db.prepare('SELECT MAX(priority) AS top FROM jobs').get();
  updateJob(req.job.id, { priority: top + 1 });
  addLog('ย้ายขึ้นหน้าคิว', 'INFO', req.job.id);
  res.json({ ok: true });
});

router.put('/jobs/:id/mode', (req, res) => {
  if (req.job.status !== 'PENDING') return fail(res, 409, 'เปลี่ยนโหมดได้เฉพาะงานที่ยังไม่เริ่ม');
  if (!MODES.includes(req.body?.mode)) return fail(res, 400, 'โหมดไม่ถูกต้อง');
  updateJob(req.job.id, { mode: req.body.mode });
  res.json({ ok: true });
});

// ปล่อยงานที่พักไว้ (ตาม ids) แล้วเริ่มคิว
router.post('/queue/start', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
  const held = db.prepare("SELECT id FROM jobs WHERE status = 'PENDING' AND run_after = ?").all(HOLD)
    .filter(({ id }) => ids.includes(id));
  for (const { id } of held) updateJob(id, { run_after: null });
  setQueuePaused(false);
  addLog(`เริ่มงานที่เลือก ${held.length} บัญชี`);
  res.json({ count: held.length });
});

router.post('/queue/retry-failed', (req, res) => {
  // ข้ามงานที่ผลแลกรางวัลไม่ชัด ต้องยืนยันทีละงาน
  const rows = db.prepare("SELECT id FROM jobs WHERE status = 'FAILED' AND redeem_state IS NOT 'SENT'").all();
  for (const { id } of rows) updateJob(id, REQUEUE);
  addLog(`ทำซ้ำงานที่ล้มเหลว ${rows.length} รายการ`);
  res.json({ count: rows.length });
});

router.post('/queue/clear-completed', (req, res) => {
  const { changes } = db.prepare("DELETE FROM jobs WHERE status = 'COMPLETED'").run();
  addLog(`ล้างงานที่สำเร็จ ${changes} รายการ`);
  res.json({ count: changes });
});

router.post('/queue/:action', (req, res) => {
  const { action } = req.params;
  if (!['pause', 'resume'].includes(action)) return fail(res, 404, 'ไม่พบคำสั่ง');
  setQueuePaused(action === 'pause');
  addLog(action === 'pause' ? 'หยุดคิว (งานที่กำลังทำจะทำต่อจนจบ)' : 'เริ่มคิว');
  res.json({ queuePaused: isQueuePaused() });
});

router.get('/logs', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
  res.json(db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT ?').all(limit).reverse());
});

module.exports = router;
