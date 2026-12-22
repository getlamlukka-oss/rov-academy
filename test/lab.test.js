const test = require('node:test');
const assert = require('node:assert/strict');
const { sleep, copyProject, startApp } = require('./helpers');

test('พักงานไว้ เปลี่ยนโหมด กดเริ่ม แล้วได้ความคืบหน้าและสรุปผล', async (t) => {
  const app = await startApp(copyProject());
  t.after(() => app.stop('SIGKILL'));
  const add = async (name) => (await app.api('/jobs', 'POST',
    { account_name: name, token: name, mode: 'QUIZ_ONLY', hold: true })).data.id;
  const first = await add('one');
  const second = await add('two');
  await sleep(3500);
  assert.equal((await app.get(first)).status, 'PENDING');

  assert.equal((await app.api(`/jobs/${first}/mode`, 'PUT', { mode: 'QUIZ_AND_REDEEM' })).status, 200);
  assert.equal((await app.api('/queue/start', 'POST', { ids: [first] })).data.count, 1);
  const job = await app.wait(first);
  assert.deepEqual([job.status, job.chapters_done, job.chapters_total, job.answered], ['COMPLETED', 2, 2, 10]);
  assert.deepEqual([job.result.silver, job.result.items.map((i) => i.ok)], [50, [true, true, false]]);
  assert.equal((await app.get(second)).status, 'PENDING');
  assert.equal((await app.api(`/jobs/${first}/mode`, 'PUT', { mode: 'QUIZ_ONLY' })).status, 409);
});
