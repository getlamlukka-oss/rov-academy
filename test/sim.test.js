const test = require('node:test');
const assert = require('node:assert/strict');
const { sleep, freePort, copyProject, startApp } = require('./helpers');

test('โหมดจำลองผ่าน HTTP และการจัดการคิว', async (t) => {
  const app = await startApp(copyProject(), { MOCK_API_PORT: String(await freePort()) }, 'sim.js');
  t.after(() => app.stop('SIGKILL'));
  assert.equal((await app.state()).env, 'sim');

  await t.test('สำเร็จครบวงจร และไม่โดน rate limit ของ API จำลอง', async () => {
    const job = await app.wait(await app.add('demo', 'QUIZ_AND_REDEEM'));
    assert.deepEqual([job.status, job.redeem_state], ['COMPLETED', 'DONE']);
  });

  await t.test('401 / verification รอผู้ใช้ และไม่ลองเอง', async () => {
    for (const token of ['expired', 'verify']) {
      const job = await app.wait(await app.add(token));
      assert.deepEqual([job.status, job.attempts], ['PAUSED_VERIFY', 0], token);
    }
  });

  await t.test('5xx ลองใหม่แบบ backoff: flaky สำเร็จ, fail ครบ 3 รอบแล้ว FAILED', async () => {
    assert.equal((await app.wait(await app.add('flaky'))).status, 'COMPLETED');
    const job = await app.wait(await app.add('fail'));
    assert.deepEqual([job.status, job.attempts], ['FAILED', 3]);
  });

  await t.test('การเชื่อมต่อหลุดตอนแลกรางวัล: ไม่ลองเอง และ retry-failed ข้ามไป', async () => {
    const id = await app.add('redeemtimeout', 'QUIZ_AND_REDEEM');
    const job = await app.wait(id);
    assert.deepEqual([job.status, job.redeem_state, job.attempts], ['FAILED', 'SENT', 1]);
    await app.api('/queue/pause', 'POST', {});
    const { count } = (await app.api('/queue/retry-failed', 'POST', {})).data;
    assert.equal(count, 1); // เฉพาะงาน fail
    assert.equal((await app.get(id)).status, 'FAILED');
  });

  await t.test('ลัดคิว และล้างงานสำเร็จ', async () => {
    const first = await app.add('one');
    const second = await app.add('two');
    assert.equal((await app.api(`/jobs/${second}/top`, 'POST', {})).status, 200);
    await app.api('/queue/resume', 'POST', {});
    await app.wait(first);
    await app.wait(second);
    const log = (await app.api('/logs?limit=500')).data.map((l) => l.message);
    const started = (name) => log.findIndex((m) => m.startsWith(`เริ่มงานของ "${name}"`));
    assert.ok(started('two') < started('one'));
    assert.ok((await app.api('/queue/clear-completed', 'POST', {})).data.count >= 4);
    assert.equal((await app.state()).summary.COMPLETED, 0);
  });

  await t.test('CAPTCHA/429 หยุดทั้งคิว', async () => {
    await app.wait(await app.add('captcha'));
    await sleep(100);
    assert.equal((await app.state()).queuePaused, true);
  });
});
