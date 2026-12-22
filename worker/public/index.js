(() => {
  const $ = (id) => document.getElementById(id);
  const main = $('main');
  const LISTS = { class: ['classes', '班級'], teacher: ['teachers', '教師'], room: ['rooms', '教室'] };
  const TYPES = Object.keys(LISTS);

  // What is being shown. An empty term or week means "the current one", so a saved
  // choice or bookmark keeps working when the next term starts.
  const state = { type: 'class', code: '', view: 'term', term: '', week: '' };
  let meta = null;

  // ── Saved state: the URL wins, then the last visit ──
  const store = {
    get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } },
  };
  const url = new URLSearchParams(location.search);
  const initial = url.has('code') ? Object.fromEntries(url) : store.get('state') || {};
  for (const key in state) if (typeof initial[key] === 'string') state[key] = initial[key];
  if (!TYPES.includes(state.type)) state.type = 'class';
  if (state.view !== 'week') state.view = 'term';

  function save() {
    store.set('state', state);
    const query = new URLSearchParams();
    if (state.code) for (const key in state) if (state[key] && state[key] !== 'term') query.set(key, state[key]);
    history.replaceState(null, '', query.size ? `?${query}` : location.pathname);
  }

  // ── Requests ──
  async function get(path, init) {
    let response;
    try {
      response = await fetch(path, { signal: AbortSignal.timeout(30000), ...init });
    } catch {
      throw new Error('連線失敗，請檢查網路後再試');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '載入失敗，請稍後再試');
    return data;
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  function fill(select, options, value, placeholder) {
    select.replaceChildren(
      ...(placeholder ? [new Option(placeholder, '')] : []),
      ...options.map((o) => new Option(o.label, o.value))
    );
    select.value = value;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
    select.disabled = false;
  }

  function showError(error, retry) {
    main.classList.remove('busy');
    main.innerHTML = `<div class="empty"><h2>${esc(error.message)}</h2><button class="btn ghost">重試</button></div>`;
    main.querySelector('button').onclick = retry;
  }

  // ── Filters ──
  function drawFilters() {
    for (const kind of ['type', 'view']) {
      for (const button of document.querySelectorAll(`[data-${kind}]`)) {
        const on = button.dataset[kind] === state[kind];
        button.classList.toggle('on', on);
        button.setAttribute('aria-pressed', on);
      }
    }
    $('weekSel').hidden = state.view !== 'week';
    if (!meta) return;
    const [list, name] = LISTS[state.type];
    fill($('termSel'), meta.terms, meta.term);
    fill($('itemSel'), meta[list], state.code, `選擇${name}`);
    fill($('weekSel'), meta.weeks, state.week || meta.currentWeek || '');
  }

  async function loadMeta() {
    const term = state.term;
    if (!meta || meta.term !== term) for (const id of ['itemSel', 'weekSel']) $(id).disabled = true;
    try {
      const data = await get('/api/bootstrap' + (term ? `?term=${encodeURIComponent(term)}` : ''));
      if (term !== state.term) return;
      meta = data;
      if (term && !meta[LISTS[state.type][0]].some((o) => o.value === state.code)) state.code = '';
      drawFilters();
    } catch (e) {
      if (term === state.term && !main.querySelector('.tt')) showError(e, start);
    }
  }

  // ── Timetable ──
  let latest = 0;

  async function loadTimetable() {
    const request = ++latest;
    if (!state.code) {
      main.classList.remove('busy');
      main.innerHTML = `<div class="empty"><h2>請選擇${LISTS[state.type][1]}</h2></div>`;
      return;
    }
    const query = new URLSearchParams({ type: state.type, code: state.code });
    if (state.term) query.set('term', state.term);
    const week = state.view === 'week' && (state.week || meta?.currentWeek || meta?.weeks[0]?.value);
    if (state.view === 'week' && !week) return; // the week list is still loading
    if (week) query.set('week', week);
    const path = `/api/timetable?${query}`;

    // Show the copy from the last visit straight away, then replace it.
    const saved = store.get('timetable');
    if (saved?.path === path) render(saved.data);
    else if (main.querySelector('.tt')) main.classList.add('busy');
    else main.innerHTML = '<div class="ld" role="status" aria-label="載入中"><div class="sp"></div></div>';

    try {
      let data = await get(path);
      if (request !== latest) return;
      render(data);
      store.set('timetable', { path, data });
      if (!data.stale) return;

      // The server answered from its copy while it checks the school's site; ask once more.
      await new Promise((done) => setTimeout(done, 6000));
      data = await get(path, { cache: 'reload' });
      if (request !== latest) return;
      render(data, data.stale);
      store.set('timetable', { path, data });
    } catch (e) {
      if (request !== latest) return;
      if (saved?.path === path) render(saved.data, true);
      else if (!main.querySelector('.tt') || main.classList.contains('busy')) showError(e, loadTimetable);
    }
  }

  const time = (iso) =>
    new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

  function course(c) {
    const tag = c.weekType ? `<span class="tag ${c.weekType.startsWith('單') ? 'o' : 'e'}">${esc(c.weekType)}</span>` : '';
    const details = [c.class, c.teacher, c.room].filter(Boolean).join(' · ');
    return `<div class="card"><div class="cn">${esc(c.name)}${tag}</div>${details ? `<div class="cm">${esc(details)}</div>` : ''}</div>`;
  }

  function render(data, outdated) {
    const cells = {};
    for (const c of data.schedule) if (c.courses.length) cells[`${c.period}_${c.day}`] = c.courses;
    const days = data.days.map((name, index) => ({ name, index })).filter(({ index }) => index < 5 || Object.keys(cells).some((k) => k.endsWith(`_${index}`)));

    // Highlight today, unless another term or week is on screen.
    const current = !state.term && (!data.weekNo || data.weekNo === meta?.currentWeek);
    const today = current ? new Date(Date.now() + 288e5).getUTCDay() - 1 : -1;
    const cls = (index) => (index === today ? ' class="today"' : '');

    const name = data.title.replace(/^.*?學期\s*/, '').replace(/^第\d+週\s*/, '').replace(/課表$/, '').trim();
    const term = data.title.match(/^.*?學期/)?.[0] || data.term;
    const meta_ = [term, data.weekNo && `第 ${data.weekNo} 週`, data.updatedAt && `更新於 ${time(data.updatedAt)}`].filter(Boolean).join(' · ');

    const rows = data.periods.map((p, i) => {
      const noon = p.section === 'afternoon' && data.periods[i - 1]?.section === 'morning';
      const [from, to] = p.time.split('-');
      return `<tr${noon ? ' class="noon"' : ''}><th scope="row"><b>${esc(p.name)}</b>${esc(from)}<br>${esc(to)}</th>${days
        .map((d) => `<td${cls(d.index)}>${(cells[`${i}_${d.index}`] || []).map(course).join('')}</td>`)
        .join('')}</tr>`;
    });

    main.classList.remove('busy');
    main.innerHTML =
      (outdated ? '<div class="notice">學校課表系統暫時無法連線，以下是先前儲存的課表。</div>' : '') +
      `<div class="head"><h2>${esc(name)}</h2><span class="meta">${esc(meta_)}</span></div>` +
      `<div class="table-wrap"><table class="tt"><thead><tr><th></th>${days.map((d) => `<th scope="col"${cls(d.index)}>週${esc(d.name)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
    document.title = `${name} — 課表查詢`;
  }

  // ── Events ──
  function update(change) {
    Object.assign(state, change);
    save();
    drawFilters();
    loadTimetable();
  }

  for (const button of document.querySelectorAll('[data-type]')) {
    button.onclick = () => button.dataset.type !== state.type && update({ type: button.dataset.type, code: '' });
  }
  for (const button of document.querySelectorAll('[data-view]')) {
    button.onclick = () => update({ view: button.dataset.view, week: '' });
  }
  $('itemSel').onchange = (e) => update({ code: e.target.value });
  $('weekSel').onchange = (e) => update({ week: e.target.value });
  $('termSel').onchange = async (e) => {
    state.term = e.target.value;
    state.week = '';
    main.classList.add('busy');
    await loadMeta();
    save();
    loadTimetable();
  };

  $('logoutBtn').onclick = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  };

  async function start() {
    drawFilters();
    const metaLoaded = loadMeta();
    if (state.code && (state.view === 'term' || state.week)) loadTimetable();
    await metaLoaded;
    if (state.code && state.view === 'week' && !state.week) loadTimetable();
  }

  start();
  get('/api/auth/me')
    .then(({ user }) => {
      $('logoutBtn').hidden = $('settingsLink').hidden = !user;
      $('loginLink').hidden = !!user;
    })
    .catch(() => {});
})();
