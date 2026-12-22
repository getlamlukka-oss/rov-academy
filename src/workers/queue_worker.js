const path = require('path');
const { db, addLog, updateJob, isQueuePaused, setQueuePaused, decryptToken } = require('../db/database');
const { QuizAnswerCache } = require('./quiz_answer_cache');
const { canon, signatureOf } = require('./quiz_signature');
const mockData = require('./mock_data');
const { notifyJob } = require('../notify');
const {
  createClient, VerificationRequiredError, RateLimitedError, QuotaExceededError, TransientError, ENV, ENV_CODE,
} = require('./rov_client');

const POLL_MS = 3000;
const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS) || 3;
const RETRY_BASE_MS = Number(process.env.RETRY_BASE_MS) || 5000;
const REDEEM_HINT = 'ตรวจในเว็บว่าได้รับรางวัลแล้วหรือไม่ก่อนกด Retry';

// ใช้ตัวเดียวทั้งโปรแกรม และแยกไฟล์ตามสภาพแวดล้อม
const cache = new QuizAnswerCache({
  cachePath: path.join(__dirname, '..', 'db', ENV === 'live' ? 'quiz_cache.json' : `quiz_cache.${ENV}.json`),
});

let stopping = false;
class ShutdownError extends Error {}

/** จุดแบ่งขั้นตอน: ถ้ากำลังปิดโปรแกรม จะหยุดตรงนี้ ก่อนส่งคำขอถัดไป */
function step(job, text, level = 'INFO') {
  if (stopping) throw new ShutdownError();
  updateJob(job.id, { progress: text });
  addLog(text, level, job.id);
}

async function runChapter(job, client, chapterId, label) {
  step(job, `${label}: ดึงคำถาม`);
  const quiz = await client.fetchQuiz(chapterId);
  if (!quiz.length) throw new Error(`${label}: ไม่มีคำถาม`);

  const manual = job.manual[chapterId];
  const chosen = manual?.signature === signatureOf(quiz) ? manual.answers : null;
  const cached = chosen ? null : cache.getAnswers(chapterId, canon(quiz));
  const answers = chosen || cached;

  const askUser = (reason) => {
    // เก็บคำถามไว้ให้หน้าเว็บแสดงตัวเลือก — ระบบไม่เดาคำตอบ
    updateJob(job.id, { pending_quiz: JSON.stringify({ chapterId, quiz }) });
    throw new VerificationRequiredError(`${label} (${chapterId}): ${reason}`);
  };
  if (!answers) askUser('ไม่มีคำตอบในแคช กด "เลือกคำตอบ"');

  step(job, `${label}: ส่งคำตอบ ${answers.length} ข้อ${cached ? ' (จากแคช)' : ''}`);
  const result = await client.submitQuiz(chapterId, answers);
  delete job.manual[chapterId];
  updateJob(job.id, { manual_answers: JSON.stringify(job.manual) });

  if (result?.passed !== true) {
    // ลบเฉพาะเมื่อคำตอบที่ถูกปฏิเสธมาจากแคช คำตอบที่เลือกเองผิดต้องไม่ลบของที่ยืนยันแล้ว
    if (cached) cache.invalidate(chapterId);
    askUser('คำตอบไม่ผ่าน กรุณาเลือกใหม่');
  }
  if (cached) cache.recordHit(chapterId);
  else cache.setAnswers(chapterId, canon(quiz), answers);
  return answers.length;
}

async function redeem(job, client) {
  if (job.redeem_state === 'DONE') return;
  if (job.redeem_state === 'SENT') throw new VerificationRequiredError(`เคยส่งคำขอแลกรางวัลแล้ว — ${REDEEM_HINT}`);

  step(job, 'แลกรางวัล');
  // บันทึกก่อนส่ง: ถ้าโปรแกรมดับหรือ Timeout จะไม่แลกซ้ำเอง
  updateJob(job.id, { redeem_state: 'SENT' });
  let result;
  try {
    result = await client.redeemReward();
  } catch (err) {
    if (err.rejected) updateJob(job.id, { redeem_state: null });
    else err.message += ` — ${REDEEM_HINT}`;
    throw err;
  }
  if (result?.success === false) {
    updateJob(job.id, { redeem_state: null });
    throw new Error('ปลายทางไม่อนุมัติการแลกรางวัล');
  }
  // คำตอบรูปแบบอื่น = ไม่รู้ผล จึงคง SENT ไว้
  if (result?.success !== true) throw new Error(`ผลการแลกรางวัลไม่ชัดเจน — ${REDEEM_HINT}`);
  updateJob(job.id, { redeem_state: 'DONE' });
  addLog(`ได้รับ: ${result.reward || '-'}`, 'INFO', job.id);
}

async function runJob(job) {
  let token;
  try {
    token = decryptToken(job.token);
  } catch {
    throw new VerificationRequiredError('ถอดรหัส Token ไม่ได้ (TOKEN_KEY เปลี่ยน?) กรุณาอัปเดต Token');
  }
  const client = createClient(token);
  step(job, 'ดึงรายการบท');
  const chapters = await client.listChapters();
  if (!chapters.length) throw new Error('ไม่มีบทเรียนให้ทำ');

  updateJob(job.id, { chapters_total: chapters.length });
  let answered = 0;
  for (let i = 0; i < chapters.length; i++) {
    answered += await runChapter(job, client, chapters[i], `บทที่ ${i + 1}/${chapters.length}`);
    updateJob(job.id, { chapters_done: i + 1, answered });
  }
  const redeeming = job.mode === 'QUIZ_AND_REDEEM';
  if (redeeming) await redeem(job, client);
  if (ENV !== 'live') updateJob(job.id, { result: JSON.stringify(mockData.summary(answered, redeeming)) });
}

const notify = (id) => notifyJob(
  db.prepare('SELECT id, account_name, status, error_message FROM jobs WHERE id = ?').get(id),
  (message) => addLog(message, 'WARN', id),
);

async function processNext() {
  if (isQueuePaused()) return false;
  const job = db.prepare(`SELECT * FROM jobs WHERE status = 'PENDING' AND is_mock = ?
    AND (run_after IS NULL OR run_after <= ?) ORDER BY priority DESC, id LIMIT 1`).get(ENV_CODE, Date.now());
  if (!job) return false;
  job.manual = JSON.parse(job.manual_answers || '{}');

  updateJob(job.id, {
    status: 'RUNNING', error_message: null, pending_quiz: null, run_after: null,
    chapters_done: 0, chapters_total: 0, answered: 0, result: null,
  });
  addLog(`เริ่มงานของ "${job.account_name}" (${job.mode})`, 'INFO', job.id);

  try {
    await runJob(job);
    // งานเสร็จแล้วไม่ต้องเก็บ Token ต่อ
    updateJob(job.id, { status: 'COMPLETED', progress: 'เสร็จสิ้น', token: '' });
    addLog('งานสำเร็จ', 'INFO', job.id);
    notify(job.id);
  } catch (err) {
    if (err instanceof ShutdownError || err instanceof QuotaExceededError) {
      updateJob(job.id, { status: 'PENDING', progress: '' });
      if (err instanceof QuotaExceededError) {
        setQueuePaused(true);
        addLog(`${err.message} — หยุดคิว กด "เริ่มคิว" ในวันถัดไป`, 'WARN');
      } else {
        addLog('ปิดโปรแกรม: คืนงานเข้าคิว', 'WARN', job.id);
      }
      return true;
    }
    if (err instanceof TransientError) {
      const attempts = job.attempts + 1;
      const { redeem_state: redeemState } = db.prepare('SELECT redeem_state FROM jobs WHERE id = ?').get(job.id);
      updateJob(job.id, { attempts });
      // ผลแลกรางวัลไม่ชัด (SENT) ห้ามลองเองเด็ดขาด
      if (attempts < MAX_ATTEMPTS && redeemState !== 'SENT') {
        const delay = RETRY_BASE_MS * 2 ** (attempts - 1);
        updateJob(job.id, { status: 'PENDING', progress: '', run_after: Date.now() + delay, error_message: err.message });
        addLog(`${err.message} — ลองใหม่ครั้งที่ ${attempts + 1}/${MAX_ATTEMPTS} ในอีก ${Math.ceil(delay / 1000)} วินาที`, 'WARN', job.id);
        return true;
      }
    }
    const verify = err instanceof VerificationRequiredError;
    updateJob(job.id, { status: verify ? 'PAUSED_VERIFY' : 'FAILED', error_message: err.message });
    addLog(err.message, verify ? 'WARN' : 'ERROR', job.id);
    notify(job.id);
    if (err instanceof RateLimitedError) {
      setQueuePaused(true);
      addLog('หยุดทั้งคิวเพราะปลายทางจำกัดคำขอ กด "เริ่มคิว" เมื่อพร้อม', 'WARN');
    }
  }
  return true;
}

/** งาน RUNNING ที่ไม่มีใครทำอยู่ (โปรแกรมดับกลางคัน): ไม่รันซ้ำเอง */
function recoverStaleJobs() {
  for (const { id } of db.prepare("SELECT id FROM jobs WHERE status = 'RUNNING'").all()) {
    updateJob(id, { status: 'PAUSED_VERIFY', error_message: 'โปรแกรมหยุดระหว่างทำงาน ตรวจสอบแล้วกด Retry' });
    addLog('พบงานค้างจากรอบก่อน', 'WARN', id);
  }
}

function startWorker() {
  if (ENV !== 'live') {
    for (const { id, quiz, answers } of mockData.seed()) {
      if (!cache.getAnswers(id, canon(quiz))) cache.setAnswers(id, canon(quiz), answers);
    }
  }
  let timer;
  let current = Promise.resolve();

  // setTimeout ต่อเนื่อง = ไม่มีรอบซ้อนกัน จึงทำทีละรายการเสมอ
  const run = async () => {
    let worked = false;
    try {
      recoverStaleJobs();
      worked = await processNext();
    } catch (err) {
      console.error('Worker error:', err.message);
    }
    if (!stopping) timer = setTimeout(tick, worked ? 0 : POLL_MS);
  };
  const tick = () => { current = run(); };
  tick();

  /** หยุดรับงาน และรอขั้นตอนที่กำลังทำให้จบ */
  return function stop() {
    stopping = true;
    clearTimeout(timer);
    return current;
  };
}

module.exports = { startWorker, cache };
