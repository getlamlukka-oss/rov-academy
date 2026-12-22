const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const express = require('express');
const cors = require('cors');
const { db, addLog } = require('./src/db/database');
const routes = require('./src/api/routes');
const { KEY, login, requireKey } = require('./src/api/auth');
const { startWorker } = require('./src/workers/queue_worker');
const { MOCK_MODE } = require('./src/workers/rov_client');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1'; // Dashboard ไม่มีล็อกอิน จึงไม่เปิดออกเครือข่าย

const app = express();
app.disable('x-powered-by');

// กันเว็บอื่นในเบราว์เซอร์เดียวกันสั่งงาน API (CSRF / DNS rebinding)
app.use((req, res, next) => {
  const host = req.headers.host || '';
  const { origin } = req.headers;
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) || (origin && origin !== `http://${host}`)) {
    return res.status(403).json({ error: 'ไม่ได้รับอนุญาต' });
  }
  next();
});
app.use(cors({ origin: false }));
app.use(login);
app.use(express.json({ limit: '32kb' }));
app.use('/api', requireKey, routes);
app.use(express.static(path.join(__dirname, 'public')));

app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err.message);
  res.status(status).json({ error: status >= 500 ? 'เกิดข้อผิดพลาดภายในระบบ' : 'คำขอไม่ถูกต้อง' });
});

// เกินเวลานี้ให้ปิดเลย (งานที่ค้างจะถูกกู้ตอนเปิดใหม่)
const SHUTDOWN_TIMEOUT_MS = 35000;
let stopWorker = () => Promise.resolve();

const server = app.listen(PORT, HOST, (err) => {
  if (err) throw err;
  addLog(`เซิร์ฟเวอร์พร้อมที่ http://${HOST}:${PORT} (MOCK_MODE=${MOCK_MODE})`);
  // แสดงเฉพาะในเทอร์มินัล ไม่เก็บลง Log ของ Dashboard
  console.log(`เปิด Dashboard: http://${HOST}:${PORT}/?key=${KEY}`);
  stopWorker = startWorker();
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) process.exit(1); // กดซ้ำ = บังคับปิด
  shuttingDown = true;
  addLog('กำลังปิด: รอขั้นตอนปัจจุบันให้จบ (กดซ้ำเพื่อบังคับปิด)', 'WARN');
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
  server.close();
  await stopWorker();
  db.close();
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
