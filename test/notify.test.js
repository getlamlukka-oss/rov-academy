const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { sleep, copyProject, startApp } = require('./helpers');

const BOT = '123456:TEST-bot_token';

/** Telegram ปลอมบน loopback */
async function fakeTelegram(t, { status = 200, updates = [] } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      calls.push({ url: req.url, body: body ? JSON.parse(body) : null });
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: status === 200, result: req.url.endsWith('/getUpdates') ? updates : {} }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { calls, url: `http://127.0.0.1:${server.address().port}` };
}

const env = (fake) => ({ TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: '42', TELEGRAM_API_URL: fake.url });
const waitFor = async (check) => {
  for (let i = 0; i < 100 && !check(); i++) await sleep(100);
  assert.ok(check());
};

test('แจ้งผลเมื่องานสำเร็จและเมื่อหยุดรอ โดยปิดบังชื่อ และไม่ส่ง Token ของบัญชี', async (t) => {
  const fake = await fakeTelegram(t);
  const app = await startApp(copyProject(), env(fake));
  t.after(() => app.stop('SIGKILL'));
  await app.add('SECRET-account-token');
  await app.add('expired');
  await waitFor(() => fake.calls.length >= 2);
  const [done, paused] = fake.calls;
  assert.equal(done.url, `/bot${BOT}/sendMessage`);
  assert.equal(done.body.chat_id, '42');
  assert.match(done.body.text, /สำเร็จ/);
  assert.match(done.body.text, /acc••••en/);
  assert.match(paused.body.text, /รอ/);
  assert.ok(!JSON.stringify(fake.calls.map((c) => c.body)).includes('SECRET-account-token'));
});

test('Telegram ล่มไม่ทำให้คิวพัง และ Token ของบอตไม่ลง Log', async (t) => {
  const fake = await fakeTelegram(t, { status: 500 });
  const app = await startApp(copyProject(), env(fake));
  t.after(() => app.stop('SIGKILL'));
  const a = await app.add('one');
  const b = await app.add('two');
  assert.equal((await app.wait(a)).status, 'COMPLETED');
  assert.equal((await app.wait(b)).status, 'COMPLETED');
  await waitFor(() => /Telegram/.test(app.output));
  assert.ok(!app.output.includes(BOT));
});

test('npm run telegram: รับ Token หา chat id บันทึกลง .env และส่งข้อความทดสอบ', async (t) => {
  const fake = await fakeTelegram(t, { updates: [{ message: { chat: { id: 77, type: 'private', first_name: 'Me' } } }] });
  const dir = copyProject();
  fs.writeFileSync(path.join(dir, '.env'), 'PORT=3000\n');
  const clean = { ...process.env, TELEGRAM_API_URL: fake.url };
  delete clean.TELEGRAM_BOT_TOKEN;
  delete clean.TELEGRAM_CHAT_ID;
  const proc = spawn(process.execPath, ['telegram.js'], { cwd: dir, env: clean });
  t.after(() => proc.kill('SIGKILL'));
  proc.stdin.end(`${BOT}\n`);
  assert.equal(await new Promise((resolve) => proc.once('exit', resolve)), 0);
  const saved = fs.readFileSync(path.join(dir, '.env'), 'utf8');
  assert.match(saved, /^PORT=3000$/m);
  assert.match(saved, new RegExp(`^TELEGRAM_BOT_TOKEN=${BOT}$`, 'm'));
  assert.match(saved, /^TELEGRAM_CHAT_ID=77$/m);
  assert.ok(fake.calls.some((c) => c.url.endsWith('/sendMessage') && String(c.body.chat_id) === '77'));
});
