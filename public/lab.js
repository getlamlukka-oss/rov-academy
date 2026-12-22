const $ = (id) => document.getElementById(id);
const HOLD = Number.MAX_SAFE_INTEGER;
const LIMIT = 10;
const ENV_NAMES = ['LIVE', 'MOCK', 'SIM'];

let data = { jobs: [], envCode: 1 };
let logs = [];
let currentId = null;
let mainTab = 'status';
let resultTab = 'redeem';
let many = false;
let lastKey = '';
const unselected = new Set();

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children); // ข้อความถูกใส่เป็น text เสมอ ไม่ใช่ HTML
  return node;
}
function button(label, onClick, className) {
  const node = el('button', className, label);
  node.type = 'button';
  node.onclick = onClick;
  return node;
}

async function api(path, method = 'GET', body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body && { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw Object.assign(new Error(json.error || `HTTP ${res.status}`), { status: res.status });
  return json;
}
async function act(fn) {
  try { await fn(); } catch (err) { alert(err.message); }
  await refresh();
}

const mask = (name) => (name.length > 5 ? `${name.slice(0, 3)}••••${name.slice(-2)}` : name);
/** งานที่รอ/กำลังทำต้องเห็นเสมอ ส่วนงานอื่นเติมจากใหม่สุดจนครบ LIMIT */
function accounts() {
  const all = data.jobs.filter((j) => j.is_mock === data.envCode);
  const active = all.filter((j) => j.status === 'PENDING' || j.status === 'RUNNING');
  const rest = all.filter((j) => !active.includes(j)).slice(0, Math.max(LIMIT - active.length, 0));
  return [...active, ...rest].sort((a, b) => a.id - b.id);
}
const isHeld = (job) => job.status === 'PENDING' && job.run_after >= HOLD;
const startable = () => accounts().filter((j) => isHeld(j) && !unselected.has(j.id));

/** ขั้น 1-4 และข้อความใต้แถบขั้นตอน */
function stage(job) {
  if (job.status === 'COMPLETED') return [5, '✅ เสร็จแล้ว'];
  if (job.status === 'FAILED') return [3, '❌ ล้มเหลว'];
  if (job.status === 'PAUSED_VERIFY') return [job.chapters_total ? 3 : 2, '⚠️ รอคุณตรวจสอบ'];
  if (job.status === 'RUNNING') return job.chapters_total ? [3, '⏳ กำลังทำแบบทดสอบ...'] : [2, '⏳ กำลัง login (จำลอง)...'];
  return [1, isHeld(job) ? '🕓 รอทำแบบทดสอบ' : '🕓 รอคิว'];
}

function removeAccount(job) {
  if (confirm(`ลบ ${job.account_name} ?`)) act(() => api(`/jobs/${job.id}`, 'DELETE'));
}

function renderChips(list) {
  const chips = list.map((job) => {
    const on = !unselected.has(job.id);
    const pick = button('', () => {
      if (currentId === job.id) unselected[on ? 'add' : 'delete'](job.id);
      currentId = job.id;
      render(true);
    });
    pick.append(el('span', 'check', on ? '✓' : ''), el('span', 'mini', job.account_name[0]), el('span', 'dot'), mask(job.account_name));
    const remove = button('×', () => removeAccount(job), 'x');
    remove.setAttribute('aria-label', 'ลบบัญชี');
    remove.disabled = job.status === 'RUNNING';
    return el('span', `chip ${on ? 'on' : ''} ${job.status}`, pick, remove);
  });
  const add = button('+ เพิ่มบัญชี', () => {
    $('loginCard').scrollIntoView();
    $('addForm').elements.name.focus({ preventScroll: true });
  }, 'addchip');
  $('chips').replaceChildren(add, ...chips);
}

function renderCurrent(job) {
  if (!job) return $('current').replaceChildren(el('div', 'muted', 'ยังไม่มีบัญชี เพิ่มด้านบนได้เลย'));
  const list = accounts();
  const swap = button('⇥ เปลี่ยนบัญชี', () => {
    currentId = list[(list.findIndex((j) => j.id === job.id) + 1) % list.length].id;
    render(true);
  }, 'swap');
  swap.disabled = list.length < 2;
  $('current').replaceChildren(el('div', 'current',
    el('div', 'avatar', job.account_name[0]),
    el('div', 'name', el('b', '', mask(job.account_name)), el('br'), el('small', '', 'บัญชีที่กำลังใช้อยู่')),
    swap));
}

function renderStatus(job) {
  const [now, headline] = job ? stage(job) : [0, 'ยังไม่มีงาน'];
  const steps = ['เข้าคิว', 'กำลัง login', 'ทำแบบทดสอบ', 'เสร็จ'].map((label, i) =>
    el('div', `step ${i + 1 < now ? 'done' : i + 1 === now ? 'now' : ''}`, el('i', '', String(i + 1)), label));
  const nodes = [el('div', 'steps', ...steps), el('div', 'headline', headline)];
  if (job) nodes.push(el('div', 'sub', `รหัสอ้างอิง #${job.id}`));
  if (job?.chapters_total) {
    const percent = Math.round((job.chapters_done / job.chapters_total) * 100);
    const fill = el('div');
    fill.style.width = `${percent}%`;
    nodes.push(el('div', 'bar', fill),
      el('div', 'sub', `${percent}% · ตอบคำถาม ${job.answered} ข้อ · บท ${job.chapters_done}/${job.chapters_total}`));
  }
  if (job?.error_message) nodes.push(el('div', 'sub', job.error_message));
  if (job && ['FAILED', 'PAUSED_VERIFY'].includes(job.status)) {
    const link = el('a', '', 'แก้ไขในหน้าจัดการคิว →');
    link.href = 'queue.html';
    nodes.push(el('div', 'sub', link));
  }
  $('statusPane').replaceChildren(...nodes);
}

let settingsKey = '';
function renderSettings(job) {
  // ไม่สร้างใหม่ถ้าไม่เปลี่ยน ไม่อย่างนั้นรายการที่เปิดอยู่จะปิดเอง
  const key = job ? `${job.id}|${job.mode}|${job.status === 'PENDING'}` : 'none';
  if (key === settingsKey) return;
  settingsKey = key;
  if (!job) return $('settingsPane').replaceChildren(el('div', 'muted', 'เพิ่มบัญชีก่อน'));
  const select = el('select', '');
  select.append(new Option('ตอบคำถามอย่างเดียว', 'QUIZ_ONLY'), new Option('ตอบแล้วแลกรางวัลจำลอง', 'QUIZ_AND_REDEEM'));
  select.value = job.mode;
  select.disabled = job.status !== 'PENDING';
  select.onchange = () => act(() => api(`/jobs/${job.id}/mode`, 'PUT', { mode: select.value }));
  $('settingsPane').replaceChildren(el('div', 'muted', 'เปลี่ยนได้ก่อนงานเริ่ม'), select);
}

function renderResult(job) {
  const result = job?.result;
  const okCount = result?.items.filter((i) => i.ok).length || 0;
  const stat = (value, label) => el('div', '', el('b', '', `+${value}`), label);
  const when = result ? new Date(result.at).toLocaleString('th-TH', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  $('latest').replaceChildren(
    el('div', 'latest-head', '✨ รอบล่าสุดได้เพิ่ม', el('span', '', when)),
    el('div', 'stats', stat(result?.answered || 0, '📝 ตอบเพิ่ม'), stat(result?.silver || 0, '🥈 Silver'),
      stat(result?.gold || 0, '💰 Gold'), stat(okCount, '🎁 รางวัล')));

  let nodes;
  if (resultTab === 'history') {
    nodes = logs.filter((l) => l.job_id === job?.id).slice(-30).map((l) =>
      el('div', 'log', `${new Date(l.timestamp).toLocaleTimeString('th-TH')} ${l.message}`));
  } else if (resultTab === 'points') {
    const done = accounts().filter((j) => j.result);
    const sum = (key) => done.reduce((total, j) => total + j.result[key], 0);
    nodes = [el('div', 'muted', `รวมทุกบัญชี: ตอบ ${sum('answered')} ข้อ · 🥈 ${sum('silver')} · 💰 ${sum('gold')}`)];
  } else {
    nodes = (result?.items || []).map((item) => el('div', `reward ${item.ok ? 'ok' : ''}`,
      el('b', '', item.name), el('span', '', `${item.currency === 'gold' ? '💰' : '🥈'} ${item.cost}`),
      el('em', '', item.ok ? '✅ แลกสำเร็จ' : '⚠️ แต้มไม่พอ')));
    if (nodes.length) {
      nodes.unshift(el('div', 'latest-head', '🎁 ผลแลกรางวัลรอบล่าสุด', el('span', '', `สำเร็จ ${okCount}/${result.items.length}`)));
    }
  }
  $('resultPane').replaceChildren(...(nodes.length ? nodes : [el('div', 'muted', 'ยังไม่มีข้อมูล')]));
}

function render(force) {
  const list = accounts();
  const key = JSON.stringify([data, resultTab === 'history' ? logs : null]);
  if (!force && key === lastKey) return; // ไม่วาดซ้ำถ้าไม่เปลี่ยน
  lastKey = key;

  const running = list.find((j) => j.status === 'RUNNING');
  if (!list.some((j) => j.id === currentId)) currentId = (running || list[list.length - 1])?.id ?? null;
  const job = list.find((j) => j.id === currentId);

  $('envBadge').textContent = `◉ ${ENV_NAMES[data.envCode]}${data.env === 'live' ? '' : ' · จำลอง'}`;
  $('runningCount').textContent = data.summary?.RUNNING ?? 0;
  $('waitingCount').textContent = data.summary?.PENDING ?? 0;
  $('accountCount').textContent = `${list.length}/${LIMIT}`;
  $('selectBtn').textContent = list.some((j) => !unselected.has(j.id)) ? 'ไม่เลือกเลย' : 'เลือกทั้งหมด';

  const waiting = startable().length;
  const queued = list.filter((j) => j.status === 'PENDING' && !isHeld(j)).length;
  const busy = Boolean(running) || (queued > 0 && !data.queuePaused);
  const start = $('startBtn');
  if (busy) {
    start.replaceChildren(`⏳ กำลังตอบ · เหลือ ${queued + (running ? 1 : 0)} บัญชี`, el('small', '', 'ปิดหน้านี้ได้ ระบบทำต่อให้'));
  } else {
    start.replaceChildren(`⚡ ตอบคำถาม ${waiting === list.length ? 'ทุกบัญชี' : 'บัญชีที่เลือก'} (${waiting})`);
  }
  start.classList.toggle('busy', busy);
  start.disabled = busy || (!waiting && !(data.queuePaused && queued));
  $('stopBtn').hidden = !busy;

  renderChips(list);
  renderCurrent(job);
  renderStatus(job);
  renderSettings(job);
  renderResult(job);
}

async function refresh() {
  try {
    [data, logs] = await Promise.all([api('/jobs'), api('/logs?limit=200')]);
    // หน้านี้เป็นห้องฝึก ในโหมดจริงจึงปิดปุ่มทั้งหมด
    document.body.classList.toggle('live', data.env === 'live');
    $('liveNotice').hidden = data.env !== 'live';
    render();
    $('offline').hidden = true;
  } catch (err) {
    $('offline').textContent = err.status === 401 ? err.message : 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้';
    $('offline').hidden = false;
  }
}

function setMany(value) {
  many = value;
  $('oneTab').classList.toggle('on', !value);
  $('manyTab').classList.toggle('on', value);
  $('oneFields').hidden = value;
  $('addForm').elements.many.hidden = !value;
}
$('oneTab').onclick = () => setMany(false);
$('manyTab').onclick = () => setMany(true);

$('addForm').onsubmit = (event) => {
  event.preventDefault();
  const form = event.target;
  const submit = form.querySelector('button');
  if (submit.disabled) return;
  const rows = many
    ? form.elements.many.value.split('\n').filter((l) => l.trim()).map((l) => {
      const [name, ...rest] = l.split(',');
      return [name.trim(), rest.join(',').trim()];
    })
    : [[form.elements.name.value.trim(), form.elements.token.value.trim()]];
  if (!rows.length || rows.some(([name, token]) => !name || !token)) return alert('กรอกชื่อและ Token ทดลองให้ครบ');
  if (accounts().length + rows.length > LIMIT) return alert(`เพิ่มได้สูงสุด ${LIMIT} บัญชี`);
  // ตรวจทุกบรรทัดก่อนส่ง กันเพิ่มไปครึ่งเดียว
  const bad = rows.find(([name, token]) => name.length > 100 || !/^[\x20-\x7e]{1,200}$/.test(token));
  if (bad) return alert(`Token ของ "${bad[0]}" ต้องเป็นตัวอักษรอังกฤษ/ตัวเลข`);
  submit.disabled = true;
  act(async () => {
    try {
      for (const [name, token] of rows) {
        const { id } = await api('/jobs', 'POST', { account_name: name, token, mode: 'QUIZ_AND_REDEEM', hold: true });
        currentId = id;
        // ตัดบรรทัดที่เพิ่มแล้วออก ถ้าพังกลางทางกดซ้ำจะไม่ได้บัญชีซ้ำ
        if (many) form.elements.many.value = form.elements.many.value.split('\n').filter((l) => l.trim()).slice(1).join('\n');
      }
      form.reset();
    } finally {
      submit.disabled = false;
    }
  });
};

$('selectBtn').onclick = () => {
  const list = accounts();
  if (list.some((j) => !unselected.has(j.id))) list.forEach((j) => unselected.add(j.id));
  else unselected.clear();
  render(true);
};
$('startBtn').onclick = () => act(() => api('/queue/start', 'POST', { ids: startable().map((j) => j.id) }));
$('stopBtn').onclick = () => act(() => api('/queue/pause', 'POST'));
$('refreshBtn').onclick = () => refresh();
$('guideBtn').onclick = () => { $('guide').returnValue = ''; $('guide').showModal(); };
$('guide').onclose = () => { if ($('guide').returnValue === 'go') $('loginCard').scrollIntoView(); };
for (const node of document.querySelectorAll('nav [data-goto]')) {
  node.onclick = () => $(node.dataset.goto).closest('.card').scrollIntoView();
}

function tabs(containerId, onPick) {
  const buttons = [...$(containerId).querySelectorAll('button')];
  for (const node of buttons) {
    node.onclick = () => {
      buttons.forEach((b) => b.classList.toggle('on', b === node));
      onPick(node.dataset.tab);
      render(true);
    };
  }
}
tabs('mainTabs', (tab) => {
  mainTab = tab;
  $('statusPane').hidden = mainTab !== 'status';
  $('settingsPane').hidden = mainTab !== 'settings';
});
tabs('resultTabs', (tab) => { resultTab = tab; });

(async function poll() {
  if (!document.hidden) await refresh();
  setTimeout(poll, 1500);
})();
