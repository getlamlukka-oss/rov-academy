// ข้อมูลจำลองที่ใช้ร่วมกันระหว่าง Mock ในโปรเซส และ mock_api/server.js
// ตัวเลือกแรกของแต่ละข้อคือคำตอบที่ถูก (ลำดับถูกสลับก่อนส่งออก)
const CHAPTERS = {
  'chapter-1': [
    ['แผนที่หลักแบบ 5v5 มีกี่เลน?', '3', '2', '4'],
    ['ทีมในโหมด 5v5 มีผู้เล่นกี่คน?', '5', '3', '6'],
    ['ต้องทำลายสิ่งใดจึงชนะเกม?', 'ป้อมหลัก', 'ป่า', 'ร้านค้า'],
    ['RoV เป็นเกมประเภทใด?', 'MOBA', 'FPS', 'RPG'],
    ['ตำแหน่งใดเดินป่าเป็นหลัก?', 'จังเกิล', 'ซัพพอร์ต', 'แครี่'],
  ],
  'chapter-2': [
    ['ซื้อไอเทมด้วยอะไร?', 'ทอง', 'เพชร', 'คูปอง'],
    ['ฮีโร่สายใดเน้นรับความเสียหาย?', 'แทงก์', 'เมจ', 'แอสซาซิน'],
    ['ป้อมโจมตีใครเป็นอันดับแรกตามปกติ?', 'มินเนี่ยน', 'ฮีโร่', 'มอนสเตอร์ป่า'],
    ['สกิลไม้ตายเรียกว่าอะไร?', 'อัลติเมท', 'พาสซีฟ', 'ออร่า'],
    ['แผนที่เล็กบนจอใช้ทำอะไร?', 'ดูตำแหน่งในสนาม', 'ซื้อสกิน', 'เปลี่ยนฮีโร่'],
  ],
  // บทที่ไม่มีในแคช ใช้ทดสอบการเลือกคำตอบเอง
  'chapter-new': [
    ['(บทใหม่) เลนกลางอยู่ตรงไหนของแผนที่?', 'ตรงกลาง', 'ขอบบน', 'ขอบล่าง'],
    ['(บทใหม่) ครีปคืออะไร?', 'มินเนี่ยนในเลน', 'ไอเทม', 'สกิน'],
  ],
};

const quiz = (chapterId) => CHAPTERS[chapterId].map(([question, ...options], i) => {
  const choice = options.map((text, j) => ({ id: `${chapterId}-q${i + 1}-${j}`, text }));
  choice.push(...choice.splice(0, (i % 3) + 1));
  return { id: `${chapterId}-q${i + 1}`, question, choice };
});
const answers = (chapterId) => CHAPTERS[chapterId].map((_, i) => `${chapterId}-q${i + 1}-0`);
const chapterList = (token) => (/newquiz/i.test(token) ? ['chapter-1', 'chapter-new'] : ['chapter-1', 'chapter-2']);
const passed = (chapterId, given) => Boolean(CHAPTERS[chapterId]) &&
  JSON.stringify(given) === JSON.stringify(answers(chapterId));
const seed = () => ['chapter-1', 'chapter-2'].map((id) => ({ id, quiz: quiz(id), answers: answers(id) }));

/** แต้มและรางวัลสมมติสำหรับแสดงผล (เฉพาะ MOCK/SIM) */
function summary(answered, redeem) {
  const wallet = { silver: answered * 5, gold: answered };
  const earned = { ...wallet };
  const items = !redeem ? [] : [
    ['ตั๋วสุ่มทดลอง', 'silver', 30],
    ['บัตรโบนัสทดลอง (1 วัน)', 'silver', 12],
    ['กล่องสุ่มทดลอง', 'gold', 200],
  ].map(([name, currency, cost]) => {
    const ok = wallet[currency] >= cost;
    if (ok) wallet[currency] -= cost;
    return { name, currency, cost, ok };
  });
  return { answered, ...earned, items, at: new Date().toISOString() };
}

module.exports = { quiz, chapterList, passed, seed, summary };
