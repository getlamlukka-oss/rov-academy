const $ = (id) => document.getElementById(id);
const STATUS_LABELS = {
  PENDING: 'รอดำเนินการ', RUNNING: 'กำลังทำ', PAUSED_VERIFY: 'รอยืนยัน', COMPLETED: 'สำเร็จ', FAILED: 'ล้มเหลว',
};

const ENV_NAMES = ['LIVE', 'MOCK', 'SIM'];

let queuePaused = false;
let lastJobs = '';
let lastLogs = '';

// ใช้ textContent เสมอ เพื่อไม่ให้ข้อความจากผู้ใช้/ปลายทางถูกตีความเป็น HTML
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const plainText = (html) => new DOMParser().parseFromString(String(html), 'text/html').body.textContent.trim();

async function api(path, method = 'GET', body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body && { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

async function act(fn) {
  try { await fn(); } catch (err) { alert(err.message); }
  await refresh();
}

function openDialog(dialog, onSave) {
  dialog.returnValue = '';
  dialog.onclose = () => { if (dialog.returnValue === 'save') onSave(); };
  dialog.showModal();
}

function askToken(job) {
  $('tokenTitle').textContent = `อัปเดต Token: ${job.account_name}`;
  $('tokenInput').value = '';
  openDialog($('tokenDialog'), () => {
    const token = $('tokenInput').value.trim();
    $('tokenInput').value = '';
    if (token) act(() => api(`/jobs/${job.id}/token`, 'PUT', { token }));
  });
}

function askAnswers(job) {
  const { chapterId, quiz } = job.pending_quiz;
  $('answerTitle').textContent = `${job.account_name} · ${chapterId}`;
  $('questions').replaceChildren(...quiz.map((question, i) => {
    const set = el('fieldset');
    set.append(el('legend', '', `${i + 1}. ${plainText(question.question)}`));
    for (const choice of question.choice) {
      const input = el('input');
      Object.assign(input, { type: 'radio', name: `q${i}`, value: choice.id, required: true });
      const label = el('label');
      label.append(input, ` ${plainText(choice.text ?? choice.id)}`);
      set.append(label);
    }
    return set;
  }));
  openDialog($('answerDialog'), () => {
    const answers = quiz.map((_, i) => $('answerDialog').querySelector(`input[name=q${i}]:checked`)?.value);
    act(() => api(`/jobs/${job.id}/answers`, 'POST', { answers }));
  });
}

function retry(job) {
  const unclear = job.redeem_state === 'SENT';
  if (unclear && !confirm('คำขอแลกรางวัลเคยถูกส่งแล้ว\nคุณตรวจในเว็บแล้วว่า "ยังไม่ได้รับรางวัล" ใช่ไหม?')) return;
  act(() => api(`/jobs/${job.id}/retry`, 'POST', { confirm_redeem_checked: unclear }));
}

function button(label, onClick, className) {
  const node = el('button', className, label);
  node.type = 'button';
  node.onclick = onClick;
  return node;
}

function renderJob(job, envCode) {
  const card = el('div', 'job');
  const head = el('div', 'job-head');
  head.append(el('strong', '', `#${job.id} ${job.account_name}`), el('span', `badge ${job.status}`, STATUS_LABELS[job.status]));
  const meta = [job.mode, job.progress];
  if (job.is_mock !== envCode) meta.push(`งานของโหมด ${ENV_NAMES[job.is_mock]} (ไม่รันในโหมดนี้)`);
  if (job.priority > 0 && job.status === 'PENDING') meta.push('ลัดคิว');
  const held = job.run_after >= Number.MAX_SAFE_INTEGER;
  if (job.status === 'PENDING' && held) meta.push('รอกดเริ่ม (หน้าแรก)');
  if (job.status === 'PENDING' && job.run_after && !held) {
    meta.push(`ลองใหม่เวลา ${new Date(job.run_after).toLocaleTimeString('th-TH')} (พลาดแล้ว ${job.attempts} ครั้ง)`);
  }
  card.append(head, el('div', 'meta', meta.filter(Boolean).join(' · ')));
  if (job.error_message) card.append(el('div', 'error', job.error_message));

  const actions = el('div', 'actions');
  if (job.status === 'PENDING') actions.append(button('ลัดคิว', () => act(() => api(`/jobs/${job.id}/top`, 'POST'))));
  if (job.pending_quiz) actions.append(button('เลือกคำตอบ', () => askAnswers(job), 'primary'));
  if (['FAILED', 'PAUSED_VERIFY'].includes(job.status)) actions.append(button('ทำซ้ำ (Retry)', () => retry(job)));
  if (['PENDING', 'FAILED', 'PAUSED_VERIFY'].includes(job.status)) actions.append(button('อัปเดต Token', () => askToken(job)));
  if (job.status !== 'RUNNING') {
    actions.append(button('ลบ', () => {
      if (confirm(`ลบงาน #${job.id} ?`)) act(() => api(`/jobs/${job.id}`, 'DELETE'));
    }, 'danger'));
  }
  card.append(actions);
  return card;
}

function render(data, logs) {
  queuePaused = data.queuePaused;
  $('modeBadge').textContent = `${ENV_NAMES[data.envCode]} MODE`;
  $('modeBadge').className = `badge ${data.env === 'live' ? 'FAILED' : 'COMPLETED'}`;
  $('queueBtn').textContent = queuePaused ? '▶ เริ่มคิว' : '⏸ หยุดคิว';
  $('cacheStats').textContent = `แคชคำตอบ: ${data.cache.cached_chapters} บท · ใช้ซ้ำ ${data.cache.total_hits} ครั้ง`;

  // วาดใหม่เฉพาะเมื่อข้อมูลเปลี่ยน ลดภาระเครื่องและไม่ให้ปุ่มกระพริบ
  const jobsKey = JSON.stringify([data.jobs, data.summary]);
  if (jobsKey !== lastJobs) {
    lastJobs = jobsKey;
    $('summary').replaceChildren(...Object.entries(STATUS_LABELS).map(([status, label]) => {
      const card = el('div', `stat ${status}`, label);
      card.prepend(el('b', '', data.summary[status]));
      return card;
    }));
    $('jobs').replaceChildren(...(data.jobs.length
      ? data.jobs.map((job) => renderJob(job, data.envCode))
      : [el('div', 'meta', 'ยังไม่มีงาน')]));
  }

  const logsKey = JSON.stringify(logs);
  if (logsKey !== lastLogs) {
    lastLogs = logsKey;
    const box = $('logs');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
    box.replaceChildren(...logs.map((log) => el('div', log.level,
      `${new Date(log.timestamp).toLocaleTimeString('th-TH')} ${log.job_id ? `#${log.job_id} ` : ''}${log.message}`)));
    if (atBottom) box.scrollTop = box.scrollHeight;
  }
}

async function refresh() {
  try {
    const [data, logs] = await Promise.all([api('/jobs'), api('/logs?limit=100')]);
    render(data, logs);
    $('offline').hidden = true;
  } catch (err) {
    $('offline').textContent = err.status === 401 ? err.message : 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้';
    $('offline').hidden = false;
  }
}

$('jobForm').onsubmit = (event) => {
  event.preventDefault();
  const form = event.target;
  const submit = form.querySelector('button');
  if (submit.disabled) return;
  submit.disabled = true; // กันแตะซ้ำจนได้งานซ้ำ
  const sent = Object.fromEntries(new FormData(form));
  act(async () => {
    try {
      await api('/jobs', 'POST', sent);
      // ล้างเฉพาะช่องที่ยังเป็นค่าเดิม ไม่ทับสิ่งที่ผู้ใช้เริ่มพิมพ์ใหม่
      for (const name of ['account_name', 'token']) {
        if (form.elements[name].value.replace(/\r\n/g, '\n') === sent[name].replace(/\r\n/g, '\n')) form.elements[name].value = '';
      }
    } finally {
      submit.disabled = false;
    }
  });
};
$('retryFailedBtn').onclick = () => act(() => api('/queue/retry-failed', 'POST'));
$('clearDoneBtn').onclick = () => {
  if (confirm('ลบงานที่สำเร็จทั้งหมดออกจากรายการ?')) act(() => api('/queue/clear-completed', 'POST'));
};
$('queueBtn').onclick = () => act(() => api(`/queue/${queuePaused ? 'resume' : 'pause'}`, 'POST'));

(async function poll() {
  if (!document.hidden) await refresh();
  setTimeout(poll, 2000);
})();
