// คำนวณในเครื่องอย่างเดียว ไม่ส่งข้อมูลไปที่ไหน
(function () {
  const num = (v) => Math.max(0, Math.floor(Number(v)) || 0);

  /** แลกตามลำดับจากบนลงล่าง */
  function plan(silver, gold, rewards) {
    let s = num(silver);
    let g = num(gold);
    const items = rewards.map((r) => {
      const cs = num(r.silver);
      const cg = num(r.gold);
      const want = cs || cg ? num(r.want) : 0;
      const got = Math.min(want, cs ? Math.floor(s / cs) : want, cg ? Math.floor(g / cg) : want);
      s -= got * cs;
      g -= got * cg;
      const missing = want - got;
      return { name: r.name, want, got,
        shortSilver: missing ? Math.max(0, missing * cs - s) : 0,
        shortGold: missing ? Math.max(0, missing * cg - g) : 0 };
    });
    return { items, silverLeft: s, goldLeft: g };
  }

  if (typeof module !== 'undefined') { module.exports = { plan }; return; }

  const STORE = 'planner';
  const $ = (id) => document.getElementById(id);
  const FIELDS = ['name', 'silver', 'gold', 'want'];
  const DEFAULTS = { silver: 810, gold: 304, rewards: [
    { name: 'กล่องเลือกรับรูน Lv.3', silver: 90, gold: 30, want: 6 },
    { name: 'ชิ้นส่วนรูน x5000', silver: 60, gold: 20, want: 4 },
  ] };

  const load = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE));
      return Array.isArray(saved?.rewards) ? saved : DEFAULTS;
    } catch { return DEFAULTS; }
  };

  const read = () => ({
    silver: $('silver').value,
    gold: $('gold').value,
    rewards: [...$('rows').children].map((row) =>
      Object.fromEntries(FIELDS.map((f) => [f, row.querySelector(`[name=${f}]`).value]))),
  });

  function update() {
    const state = read();
    localStorage.setItem(STORE, JSON.stringify(state));
    const result = plan(state.silver, state.gold, state.rewards);
    [...$('rows').children].forEach((row, i) => {
      const item = result.items[i];
      const short = [item.shortSilver && `🥈 ${item.shortSilver}`, item.shortGold && `💰 ${item.shortGold}`]
        .filter(Boolean).join(' · ');
      const out = row.querySelector('.reward');
      out.className = `reward ${item.want && item.got === item.want ? 'ok' : ''}`;
      out.textContent = !item.want ? 'ใส่ราคาและจำนวน'
        : `ได้ ${item.got}/${item.want} ชิ้น${short ? ` · ครบต้องได้เพิ่ม ${short}` : ' ✅'}`;
    });
    $('left').textContent = `เหลือ 🥈 ${result.silverLeft} · 💰 ${result.goldLeft}`;
  }

  function addRow(reward = {}) {
    const row = $('rowTemplate').content.firstElementChild.cloneNode(true);
    for (const f of FIELDS) row.querySelector(`[name=${f}]`).value = reward[f] ?? '';
    row.querySelector('.up').onclick = () => { row.previousElementSibling?.before(row); update(); };
    row.querySelector('.remove').onclick = () => { row.remove(); update(); };
    $('rows').append(row);
  }

  const fill = (state) => {
    $('silver').value = state.silver;
    $('gold').value = state.gold;
    $('rows').replaceChildren();
    state.rewards.forEach(addRow);
    update();
  };

  document.querySelector('main').addEventListener('input', update);
  $('add').onclick = () => { addRow({ want: 1 }); update(); };
  $('reset').onclick = () => { if (confirm('ล้างค่าที่กรอกไว้?')) fill(DEFAULTS); };
  fill(load());
})();
