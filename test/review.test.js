// ข้อที่พบจากการรีวิวโค้ด: แต่ละเทสต์ต้องล้มก่อนแก้
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { KEY, sleep, freePort, copyProject, startApp } = require('./helpers');

/** API ปลอมที่กำหนดคำตอบของการแลกรางวัลได้ และสลับลำดับตัวเลือกทุกครั้ง */
async function fakeApi(redeemReply) {
  const seen = { redeem: 0, fetch: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const send = (data) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (req.url === '/api/chapters') return send({ chapters: [{ id: 'x' }] });
      if (req.url.startsWith('/api/quiz?')) {
        const choice = [{ id: 'a', text: 'a' }, { id: 'b', text: 'b' }];
        if (seen.fetch++ % 2) choice.reverse();
        return send({ quiz: [{ id: 1, question: 'Q', choice }] });
      }
      if (req.url === '/api/quiz/submit') return send({ passed: JSON.parse(body).answers[0] === 'b' });
      seen.redeem++;
      send(redeemReply);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { seen, server, env: { MOCK_MODE: 'false', TARGET_URL: `http://127.0.0.1:${server.address().port}` } };
}

test('คำตอบแลกรางวัลที่ไม่ชัดเจน ต้องไม่ถูกส่งซ้ำเอง และตัวเลือกที่สลับลำดับยังใช้คำตอบเดิมได้', async (t) => {
  const fake = await fakeApi({ code: 0 });
  const app = await startApp(copyProject(), fake.env);
  t.after(async () => { await app.stop('SIGKILL'); fake.server.close(); });

  const id = await app.add('t', 'QUIZ_AND_REDEEM');
  await app.wait(id);
  await app.api(`/jobs/${id}/answers`, 'POST', { answers: ['b'] });
  const job = await app.wait(id);
  assert.deepEqual([job.status, job.redeem_state], ['FAILED', 'SENT']);
  assert.equal((await app.api('/queue/retry-failed', 'POST', {})).data.count, 0);
  assert.equal(fake.seen.redeem, 1);
});

test('อัปเดต Token ของงานที่พักไว้ ต้องยังพักอยู่', async (t) => {
  const app = await startApp(copyProject());
  t.after(() => app.stop('SIGKILL'));
  const { id } = (await app.api('/jobs', 'POST',
    { account_name: 'a', token: 'a', mode: 'QUIZ_ONLY', hold: true })).data;
  await app.api(`/jobs/${id}/token`, 'PUT', { token: 'b' });
  await sleep(3500);
  assert.equal((await app.get(id)).status, 'PENDING');
});

test('เลือกคำตอบผิดของบัญชีหนึ่ง ต้องไม่ลบแคชที่บัญชีอื่นยืนยันแล้ว', async (t) => {
  const app = await startApp(copyProject());
  t.after(() => app.stop('SIGKILL'));
  const a = await app.add('newquiz-a');
  const b = await app.add('newquiz-b');
  const jobA = await app.wait(a);
  const jobB = await app.wait(b);
  const pick = (job, suffix) => job.pending_quiz.quiz.map((q) => q.choice.find((c) => c.id.endsWith(suffix)).id);
  await app.api(`/jobs/${a}/answers`, 'POST', { answers: pick(jobA, '-0') });
  await app.wait(a);
  await app.api(`/jobs/${b}/answers`, 'POST', { answers: pick(jobB, '-1') });
  await app.wait(b);
  assert.equal((await app.state()).cache.cached_chapters, 3);
});

test('API ต้องมีรหัส Dashboard และลิงก์พร้อมรหัสตั้ง cookie ให้', async (t) => {
  const app = await startApp(copyProject());
  t.after(() => app.stop('SIGKILL'));
  const base = `http://127.0.0.1:${app.port}`;
  assert.equal((await fetch(`${base}/api/jobs`)).status, 401);
  assert.equal((await fetch(`${base}/?key=wrong`, { redirect: 'manual' })).status, 200);
  const res = await fetch(`${base}/?key=${'ef'.repeat(32)}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/');
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  assert.equal((await fetch(`${base}/api/jobs`, { headers: { Cookie: cookie.split(';')[0] } })).status, 200);
});

test('เปิดเซิร์ฟเวอร์ตัวที่สองบนโฟลเดอร์เดียวกันไม่ได้ และไม่กระทบงานที่กำลังทำ', async (t) => {
  const dir = copyProject();
  const app = await startApp(dir);
  t.after(() => app.stop('SIGKILL'));
  const id = await app.add('slow');
  await app.wait(id, ['RUNNING']);
  const second = spawn(process.execPath, ['server.js'], {
    cwd: dir, env: { ...process.env, PORT: String(await freePort()), MOCK_MODE: 'true', TOKEN_KEY: KEY },
  });
  t.after(() => second.kill('SIGKILL'));
  const code = await Promise.race([new Promise((r) => second.once('exit', r)), sleep(4000).then(() => 'still running')]);
  assert.equal(code, 1);
  assert.notEqual((await app.get(id)).status, 'PAUSED_VERIFY');
});

test('TOKEN_KEY ว่างใน environment ต้องไม่เขียนทับกุญแจใน .env', async (t) => {
  const dir = copyProject();
  fs.writeFileSync(path.join(dir, '.env'), `TOKEN_KEY=${KEY}\n`);
  const app = await startApp(dir, { TOKEN_KEY: '' });
  t.after(() => app.stop('SIGKILL'));
  assert.match(fs.readFileSync(path.join(dir, '.env'), 'utf8'), new RegExp(`^TOKEN_KEY=${KEY}$`, 'm'));
});

test('DAILY_REQUEST_LIMIT=0 หมายถึงไม่ให้ส่งคำขอเลย', async (t) => {
  const app = await startApp(copyProject(), { DAILY_REQUEST_LIMIT: '0' });
  t.after(() => app.stop('SIGKILL'));
  const id = await app.add('none');
  await sleep(4000);
  assert.equal((await app.get(id)).status, 'PENDING');
  assert.equal((await app.state()).queuePaused, true);
});

test('ข้อความตอนเริ่มบอกโหมดจริง ไม่ใช่ undefined', async (t) => {
  const app = await startApp(copyProject());
  t.after(() => app.stop('SIGKILL'));
  await sleep(200);
  assert.match(app.output, /MOCK_MODE=true/);
});
