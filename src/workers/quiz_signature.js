// ปลายทางสลับลำดับตัวเลือกได้ จึงเรียงตาม id ก่อนทำลายเซ็นหรือส่งเข้าแคช
const { computeQuizSignature } = require('./quiz_answer_cache');

const canon = (quiz) => quiz.map((q) => ({
  ...q, choice: [...(q.choice || [])].sort((a, b) => String(a.id).localeCompare(String(b.id))),
}));
const signatureOf = (quiz) => computeQuizSignature(canon(quiz));

module.exports = { canon, signatureOf };
