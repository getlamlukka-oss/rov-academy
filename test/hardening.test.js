const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { sleep, copyProject, startApp } = require('./helpers');

const dbPath = (dir) => path.join(dir, 'src', 'db', 'database.sqlite');
const rawBytes = (dir) => ['', '-wal'].map((s) => dbPath(dir) + s).filter(fs.existsSync)
  .map((p) => fs.readFileSync(p).toString('latin1')).join('');

test('ย้ายฐานข้อมูลเดิม: Token ข้อความธรรมดาถูกเข้ารหัส และงานยังทำต่อได้', async (t) => {
  const dir = copyProject();
  const old = new Database(dbPath(dir));
  old.pragma('journal_mode = WAL');
  old.exec(`CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, account_name TEXT NOT NULL, token TEXT NOT NULL,
    mode TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING', progress TEXT NOT NULL DEFAULT '', error_message TEXT,
    redeem_state TEXT, is_mock INTEGER NOT NULL, pending_quiz TEXT, manual_answers TEXT,
    created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '')`);
  old.prepare("INSERT INTO jobs (account_name, token, mode, is_mock) VALUES ('old', 'PLAINTEXT-TOKEN', 'QUIZ_ONLY', 1)").run();
  old.close();

  const app = await startApp(dir);
  t.after(() => app.stop('SIGKILL'));
  assert.equal((await app.wait(1)).status, 'COMPLETED');
  await app.stop();
  assert.ok(!rawBytes(dir).includes('PLAINTEXT-TOKEN'));
});

test('Token ใหม่ไม่ถูกเก็บเป็นข้อความธรรมดา และกุญแจผิดจะหยุดรอ', async (t) => {
  const dir = copyProject();
  let app = await startApp(dir);
  t.after(() => app.stop('SIGKILL'));
  await app.api('/queue/pause', 'POST', {});
  const id = await app.add('VERYSECRET-token');
  assert.ok(!rawBytes(dir).includes('VERYSECRET-token'));
  await app.stop();

  app = await startApp(dir, { TOKEN_KEY: 'cd'.repeat(32) });
  await app.api('/queue/resume', 'POST', {});
  const job = await app.wait(id);
  assert.equal(job.status, 'PAUSED_VERIFY');
  assert.match(job.error_message, /ถอดรหัส/);
});

test('ไม่มี TOKEN_KEY: สร้างและบันทึกลง .env ครั้งเดียว', async (t) => {
  const dir = copyProject();
  let app = await startApp(dir, { TOKEN_KEY: '' });
  t.after(() => app.stop('SIGKILL'));
  const env = fs.readFileSync(path.join(dir, '.env'), 'utf8');
  assert.match(env, /^TOKEN_KEY=[0-9a-f]{64}$/m);
  await app.stop();
  app = await startApp(dir, { TOKEN_KEY: undefined });
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), env);
});

test('ครบเพดานคำขอต่อวัน: หยุดคิว งานกลับไปรอ และไม่ติดสถานะแลกรางวัล', async (t) => {
  // งานหนึ่งใช้ 5 คำขอก่อนแลกรางวัล: เพดาน 5 จึงชนตอนแลกพอดี
  const app = await startApp(copyProject(), { DAILY_REQUEST_LIMIT: '5' });
  t.after(() => app.stop('SIGKILL'));
  const id = await app.add('quota', 'QUIZ_AND_REDEEM');
  for (let i = 0; i < 100 && !(await app.state()).queuePaused; i++) await sleep(100);
  const job = await app.get(id);
  assert.deepEqual([job.status, job.redeem_state], ['PENDING', null]);
  assert.equal((await app.state()).queuePaused, true);
});

test('ปิดโปรแกรมระหว่างงาน: จบขั้นตอนแล้วคืนงานเข้าคิว', async (t) => {
  const dir = copyProject();
  let app = await startApp(dir);
  t.after(() => app.stop('SIGKILL'));
  const id = await app.add('graceful', 'QUIZ_AND_REDEEM');
  await app.wait(id, ['RUNNING']);
  assert.equal(await app.stop('SIGTERM'), 0);

  const db = new Database(dbPath(dir), { readonly: true });
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id = ?').get(id).status, 'PENDING');
  db.close();

  app = await startApp(dir);
  assert.equal((await app.wait(id)).status, 'COMPLETED');
});
