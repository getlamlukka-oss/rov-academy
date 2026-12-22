// ตั้งค่าแจ้งเตือน: npm run telegram
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const dotenv = require('dotenv');
const { call, validToken } = require('./src/notify');

const ENV_PATH = path.join(__dirname, '.env');
const readEnv = () => (fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '');

function save(name, value) {
  const env = readEnv();
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  const line = `${name}=${value}`;
  const next = pattern.test(env) ? env.replace(pattern, line) : `${env}${env && !env.endsWith('\n') ? '\n' : ''}${line}\n`;
  fs.writeFileSync(ENV_PATH, next, { mode: 0o600 });
  fs.chmodSync(ENV_PATH, 0o600);
}

const ask = (question) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(question, (answer) => { rl.close(); resolve(answer.trim()); });
});

async function main() {
  let token = (dotenv.parse(readEnv()).TELEGRAM_BOT_TOKEN || '').trim();
  if (!validToken(token)) {
    console.log('1) ใน Telegram คุยกับ @BotFather พิมพ์ /newbot แล้วทำตามขั้นตอน');
    console.log('2) คัดลอก Token ที่ได้มาวางด้านล่าง (ห้ามส่งให้ใคร หรือแคปจอ)');
    token = await ask('Token: ');
    if (!validToken(token)) throw new Error('รูปแบบ Token ไม่ถูกต้อง');
    save('TELEGRAM_BOT_TOKEN', token);
  }
  const updates = await call(token, 'getUpdates', {});
  const chats = new Map(updates.map((u) => u.message?.chat).filter((c) => c?.type === 'private').map((c) => [c.id, c]));
  if (chats.size !== 1) {
    throw new Error(chats.size
      ? 'มีหลายคนคุยกับบอตนี้ ให้ใส่ TELEGRAM_CHAT_ID ใน .env เอง'
      : 'ยังไม่เห็นข้อความ: เปิดแชทกับบอตของคุณ กด Start แล้วรัน npm run telegram อีกครั้ง');
  }
  const [chat] = chats.values();
  save('TELEGRAM_CHAT_ID', chat.id);
  await call(token, 'sendMessage', { chat_id: String(chat.id), text: '🔔 เชื่อมต่อ Queue Lab สำเร็จ' });
  console.log(`ส่งข้อความทดสอบถึง "${chat.first_name || chat.id}" แล้ว ปิดแล้วเปิดเซิร์ฟเวอร์ใหม่เพื่อเริ่มใช้`);
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
