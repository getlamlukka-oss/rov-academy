// โหมดจำลองผ่าน HTTP: เปิด API จำลอง แล้วชี้ Dashboard ไปที่นั่น (ค่าเหล่านี้ชนะ .env)
const PORT = Number(process.env.MOCK_API_PORT) || 4000;
process.env.MOCK_MODE = 'false';
process.env.TARGET_URL = `http://127.0.0.1:${PORT}`;

const { createMockApi } = require('./mock_api/server');

createMockApi().listen(PORT, '127.0.0.1', (err) => {
  if (err) throw err;
  console.log(`[MOCK API] พร้อมที่ http://127.0.0.1:${PORT}`);
  require('./server');
});
