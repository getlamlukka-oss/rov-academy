const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { sleep, copyProject, startApp } = require('./helpers');

test('คิวในโหมด Mock', async (t) => {
  const dir = copyProject();
  let app = await startApp(dir);
  t.after(() => app.stop('SIGKILL'));

  let redeemedId;
  await t.test('QUIZ_ONLY และ QUIZ_AND_REDEEM สำเร็จ และใช้แคช', async () => {
    assert.equal((await app.wait(await app.add('SECRET-a'))).status, 'COMPLETED');
    const job = await app.wait(await app.add('SECRET-b', 'QUIZ_AND_REDEEM'));
    assert.deepEqual([job.status, job.redeem_state], ['COMPLETED', 'DONE']);
    redeemedId = job.id;
    assert.ok((await app.state()).cache.total_hits >= 4);
    assert.equal((await app.api(`/jobs/${job.id}/retry`, 'POST', {})).status, 409);
  });

  await t.test('Token หมดอายุ/ผิดพลาด แล้วข้ามไปงานถัดไป, อัปเดต Token, Retry', async () => {
    const expired = await app.add('expired');
    const failing = await app.add('fail');
    const after = await app.add('good');
    assert.equal((await app.wait(expired)).status, 'PAUSED_VERIFY');
    assert.equal((await app.wait(failing)).status, 'FAILED');
    assert.equal((await app.wait(after)).status, 'COMPLETED');
    assert.equal((await app.wait(await app.add('verify'))).status, 'PAUSED_VERIFY');
    assert.equal((await app.api(`/jobs/${expired}/token`, 'PUT', { token: 'fresh' })).status, 200);
    assert.equal((await app.wait(expired, ['COMPLETED'])).status, 'COMPLETED');
    assert.equal((await app.api(`/jobs/${failing}/retry`, 'POST', {})).status, 200);
    assert.equal((await app.wait(failing)).status, 'FAILED');
  });

  await t.test('คำตอบใหม่: ให้ผู้ใช้เลือก, ผิดแล้วไม่แคช, ถูกแล้วใช้ซ้ำ', async () => {
    const id = await app.add('newquiz');
    let job = await app.wait(id);
    assert.equal(job.pending_quiz.chapterId, 'chapter-new');
    assert.equal((await app.api(`/jobs/${id}/answers`, 'POST', { answers: ['x'] })).status, 400);
    const pick = (suffix) => job.pending_quiz.quiz.map((q) => q.choice.find((c) => c.id.endsWith(suffix)).id);
    await app.api(`/jobs/${id}/answers`, 'POST', { answers: pick('-1') });
    job = await app.wait(id);
    assert.match(job.error_message, /ไม่ผ่าน/);
    assert.equal((await app.state()).cache.cached_chapters, 2);
    await app.api(`/jobs/${id}/answers`, 'POST', { answers: pick('-0') });
    assert.equal((await app.wait(id)).status, 'COMPLETED');
    assert.equal((await app.wait(await app.add('newquiz-2'))).status, 'COMPLETED');
  });

  await t.test('ผลแลกรางวัลไม่ชัด: ไม่ส่งซ้ำจนกว่าจะยืนยัน', async () => {
    const id = await app.add('redeemtimeout', 'QUIZ_AND_REDEEM');
    const job = await app.wait(id);
    assert.deepEqual([job.status, job.redeem_state], ['FAILED', 'SENT']);
    assert.equal((await app.api(`/jobs/${id}/retry`, 'POST', {})).status, 409);
    await app.api(`/jobs/${id}/token`, 'PUT', { token: 'redeemtimeout' });
    assert.equal((await app.get(id)).status, 'FAILED');
    assert.equal((await app.api(`/jobs/${id}/retry`, 'POST', { confirm_redeem_checked: true })).status, 200);
    await app.wait(id);
  });

  await t.test('CAPTCHA หยุดทั้งคิว', async () => {
    const captcha = await app.add('captcha');
    const held = await app.add('held');
    assert.equal((await app.wait(captcha)).status, 'PAUSED_VERIFY');
    await sleep(3500);
    assert.equal((await app.get(held)).status, 'PENDING');
    assert.equal((await app.state()).queuePaused, true);
    await app.api('/queue/resume', 'POST', {});
    assert.equal((await app.wait(held)).status, 'COMPLETED');
  });

  await t.test('โปรแกรมถูกฆ่ากลางงาน: ลบขณะรันไม่ได้ และกู้เป็น PAUSED_VERIFY', async () => {
    const id = await app.add('slow');
    await app.wait(id, ['RUNNING']);
    assert.equal((await app.api(`/jobs/${id}`, 'DELETE')).status, 409);
    await app.stop('SIGKILL');
    app = await startApp(dir);
    assert.equal((await app.wait(id)).status, 'PAUSED_VERIFY');
    assert.equal((await app.api(`/jobs/${id}`, 'DELETE')).status, 200);
    assert.ok(redeemedId);
  });

  await t.test('ไม่รั่ว Token, ตรวจ Origin/Host และข้อมูลนำเข้า', async () => {
    await app.wait(await app.add('SECRET-c'));
    const everything = JSON.stringify([await app.state(), (await app.api('/logs?limit=500')).data]) + app.output;
    assert.ok(!everything.includes('SECRET'));
    assert.equal((await app.api('/jobs', 'POST', {}, { Origin: 'https://evil.example' })).status, 403);
    const hostStatus = await new Promise((resolve) => http.get(
      { host: '127.0.0.1', port: app.port, path: '/api/jobs', headers: { Host: 'evil.example' } },
      (res) => { res.resume(); resolve(res.statusCode); },
    ));
    assert.equal(hostStatus, 403);
    const bad = { account_name: 'a', token: 'x\ny', mode: 'QUIZ_ONLY' };
    assert.equal((await app.api('/jobs', 'POST', bad)).status, 400);
  });

  await t.test('งาน Mock ไม่ถูกส่งในโหมดจริง และโหมดจริงล็อกอยู่', async () => {
    await app.api('/queue/pause', 'POST', {});
    const pending = await app.add('mockpending');
    await app.stop();
    app = await startApp(dir, { MOCK_MODE: 'false' });
    await app.api('/queue/resume', 'POST', {});
    await sleep(3500);
    assert.equal((await app.get(pending)).status, 'PENDING');
    const live = await app.wait(await app.add('live'));
    assert.match(live.error_message, /ยังไม่ได้ตั้งค่า Endpoint/);
  });
});
