const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { copyProject, startApp } = require('./helpers');

test('HTTP adapter กับเซิร์ฟเวอร์ปลอมในเครื่อง', async (t) => {
  const seen = [];
  let status = 200;
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push({ auth: req.headers.authorization, cookie: req.headers.cookie });
      const send = (code, data) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (status !== 200) return send(status, {});
      if (req.url === '/api/chapters') return send(200, { chapters: [{ id: 7 }] });
      if (req.url.startsWith('/api/quiz?')) {
        return send(200, { quiz: [{ id: 1, question: 'Q', choice: [{ id: 10, text: 'a' }, { id: 11, text: 'b' }] }] });
      }
      if (req.url === '/api/quiz/submit') return send(200, { passed: JSON.parse(body).answers[0] === 11 });
      send(200, { success: true, reward: 'r' });
    });
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));

  const dir = copyProject();
  const client = path.join(dir, 'src', 'workers', 'rov_client.js');
  fs.writeFileSync(client, fs.readFileSync(client, 'utf8')
    .replace('ENDPOINTS_CONFIGURED = false', 'ENDPOINTS_CONFIGURED = true'));
  const app = await startApp(dir, { MOCK_MODE: 'false', TARGET_URL: `http://127.0.0.1:${fake.address().port}` });
  t.after(async () => { await app.stop('SIGKILL'); fake.close(); });

  const id = await app.add('abc123', 'QUIZ_AND_REDEEM');
  assert.equal((await app.wait(id)).status, 'PAUSED_VERIFY');
  await app.api(`/jobs/${id}/answers`, 'POST', { answers: ['11'] });
  assert.equal((await app.wait(id)).status, 'COMPLETED');
  assert.equal(seen.at(-1).auth, 'Bearer abc123');
  assert.equal((await app.wait(await app.add('sid=1; a=b'))).status, 'COMPLETED');
  assert.equal(seen.at(-1).cookie, 'sid=1; a=b');

  for (const [code, expected] of [[401, 'PAUSED_VERIFY'], [302, 'PAUSED_VERIFY'], [500, 'FAILED'], [429, 'PAUSED_VERIFY']]) {
    status = code;
    assert.equal((await app.wait(await app.add('t'))).status, expected, `HTTP ${code}`);
  }
  assert.equal((await app.state()).queuePaused, true);
});
