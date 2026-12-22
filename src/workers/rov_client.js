// ============================================================================
// ENDPOINTS — ค่าด้านล่างเป็น "ตัวอย่าง" ยังไม่ได้ยืนยันกับเว็บจริง
// แก้ให้ตรงกับ API ที่คุณได้รับอนุญาตให้ใช้ และแก้การแปลงข้อมูลใน createHttpAdapter ให้ตรงกัน
// ============================================================================
const ENDPOINTS = {
  chapters: '/api/chapters',    // GET  -> { chapters: [{ id }] }
  quiz: '/api/quiz',            // GET  ?chapterId= -> { quiz: [{ id, question, choice: [{ id, text }] }] }
  submit: '/api/quiz/submit',   // POST { chapterId, answers: [choiceId] } -> { passed: boolean }
  redeem: '/api/reward/redeem', // POST -> { success: boolean, reward: string }
};
// ตั้งเป็น true หลังตรวจ ENDPOINTS แล้วเท่านั้น (กันการส่ง Token ไปยัง URL ที่เดา)
const ENDPOINTS_CONFIGURED = false;
const REQUEST_TIMEOUT_MS = 15000;
const MIN_DELAY_MS = 500;
const USER_AGENT = 'RovQueueDashboard/1.0';
// ============================================================================

const axios = require('axios');
const { takeRequestQuota } = require('../db/database');
const mockData = require('./mock_data');

/** ต้องให้ผู้ใช้จัดการเอง -> PAUSED_VERIFY */
class VerificationRequiredError extends Error {}
/** ถูกจำกัดคำขอ / เจอ CAPTCHA -> หยุดทั้งคิว */
class RateLimitedError extends VerificationRequiredError {}
/** ครบเพดานคำขอต่อวันของเราเอง -> หยุดคิว งานกลับไปรอ */
class QuotaExceededError extends Error {}
/** ปัญหาชั่วคราว (5xx/เครือข่าย) -> ลองใหม่แบบ backoff ได้ */
class TransientError extends Error {}

const MOCK_MODE = String(process.env.MOCK_MODE).trim().toLowerCase() !== 'false';
const TARGET_URL = process.env.TARGET_URL || 'https://academy.rov.in.th';
const DELAY_MS = Math.max(Number(process.env.DELAY_MS) || 1500, MIN_DELAY_MS);
const limitSetting = (process.env.DAILY_REQUEST_LIMIT || '').trim();
const DAILY_REQUEST_LIMIT = /^\d+$/.test(limitSetting) ? Number(limitSetting) : 500; // 0 = ไม่ส่งเลย

const isLoopback = ['127.0.0.1', 'localhost'].includes(new URL(TARGET_URL).hostname);
/** mock = ในโปรเซส, sim = API จำลองในเครื่อง, live = ปลายทางจริง (ล็อกอยู่) */
const ENV = MOCK_MODE ? 'mock' : isLoopback ? 'sim' : 'live';
/** เก็บในคอลัมน์ jobs.is_mock: งานจะรันเฉพาะในสภาพแวดล้อมที่สร้างมันเท่านั้น */
const ENV_CODE = { live: 0, mock: 1, sim: 2 }[ENV];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let lastRequestAt = 0;
/** เว้นอย่างน้อย DELAY_MS ระหว่างคำขอทุกครั้ง (รวมข้ามงาน) */
async function rateLimit() {
  const wait = lastRequestAt + DELAY_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
  if (!takeRequestQuota(ENV, DAILY_REQUEST_LIMIT)) {
    // ยังไม่ได้ส่งคำขอ จึงถือว่า rejected
    throw Object.assign(new QuotaExceededError(`ครบเพดาน ${DAILY_REQUEST_LIMIT} คำขอของวันนี้`), { rejected: true });
  }
}

/** rejected = ปลายทางปฏิเสธก่อนประมวลผลแน่นอน (ใช้ตัดสินเรื่องการแลกซ้ำ) */
const rejected = (error) => Object.assign(error, { rejected: true });

// ---------------------------------------------------------------------------
// Mock adapter — ใส่คำใน Token เพื่อจำลองสถานการณ์:
//   expired, verify, captcha, fail, flaky, redeemtimeout, newquiz
// ---------------------------------------------------------------------------
const flakyDone = new Set();

function createMockAdapter(token) {
  const request = async () => {
    await rateLimit();
    if (/expired/i.test(token)) throw rejected(new VerificationRequiredError('Token หมดอายุ (จำลอง)'));
    if (/verify/i.test(token)) throw rejected(new VerificationRequiredError('ปลายทางต้องการยืนยันตัวตน (จำลอง)'));
    if (/captcha/i.test(token)) throw rejected(new RateLimitedError('พบ CAPTCHA/จำกัดคำขอ (จำลอง)'));
    if (/fail/i.test(token)) throw new TransientError('ปลายทางตอบกลับ HTTP 500 (จำลอง)');
    if (/flaky/i.test(token) && !flakyDone.has(token)) {
      flakyDone.add(token);
      throw new TransientError('ปลายทางตอบกลับ HTTP 503 ชั่วคราว (จำลอง)');
    }
  };
  return {
    async listChapters() {
      await request();
      return mockData.chapterList(token);
    },
    async fetchQuiz(chapterId) {
      await request();
      return mockData.quiz(chapterId);
    },
    async submitQuiz(chapterId, answers) {
      await request();
      return { passed: mockData.passed(chapterId, answers) };
    },
    async redeemReward() {
      await request();
      if (/redeemtimeout/i.test(token)) throw new TransientError('หมดเวลารอผลการแลกรางวัล (จำลอง)');
      return { success: true, reward: 'ของรางวัลจำลอง' };
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP adapter (ใช้เมื่อ MOCK_MODE=false)
// ---------------------------------------------------------------------------
function authHeaders(token) {
  const value = token.trim();
  if (/^cookie:/i.test(value)) return { Cookie: value.slice(7).trim() };
  if (/^bearer\s/i.test(value)) return { Authorization: value };
  if (value.includes(';') || /^[\w.-]+=[^=]/.test(value)) return { Cookie: value };
  return { Authorization: `Bearer ${value}` };
}

function createHttpAdapter(token) {
  // API จำลองในเครื่องใช้ได้เลย ส่วนปลายทางอื่นยังต้องตั้งค่าก่อน
  if (!ENDPOINTS_CONFIGURED && !isLoopback) {
    throw new Error('ยังไม่ได้ตั้งค่า Endpoint จริง: แก้ ENDPOINTS และ ENDPOINTS_CONFIGURED ใน src/workers/rov_client.js');
  }
  if (new URL(TARGET_URL).protocol !== 'https:' && !isLoopback) {
    throw new Error('TARGET_URL ต้องเป็น https');
  }

  const http = axios.create({
    baseURL: TARGET_URL,
    timeout: REQUEST_TIMEOUT_MS,
    maxRedirects: 0, // ไม่ตาม redirect: กัน Token รั่วไปโดเมนอื่น
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...authHeaders(token) },
    validateStatus: () => true,
    ...(isLoopback && { proxy: false }),
  });

  async function request(config) {
    await rateLimit();
    let res;
    try {
      res = await http.request(config);
    } catch (err) {
      throw new TransientError(`เชื่อมต่อปลายทางไม่สำเร็จ (${err.code || err.message})`);
    }
    const body = typeof res.data === 'string' ? res.data : '';
    // ไม่พยายามแก้หรือเลี่ยง — หยุดให้ผู้ใช้จัดการเอง
    if (res.status === 429 || res.data?.captcha || /captcha/i.test(body)) {
      const error = new RateLimitedError(`ถูกจำกัดคำขอหรือพบ CAPTCHA (HTTP ${res.status})`);
      throw res.status === 429 ? rejected(error) : error;
    }
    if (res.status === 401 || res.status === 403) {
      throw rejected(new VerificationRequiredError(`Token หมดอายุหรือต้องยืนยันตัวตน (HTTP ${res.status})`));
    }
    const isHtml = String(res.headers['content-type'] || '').includes('text/html');
    if ((res.status >= 300 && res.status < 400) || res.data?.verification_required || (res.status < 300 && isHtml)) {
      throw new VerificationRequiredError(`ปลายทางต้องการยืนยันตัวตน (HTTP ${res.status})`);
    }
    if (res.status >= 500) throw new TransientError(`ปลายทางตอบกลับ HTTP ${res.status}`);
    if (res.status >= 400) throw new Error(`ปลายทางตอบกลับ HTTP ${res.status}`);
    return res.data;
  }

  // แคชคำตอบรับเฉพาะ id แบบ string จึงแปลงตอนรับ และแปลงกลับเป็นชนิดเดิมตอนส่ง
  const originalIds = new Map();

  return {
    async listChapters() {
      const data = await request({ url: ENDPOINTS.chapters });
      if (!Array.isArray(data?.chapters)) throw new Error('รูปแบบรายการบทไม่ถูกต้อง');
      return data.chapters.map((c) => String(c.id));
    },
    async fetchQuiz(chapterId) {
      const data = await request({ url: ENDPOINTS.quiz, params: { chapterId } });
      if (!Array.isArray(data?.quiz)) throw new Error('รูปแบบคำถามไม่ถูกต้อง');
      return data.quiz.map((q) => ({
        id: q.id,
        question: q.question,
        choice: (q.choice || []).map((c) => {
          originalIds.set(String(c.id), c.id);
          return { id: String(c.id), text: c.text ?? String(c.id) };
        }),
      }));
    },
    submitQuiz(chapterId, answers) {
      return request({
        method: 'POST',
        url: ENDPOINTS.submit,
        data: { chapterId, answers: answers.map((id) => originalIds.get(id) ?? id) },
      });
    },
    redeemReward() {
      return request({ method: 'POST', url: ENDPOINTS.redeem });
    },
  };
}

const createClient = (token) => (MOCK_MODE ? createMockAdapter(token) : createHttpAdapter(token));

module.exports = {
  createClient, VerificationRequiredError, RateLimitedError, QuotaExceededError, TransientError,
  ENV, ENV_CODE, DELAY_MS,
};
