// ค่าลับที่สร้างเองครั้งเดียวแล้วเก็บใน .env
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dotenv = require('dotenv');

const ENV_PATH = path.join(__dirname, '..', '.env');

/** คืนเลขฐานสิบหก 64 ตัว: จาก environment, จาก .env หรือสร้างใหม่ (ไม่เขียนทับค่าที่มีใน .env) */
function loadSecret(name) {
  const env = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
  let hex = (process.env[name] || '').trim() || (dotenv.parse(env)[name] || '').trim();
  if (!hex) {
    hex = crypto.randomBytes(32).toString('hex');
    const line = `${name}=${hex}`;
    const pattern = new RegExp(`^${name}=.*$`, 'm');
    const next = pattern.test(env)
      ? env.replace(pattern, line)
      : `${env}${env && !env.endsWith('\n') ? '\n' : ''}${line}\n`;
    fs.writeFileSync(ENV_PATH, next, { mode: 0o600 });
    fs.chmodSync(ENV_PATH, 0o600);
  }
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error(`${name} ใน .env ต้องเป็นเลขฐานสิบหก 64 ตัว`);
  process.env[name] = hex;
  return hex;
}

module.exports = { loadSecret };
