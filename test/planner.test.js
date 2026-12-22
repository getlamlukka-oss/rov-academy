const test = require('node:test');
const assert = require('node:assert/strict');
const { plan } = require('../public/planner');

const box = (want, silver = 90, gold = 30) => ({ name: 'box', silver, gold, want });

test('ได้เท่าที่ต้องการเมื่อแต้มพอ และบอกแต้มเหลือ', () => {
  const r = plan(810, 304, [box(3)]);
  assert.deepEqual([r.items[0].got, r.silverLeft, r.goldLeft], [3, 540, 214]);
});

test('จัดตามลำดับ: รายการบนได้ก่อน รายการล่างได้จากแต้มที่เหลือ พร้อมบอกว่าขาดเท่าไร', () => {
  const r = plan(810, 304, [box(8), box(4, 60, 20)]);
  assert.equal(r.items[0].got, 8);
  assert.deepEqual([r.items[1].got, r.items[1].shortSilver, r.items[1].shortGold], [1, 150, 16]);
  assert.deepEqual([r.silverLeft, r.goldLeft], [30, 44]);
});

test('แต้มชนิดใดหมดก่อนก็หยุด', () => {
  const r = plan(1000, 40, [box(5)]);
  assert.deepEqual([r.items[0].got, r.items[0].shortSilver, r.items[0].shortGold], [1, 0, 110]);
});

test('ค่าว่าง ติดลบ หรือไม่ใช่ตัวเลข นับเป็น 0 และราคา 0 ทั้งคู่ไม่ถูกคิด', () => {
  const r = plan('', '-5', [box('abc'), box(3, 0, 0)]);
  assert.deepEqual([r.silverLeft, r.goldLeft, r.items[0].got, r.items[1].got], [0, 0, 0, 0]);
});
