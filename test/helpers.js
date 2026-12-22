const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const KEY = 'ab'.repeat(32);
const DASH = 'ef'.repeat(32);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

/** สำเนาโปรเจกต์ชั่วคราว (ไม่มีฐานข้อมูล แคช หรือ .env ของจริง) */
function copyProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rovq-'));
  for (const name of ['server.js', 'sim.js', 'telegram.js', 'package.json', 'src', 'public', 'mock_api']) {
    fs.cpSync(path.join(ROOT, name), path.join(dir, name), {
      recursive: true,
      filter: (p) => !/database\.sqlite|quiz_cache.*\.json/.test(p),
    });
  }
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  return dir;
}

async function startApp(dir, env = {}, script = 'server.js') {
  const port = await freePort();
  const proc = spawn(process.execPath, [script], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), DELAY_MS: '1', MOCK_MODE: 'true', TOKEN_KEY: KEY, RETRY_BASE_MS: '100', DASHBOARD_KEY: DASH, ...env },
  });
  const app = { proc, port, output: '' };
  proc.stdout.on('data', (d) => (app.output += d));
  proc.stderr.on('data', (d) => (app.output += d));

  app.api = async (url, method = 'GET', body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${url}`, {
      method,
      headers: { 'X-Dashboard-Key': DASH, ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  app.add = async (token, mode = 'QUIZ_ONLY') => (await app.api('/jobs', 'POST',
    { account_name: token.replace('SECRET', 'acct'), token, mode })).data.id;
  app.state = async () => (await app.api('/jobs')).data;
  app.get = async (id) => (await app.state()).jobs.find((j) => j.id === id);
  app.wait = async (id, statuses = ['COMPLETED', 'FAILED', 'PAUSED_VERIFY']) => {
    for (const end = Date.now() + 40000; Date.now() < end; await sleep(100)) {
      const job = await app.get(id);
      if (statuses.includes(job.status)) return job;
    }
    throw new Error(`timeout job ${id}\n${app.output.slice(-1000)}`);
  };
  app.stop = async (signal = 'SIGTERM') => {
    if (proc.exitCode !== null || proc.signalCode) return proc.exitCode;
    const done = new Promise((resolve) => proc.once('exit', resolve));
    proc.kill(signal);
    return done;
  };

  for (let i = 0; i < 100; i++) {
    try {
      await app.api('/jobs');
      return app;
    } catch {
      await sleep(100);
    }
  }
  proc.kill();
  throw new Error(`เซิร์ฟเวอร์ไม่ขึ้น: ${app.output}`);
}

module.exports = { ROOT, KEY, sleep, freePort, copyProject, startApp };
