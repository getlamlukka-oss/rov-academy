// แจ้งผลผ่าน Telegram Bot API (ปิดอยู่จนกว่าจะตั้ง TELEGRAM_BOT_TOKEN และ TELEGRAM_CHAT_ID)
const axios = require('axios');

const OFFICIAL = 'https://api.telegram.org';

// เปลี่ยนปลายทางได้เฉพาะ loopback (ใช้ทดสอบ) กัน Token ของบอตถูกส่งไปที่อื่น
const apiBase = () => {
  const url = process.env.TELEGRAM_API_URL || '';
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(url) ? url : OFFICIAL;
};

const validToken = (token) => /^\d+:[\w-]+$/.test(token);

async function call(token, method, body) {
  try {
    const { data } = await axios.post(`${apiBase()}/bot${token}/${method}`, body, { timeout: 10000, maxRedirects: 0 });
    return data.result;
  } catch (err) {
    // ข้อความ error ของ axios อาจมี URL ที่มี Token จึงส่งต่อแค่สถานะ
    throw new Error(err.response ? `HTTP ${err.response.status}` : 'เชื่อมต่อไม่ได้');
  }
}

const mask = (name) => (name.length > 5 ? `${name.slice(0, 3)}••••${name.slice(-2)}` : `${name.slice(0, 1)}••••`);

const TITLES = { COMPLETED: '✅ งานสำเร็จ', FAILED: '❌ งานล้มเหลว', PAUSED_VERIFY: '⏸ งานหยุดรอคุณ' };

/** ไม่ต้องรอผล: ส่งไม่ได้ก็ไม่กระทบคิว */
function notifyJob(job, onError) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chat = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!TITLES[job.status] || !validToken(token) || !chat) return;
  const text = [`${TITLES[job.status]} #${job.id} ${mask(job.account_name)}`, (job.error_message || '').slice(0, 200)]
    .filter(Boolean).join('\n');
  call(token, 'sendMessage', { chat_id: chat, text }).catch((err) => onError(`แจ้ง Telegram ไม่สำเร็จ: ${err.message}`));
}

module.exports = { notifyJob, call, validToken };
