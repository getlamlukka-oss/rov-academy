const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const db = new Database(path.join(__dirname, 'database.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('secure_delete = ON');

// ---------------------------------------------------------------------------
// เข้ารหัส Token (AES-256-GCM) กุญแจอยู่ใน .env
// ---------------------------------------------------------------------------
const ENV_PATH = path.join(__dirname, '..', '..', '.env');

function loadKey() {
  let hex = (process.env.TOKEN_KEY || '').trim();
  if (!hex) {
    // รันครั้งแรก: สร้างกุญแจแล้วบันทึกลง .env
    hex = crypto.randomBytes(32).toString('hex');
    const env = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
    const line = `TOKEN_KEY=${hex}`;
    const next = /^TOKEN_KEY=.*$/m.test(env)
      ? env.replace(/^TOKEN_KEY=.*$/m, line)
      : `${env}${env && !env.endsWith('\n') ? '\n' : ''}${line}\n`;
    fs.writeFileSync(ENV_PATH, next, { mode: 0o600 });
    fs.chmodSync(ENV_PATH, 0o600);
    process.env.TOKEN_KEY = hex;
  }
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('TOKEN_KEY ใน .env ต้องเป็นเลขฐานสิบหก 64 ตัว');
  return Buffer.from(hex, 'hex');
}

const KEY = loadKey();
const PREFIX = 'enc1:';

function encryptToken(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

function decryptToken(stored) {
  if (!stored.startsWith(PREFIX)) throw new Error('รูปแบบ Token ไม่ถูกต้อง');
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// โครงสร้างฐานข้อมูล: เพิ่มขั้นใหม่ต่อท้าย MIGRATIONS เท่านั้น ห้ามแก้ของเดิม
// แคชคำตอบอยู่ในไฟล์ JSON (src/workers/quiz_answer_cache.js) จึงไม่มีตาราง quiz_cache
// ---------------------------------------------------------------------------
const MIGRATIONS = [
  // 1: โครงสร้างเริ่มต้น (IF NOT EXISTS รองรับฐานข้อมูลที่สร้างก่อนมีเลขเวอร์ชัน)
  () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_name TEXT NOT NULL,
        token TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('QUIZ_ONLY','QUIZ_AND_REDEEM')),
        status TEXT NOT NULL DEFAULT 'PENDING'
          CHECK (status IN ('PENDING','RUNNING','PAUSED_VERIFY','COMPLETED','FAILED')),
        progress TEXT NOT NULL DEFAULT '',
        error_message TEXT,
        redeem_state TEXT CHECK (redeem_state IN ('SENT','DONE')),
        is_mock INTEGER NOT NULL,
        pending_quiz TEXT,
        manual_answers TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
      );
      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER,
        message TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT 'INFO' CHECK (level IN ('INFO','WARN','ERROR')),
        timestamp TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  },
  // 2: เข้ารหัส Token ที่เคยเก็บเป็นข้อความธรรมดา
  () => {
    const update = db.prepare('UPDATE jobs SET token = ? WHERE id = ?');
    for (const { id, token } of db.prepare("SELECT id, token FROM jobs WHERE token != ''").all()) {
      update.run(encryptToken(token), id);
    }
  },
  // 3: ลองใหม่อัตโนมัติ และลำดับความสำคัญ
  () => db.exec(`
    ALTER TABLE jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE jobs ADD COLUMN run_after INTEGER;
    ALTER TABLE jobs ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
  `),
  // 4: ความคืบหน้าและสรุปผลของรอบล่าสุด
  () => db.exec(`
    ALTER TABLE jobs ADD COLUMN chapters_done INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE jobs ADD COLUMN chapters_total INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE jobs ADD COLUMN answered INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE jobs ADD COLUMN result TEXT;
  `),
];

function migrate() {
  const from = db.pragma('user_version', { simple: true });
  if (from > MIGRATIONS.length) throw new Error('ฐานข้อมูลใหม่กว่าโปรแกรม กรุณาอัปเดตโปรแกรม');
  for (let version = from; version < MIGRATIONS.length; version++) {
    db.transaction(() => {
      MIGRATIONS[version]();
      db.pragma(`user_version = ${version + 1}`);
    })();
  }
  // ล้างข้อความเดิมที่อาจค้างในไฟล์ WAL
  if (from < MIGRATIONS.length) db.pragma('wal_checkpoint(TRUNCATE)');
}
migrate();

const MAX_LOGS = 1000;

function addLog(message, level = 'INFO', jobId = null) {
  db.prepare('INSERT INTO logs (job_id, message, level) VALUES (?, ?, ?)').run(jobId, message, level);
  db.prepare('DELETE FROM logs WHERE id <= (SELECT MAX(id) FROM logs) - ?').run(MAX_LOGS);
  console.log(`[${level}]${jobId ? ` #${jobId}` : ''} ${message}`);
}

const JOB_COLUMNS = ['status', 'progress', 'error_message', 'token', 'redeem_state', 'pending_quiz', 'manual_answers',
  'attempts', 'run_after', 'priority', 'mode', 'chapters_done', 'chapters_total', 'answered', 'result'];

function updateJob(id, fields) {
  const set = Object.keys(fields).filter((k) => JOB_COLUMNS.includes(k)).map((k) => `${k} = @${k}`).join(', ');
  db.prepare(`UPDATE jobs SET ${set}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = @id`)
    .run({ ...fields, ...(fields.token && { token: encryptToken(fields.token) }), id });
}

/** นับคำขอรายวัน (ตามวันที่ UTC) คืน false เมื่อครบเพดาน */
function takeRequestQuota(scope, limit) {
  const key = `requests:${scope}:${new Date().toISOString().slice(0, 10)}`;
  const used = Number(db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || 0);
  if (used >= limit) return false;
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(used + 1));
  db.prepare("DELETE FROM settings WHERE key LIKE 'requests:%' AND key < ? AND key LIKE ?").run(key, `requests:${scope}:%`);
  return true;
}

function isQueuePaused() {
  return db.prepare("SELECT value FROM settings WHERE key = 'queue_paused'").get()?.value === '1';
}

function setQueuePaused(paused) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('queue_paused', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(paused ? '1' : '0');
}

module.exports = {
  db, addLog, updateJob, isQueuePaused, setQueuePaused, takeRequestQuota, encryptToken, decryptToken,
};
