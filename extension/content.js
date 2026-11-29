// Team-Inbox: Panel in der geöffneten E-Mail + Markierungen in der Posteingangsliste.
(() => {
  'use strict';

  const LIST_REFRESH_MS = 60 * 1000;

  let team = [];
  let inboxes = [];
  let allTags = [];
  let me = '';
  let listMap = new Map(); // Gmail-Thread-ID -> Datensatz
  let listLoadedAt = 0;
  let listLoading = false;
  let lastMine = null;
  let configError = '';

  // Zustand der aktuell geöffneten Unterhaltung
  let cur = { threadId: null, record: null, loading: false, busy: false, error: '' };

  // ------------------------------------------------------------ Helfer

  /**
   * Wurde die Erweiterung neu geladen oder aktualisiert, verliert diese (alte) Gmail-Seite die Verbindung.
   * Dann alles still beenden statt Fehler zu werfen – nach dem Neuladen von Gmail läuft die neue Version.
   */
  const timers = [];
  let observer = null;
  function alive() {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  }
  function shutdown() {
    timers.forEach(clearInterval);
    timers.length = 0;
    if (observer) observer.disconnect();
    for (const id of ['ti-sidebar', 'ti-tab', 'ti-chip', 'ti-cards']) {
      const el = document.getElementById(id);
      if (el) el.remove();
    }
    if (typeof pushedMain !== 'undefined' && pushedMain) pushedMain.style.marginRight = '';
  }
  function every(fn, ms) {
    timers.push(setInterval(() => { if (alive()) fn(); else shutdown(); }, ms));
  }
  function send(msg, cb) {
    if (!alive()) { shutdown(); return; }
    try {
      chrome.runtime.sendMessage(msg, (r) => {
        if (chrome.runtime.lastError) return cb && cb(undefined, chrome.runtime.lastError);
        if (cb) cb(r);
      });
    } catch (e) {
      shutdown();
    }
  }
  function store(area, op, arg) {
    if (!alive()) return Promise.resolve({});
    try { return chrome.storage[area][op](arg).catch(() => ({})); } catch (e) { return Promise.resolve({}); }
  }

  function api(action, data = {}) {
    return new Promise((resolve, reject) => {
      send({ type: 'api', payload: { action, ...data } }, (r, lastError) => {
        if (lastError) return reject(new Error('Die Erweiterung wurde aktualisiert. Bitte Gmail neu laden.'));
        if (r && r.ok) return resolve(r.data);
        const err = new Error((r && (r.message || r.error)) || 'Keine Antwort');
        err.code = r && r.error;
        reject(err);
      });
    });
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function applyMeta(data) {
    if (data && data.team) team = data.team;
    if (data && data.inboxes) inboxes = data.inboxes;
    if (data && data.tags) allTags = data.tags;
    if (data && data.me) me = String(data.me).toLowerCase();
  }

  const inboxOf = (address) => inboxes.find((i) => i.address === address);

  function nameOf(email) {
    if (!email) return '';
    const m = team.find((t) => t.email === String(email).toLowerCase());
    return (m && m.name) || String(email).split('@')[0];
  }

  function initials(email) {
    const parts = nameOf(email).split(/[\s._-]+/).filter(Boolean);
    return ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
  }

  function colorOf(email) {
    let h = 0;
    for (const c of String(email)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return `hsl(${h % 360} 55% 40%)`;
  }

  const STATUSES = [
    { id: 'neu', label: 'Neu', icon: '●' },
    { id: 'ausstehend', label: 'Ausstehend', icon: '◷' },
    { id: 'geschlossen', label: 'Geschlossen', icon: '✓' },
  ];
  const statusOf = (r) => (r && STATUSES.some((x) => x.id === r.status) ? r.status : 'neu');

  function tagStyle(tag) {
    let h = 0;
    for (const c of String(tag).toLowerCase()) h = (h * 37 + c.charCodeAt(0)) >>> 0;
    const hue = h % 360;
    return `background:hsl(${hue} 70% 92%);color:hsl(${hue} 55% 28%);border-color:hsl(${hue} 50% 78%)`;
  }

  function tagChip(tag, removable) {
    return `<span class="ti-tag" style="${tagStyle(tag)}">${esc(tag)}${removable ? `<button class="ti-tag-x" data-tag="${esc(tag)}" title="Tag entfernen">×</button>` : ''}</span>`;
  }

  function fmt(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function storeInList(record) {
    if (!record) return;
    for (const [id, r] of listMap) if (r.key === record.key) listMap.delete(id);
    const entry = { ...record, noteCount: record.notes ? record.notes.filter((n) => n.type !== 'system').length : record.noteCount || 0 };
    for (const id of record.threadIds || []) listMap.set(id, entry);
    if (cur.threadId) listMap.set(cur.threadId, entry);
  }

  function requestSync(force) {
    send({ type: 'sync', force: !!force });
  }
  function syncFolders() { requestSync(false); }

  // ------------------------------------------------------------ geöffnete E-Mail

  function visibleHeading() {
    for (const h of document.querySelectorAll('h2[data-legacy-thread-id]')) {
      if (h.offsetParent !== null) return h;
    }
    return null;
  }

  function anchorFor(h) {
    return h.closest('.ha') || h.parentElement;
  }

  async function openThread(threadId) {
    cur = { threadId, record: null, loading: true, busy: false, error: '', pending: null, comment: '', tagOpen: false, tagQuery: '' };
    renderPanel();
    try {
      const data = await api('get', { threadId });
      if (cur.threadId !== threadId) return;
      applyMeta(data);
      cur.record = data.record;
      setTimeout(sendPresence, 0);
    } catch (e) {
      if (cur.threadId !== threadId) return;
      cur.error = e.message;
      if (e.code === 'NOT_CONFIGURED' || e.code === 'AUTH') setConfigError(e.code);
    }
    cur.loading = false;
    renderPanel();
  }

  async function mutate(action, extra) {
    if (!cur.record || cur.busy) return;
    const threadId = cur.threadId;
    const r = cur.record;
    cur.busy = true;
    cur.error = '';
    renderPanel();
    try {
      const data = await api(action, { threadId, key: r.key, subject: r.subject, from: r.from, inbox: r.inbox, ...extra });
      applyMeta(data);
      if (cur.threadId === threadId) cur.record = data.record;
      storeInList(data.record);
      decorateRows();
      // Eigene Team-Ordner (Zugewiesen/…) gleich mitziehen
      if (action === 'assign' || action === 'status') requestSync(true);
      return true;
    } catch (e) {
      if (cur.threadId === threadId) cur.error = e.message;
      return false;
    } finally {
      if (cur.threadId === threadId) {
        cur.busy = false;
        renderPanel();
      }
    }
  }

  // ------------------------------------------------------------ Seitenleiste rechts + Chip am Betreff

  const SIDEBAR_W = 300;
  let sidebarOpen = true;
  let pushedMain = null; // Gmail-Hauptbereich, den wir zur Seite gerückt haben
  store('local', 'get', 'sidebarOpen').then(({ sidebarOpen: v }) => {
    if (v === false) { sidebarOpen = false; applySidebarState(); }
  });

  function setSidebarOpen(open) {
    sidebarOpen = open;
    store('local', 'set', { sidebarOpen: open });
    applySidebarState();
  }

  function sidebarEl() {
    let el = document.getElementById('ti-sidebar');
    if (!el) {
      el = document.createElement('aside');
      el.id = 'ti-sidebar';
      el.innerHTML = `
        <div class="ti-sb-head">
          <span class="ti-sb-title">Team-Inbox</span>
          <span class="ti-sb-inbox"></span>
          <button class="ti-icon-btn ti-collapse" title="Einklappen" aria-label="Einklappen">
            <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M8.6 16.6 13.2 12 8.6 7.4 10 6l6 6-6 6z"/></svg>
          </button>
        </div>
        <div class="ti-sb-presence" hidden></div>
        <div id="ti-panel" class="ti-sb-body"></div>`;
      // Gmail-Tastenkürzel nicht auslösen, während man in der Leiste tippt
      for (const ev of ['keydown', 'keypress', 'keyup']) el.addEventListener(ev, (e) => e.stopPropagation());
      el.querySelector('.ti-collapse').onclick = () => setSidebarOpen(false);
      document.body.appendChild(el);

      const tab = document.createElement('button');
      tab.id = 'ti-tab';
      tab.title = 'Team-Inbox aufklappen';
      tab.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M15.4 7.4 10.8 12l4.6 4.6L14 18l-6-6 6-6z"/></svg><span>Team</span>';
      tab.onclick = () => setSidebarOpen(true);
      document.body.appendChild(tab);
    }
    return el;
  }

  /** Rechter Rand: links neben Gmails eigener Symbolleiste (Kalender, Notizen, …), falls vorhanden. */
  function rightInset() {
    const probe = document.elementFromPoint(window.innerWidth - 12, Math.round(window.innerHeight / 2));
    let el = probe;
    while (el && el !== document.body) {
      if (el.id === 'ti-sidebar' || el.id === 'ti-tab') return 0;
      const r = el.getBoundingClientRect();
      if (r.width > 30 && r.width < 90 && r.height > window.innerHeight * 0.5 && r.right >= window.innerWidth - 2) {
        return Math.round(window.innerWidth - r.left);
      }
      el = el.parentElement;
    }
    return 0;
  }

  function mainArea() {
    const h = visibleHeading();
    return (h && h.closest('div[role="main"]')) || document.querySelector('div[role="main"]');
  }

  /** Dunkles Gmail-Design erkennen (unabhängig von der Systemeinstellung). */
  function detectTheme() {
    const el = mainArea() || document.body;
    let node = el, bg = '';
    while (node && node !== document.documentElement) {
      bg = getComputedStyle(node).backgroundColor;
      if (bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) break;
      node = node.parentElement;
    }
    const m = (bg || '').match(/\d+/g);
    const dark = m ? (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) < 100 : false;
    document.documentElement.classList.toggle('ti-dark', dark);
  }

  function layoutSidebar() {
    detectTheme();
    const sb = document.getElementById('ti-sidebar');
    const tab = document.getElementById('ti-tab');
    if (!sb) return;
    const visible = !!cur.threadId && !!visibleHeading();
    const main = mainArea();
    const top = main ? Math.max(56, Math.round(main.getBoundingClientRect().top)) : 64;
    const inset = rightInset();
    sb.style.top = top + 'px';
    sb.style.right = (inset + 8) + 'px';
    sb.style.width = SIDEBAR_W + 'px';
    tab.style.top = (top + 12) + 'px';
    tab.style.right = inset + 'px';
    sb.hidden = !(visible && sidebarOpen);
    tab.hidden = !(visible && !sidebarOpen);
    // Hinweis-Karten (Warnung, Aktivierung …) nicht über die Seitenleiste legen
    const cards = document.getElementById('ti-cards');
    if (cards) cards.style.right = (visible && sidebarOpen ? inset + 8 + SIDEBAR_W + 16 : 24) + 'px';

    // Platz schaffen: Gmail-Hauptbereich nach links rücken. Klappt das nicht sauber, liegt die Leiste darüber.
    const want = visible && sidebarOpen;
    if (pushedMain && (!want || pushedMain !== main)) {
      pushedMain.style.marginRight = '';
      pushedMain = null;
    }
    if (want && main && !pushedMain && main.dataset.tiNoPush !== '1') {
      const before = main.getBoundingClientRect();
      const gap = Math.max(0, Math.round(before.right - (window.innerWidth - inset - 8 - SIDEBAR_W - 8)));
      if (gap > 0) {
        main.style.marginRight = gap + 'px';
        const after = main.getBoundingClientRect();
        const ok = after.right <= window.innerWidth - inset - SIDEBAR_W - 8 + 4 && after.width > 360 && after.left === before.left;
        if (ok) pushedMain = main;
        else { main.style.marginRight = ''; main.dataset.tiNoPush = '1'; }
      }
    }
  }

  function applySidebarState() {
    if (!document.getElementById('ti-sidebar')) return;
    layoutSidebar();
    renderChip();
  }

  window.addEventListener('resize', () => applySidebarState());

  /** Kleiner Chip neben dem Betreff – wie Gmails eigene Label-Chips. Klick klappt die Leiste auf/zu. */
  function renderChip() {
    const h = visibleHeading();
    if (!h || h.getAttribute('data-legacy-thread-id') !== cur.threadId) return;
    let chip = document.getElementById('ti-chip');
    if (!chip || !h.parentElement.contains(chip)) {
      if (chip) chip.remove();
      chip = document.createElement('span');
      chip.id = 'ti-chip';
      chip.setAttribute('role', 'button');
      chip.tabIndex = 0;
      chip.onclick = () => setSidebarOpen(!sidebarOpen);
      h.insertAdjacentElement('afterend', chip);
    }
    let html;
    const r = cur.record;
    if (configError === 'AUTH') html = '<span class="ti-chip-cta">Team-Inbox aktivieren</span>';
    else if (!r) html = '<span class="ti-chip-muted">Team-Inbox …</span>';
    else {
      const parts = [];
      const replying = presence.filter((p) => p.state === 'replying');
      const viewing = presence.filter((p) => p.state !== 'replying');
      if (replying.length) parts.push(`<span class="ti-chip-warn">✏️ ${esc(nameOf(replying[0].email).split(' ')[0])} antwortet</span>`);
      else if (viewing.length) parts.push(`<span class="ti-chip-muted">👀 ${esc(nameOf(viewing[0].email).split(' ')[0])}</span>`);
      parts.push(r.assignee
        ? `<span class="ti-avatar ti-avatar-xs" style="background:${colorOf(r.assignee)}">${esc(initials(r.assignee))}</span>${esc(nameOf(r.assignee))}`
        : '<span class="ti-chip-muted">Nicht zugewiesen</span>');
      const st = STATUSES.find((x) => x.id === statusOf(r));
      parts.push(`<span class="ti-chip-status ti-st-${st.id}">${st.icon} ${st.label}</span>`);
      const tagCount = (r.tags || []).length;
      if (tagCount) parts.push(tagCount === 1 ? esc(r.tags[0]) : `${tagCount} Tags`);
      const notes = (r.notes || []).filter((n) => n.type !== 'system').length;
      if (notes) parts.push(`✎ ${notes}`);
      html = parts.join('<span class="ti-chip-sep">·</span>');
    }
    const sig = html + sidebarOpen;
    if (chip.dataset.sig !== sig) {
      chip.dataset.sig = sig;
      chip.innerHTML = html;
      chip.title = sidebarOpen ? 'Team-Inbox einklappen' : 'Team-Inbox aufklappen';
      chip.classList.toggle('ti-chip-open', sidebarOpen);
    }
  }

  function ensurePanel() {
    sidebarEl();
    layoutSidebar();
    return document.getElementById('ti-panel');
  }

  function renderPanel() {
    const heading = visibleHeading();
    if (!heading || heading.getAttribute('data-legacy-thread-id') !== cur.threadId) return;
    const panel = ensurePanel();
    panel.dataset.threadId = cur.threadId;
    renderChip();
    const scrollTop = panel.scrollTop;
    const inboxEl = document.querySelector('#ti-sidebar .ti-sb-inbox');

    const oldText = panel.querySelector('.ti-note-input');
    const draft = oldText ? oldText.value : '';

    if (cur.loading) {
      inboxEl.textContent = '';
      panel.innerHTML = '<div class="ti-sec ti-muted">Lade …</div>';
      return;
    }
    if (!cur.record) {
      inboxEl.textContent = '';
      if (configError === 'AUTH') {
        panel.innerHTML = `<div class="ti-sec">
          <p>Die Team-Inbox ist für dich noch nicht aktiviert – ein Klick genügt.</p>
          <button class="ti-btn ti-primary ti-activate-btn">Team-Inbox aktivieren</button></div>`;
        panel.querySelector('.ti-activate-btn').onclick = () => startActivation();
        return;
      }
      panel.innerHTML = `<div class="ti-sec"><p class="ti-error">${esc(cur.error || 'Unbekannter Fehler')}</p>
        ${configError ? '' : '<button class="ti-btn ti-retry">Erneut versuchen</button>'}</div>`;
      const rt = panel.querySelector('.ti-retry');
      if (rt) rt.onclick = () => openThread(cur.threadId);
      return;
    }

    const r = cur.record;
    const status = statusOf(r);
    const assignee = (r.assignee || '').toLowerCase();
    // Bei Mails aus einem Team-Postfach nur dessen Mitglieder zur Auswahl anbieten
    const ib = inboxOf(r.inbox);
    inboxEl.innerHTML = ib ? `<span class="ti-inbox" title="${esc(ib.address)}">${esc(ib.name)}</span>` : '';
    const people = ib && ib.members.length ? team.filter((t) => ib.members.includes(t.email)) : team;
    const shown = cur.pending !== null ? cur.pending : assignee; // im Dropdown angezeigter Wert
    const sel = (v) => (v === shown ? ' selected' : '');
    const options = [`<option value=""${sel('')}>Niemand (Team-Postfach)</option>`]
      .concat(people.map((t) => `<option value="${esc(t.email)}"${sel(t.email)}>${esc(t.name || t.email)}${t.email === me ? ' (ich)' : ''}</option>`));
    if (assignee && !people.some((t) => t.email === assignee)) {
      options.push(`<option value="${esc(assignee)}"${sel(assignee)}>${esc(nameOf(assignee))}</option>`);
    }

    const notes = (r.notes || []).map((n) => n.type === 'system' ? `
      <div class="ti-sys"><span class="ti-avatar ti-avatar-xs" style="background:${colorOf(n.author)}">${esc(initials(n.author))}</span>
        <span class="ti-sys-text"><b>${esc(nameOf(n.author))}</b> ${esc(n.text)} <span class="ti-muted">· ${esc(fmt(n.createdAt))}</span></span></div>` : `
      <div class="ti-note">
        <div class="ti-note-meta"><span class="ti-avatar ti-avatar-sm" style="background:${colorOf(n.author)}">${esc(initials(n.author))}</span>
          <b>${esc(nameOf(n.author))}</b><span class="ti-muted">${esc(fmt(n.createdAt))}</span></div>
        <div class="ti-note-text">${esc(n.text)}</div>
      </div>`).join('');

    panel.innerHTML = `
      <div class="ti-sec">
        <div class="ti-sec-title">Zuständig</div>
        <select class="ti-assign" ${cur.busy ? 'disabled' : ''}>${options.join('')}</select>
        ${assignee !== me && me && cur.pending === null ? `<div class="ti-row"><button class="ti-btn ti-text ti-me" ${cur.busy ? 'disabled' : ''}>Mir zuweisen</button></div>` : ''}
        ${cur.pending !== null ? `
        <div class="ti-pending">
          <div>${cur.pending ? `Weitergeben an <b>${esc(nameOf(cur.pending))}</b>` : 'Zuweisung aufheben – die Mail bleibt im Team-Postfach'}</div>
          <input type="text" class="ti-comment" placeholder="Warum? (optional)">
          <div class="ti-row">
            <button class="ti-btn ti-primary ti-confirm" ${cur.busy ? 'disabled' : ''}>${cur.pending ? 'Zuweisen' : 'Aufheben'}</button>
            <button class="ti-btn ti-text ti-cancel" ${cur.busy ? 'disabled' : ''}>Abbrechen</button>
          </div>
        </div>` : ''}
      </div>

      <div class="ti-sec">
        <div class="ti-sec-title">Status</div>
        <div class="ti-seg" role="radiogroup" aria-label="Status">
          ${STATUSES.map((x) => `<button class="ti-seg-btn ti-st-${x.id} ${x.id === status ? 'ti-seg-on' : ''}" role="radio"
              aria-checked="${x.id === status}" data-status="${x.id}" ${cur.busy ? 'disabled' : ''}>${x.icon} ${x.label}</button>`).join('')}
        </div>
        <div class="ti-muted ti-seg-hint">${{
          neu: 'Noch nicht bearbeitet – gilt im Team als ungelesen.',
          ausstehend: 'Wir warten auf eine Info. Antwortet der Kunde, wird die Mail automatisch wieder „Neu“.',
          geschlossen: 'Fertig – nicht mehr im Posteingang. Antwortet der Kunde, wird sie automatisch wieder „Neu“.',
        }[status]}</div>
      </div>

      <div class="ti-sec">
        <div class="ti-sec-title">Tags</div>
        <div class="ti-tags">
          ${(r.tags || []).map((t) => tagChip(t, true)).join('')}
          ${cur.tagOpen ? '' : `<button class="ti-btn ti-btn-sm ti-tag-add" ${cur.busy ? 'disabled' : ''}>+ Tag</button>`}
        </div>
        ${cur.tagOpen ? `
        <div class="ti-tagpicker">
          <div class="ti-row"><input type="text" class="ti-tag-input" maxlength="30" placeholder="Suchen oder neu anlegen …">
          <button class="ti-btn ti-text ti-tag-close">Fertig</button></div>
          <div class="ti-tag-suggest"></div>
        </div>` : ''}
      </div>

      ${cur.error ? `<div class="ti-sec ti-error">${esc(cur.error)}</div>` : ''}

      <div class="ti-sec ti-sec-notes">
        <div class="ti-sec-title">Notizen &amp; Verlauf</div>
        <div class="ti-notes">${notes || '<div class="ti-muted">Noch nichts – schreib die erste interne Notiz.</div>'}</div>
        <div class="ti-add">
          <textarea class="ti-note-input" rows="2" placeholder="Interne Notiz (nur fürs Team) …"></textarea>
          <div class="ti-row ti-row-end">
            ${cur.busy ? '<span class="ti-muted">Speichere …</span>' : '<span class="ti-muted ti-hint">Strg+Enter</span>'}
            <button class="ti-btn ti-primary ti-save" ${cur.busy ? 'disabled' : ''}>Speichern</button>
          </div>
        </div>
      </div>`;
    panel.scrollTop = scrollTop;

    const ta = panel.querySelector('.ti-note-input');
    ta.value = draft;

    // Weitergeben: erst Empfänger wählen, dann optional Begründung, dann bestätigen
    panel.querySelector('.ti-assign').onchange = (e) => {
      cur.pending = e.target.value === assignee ? null : e.target.value;
      cur.comment = '';
      renderPanel();
      const c = panel.querySelector('.ti-comment');
      if (c) c.focus();
    };
    const commentEl = panel.querySelector('.ti-comment');
    if (commentEl) {
      commentEl.value = cur.comment || '';
      commentEl.oninput = () => { cur.comment = commentEl.value; };
      const confirmAssign = async () => {
        const target = cur.pending;
        if (await mutate('assign', { assignee: target, comment: cur.comment })) {
          cur.pending = null;
          cur.comment = '';
          renderPanel();
        }
      };
      panel.querySelector('.ti-confirm').onclick = confirmAssign;
      commentEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirmAssign(); } });
      panel.querySelector('.ti-cancel').onclick = () => { cur.pending = null; cur.comment = ''; renderPanel(); };
    }
    // ---- Tags
    panel.querySelectorAll('.ti-tag-x').forEach((b) => {
      b.onclick = () => mutate('tag', { op: 'remove', tag: b.dataset.tag });
    });
    const addBtn = panel.querySelector('.ti-tag-add');
    if (addBtn) addBtn.onclick = () => { cur.tagOpen = true; cur.tagQuery = ''; renderPanel(); };
    const tagInput = panel.querySelector('.ti-tag-input');
    if (tagInput) {
      const suggestEl = panel.querySelector('.ti-tag-suggest');
      const addTag = async (tag) => {
        tag = String(tag || '').trim();
        if (!tag) return;
        cur.tagQuery = '';
        await mutate('tag', { op: 'add', tag });
        const i = panel.querySelector('.ti-tag-input');
        if (i) i.focus();
      };
      const renderSuggest = () => {
        const q = cur.tagQuery.trim().toLowerCase();
        const have = (r.tags || []).map((t) => t.toLowerCase());
        const avail = allTags.filter((t) => !have.includes(t.toLowerCase()) && (!q || t.toLowerCase().includes(q)));
        const exact = allTags.some((t) => t.toLowerCase() === q) || have.includes(q);
        suggestEl.innerHTML =
          (avail.length ? `<span class="ti-muted">${q ? 'Passende Tags:' : 'Vorhandene Tags:'}</span>` +
            avail.map((t) => `<button class="ti-tag ti-tag-pick" style="${tagStyle(t)}" data-tag="${esc(t)}">${esc(t)}</button>`).join('') : '') +
          (q && !exact ? `<button class="ti-tag ti-tag-new" data-tag="${esc(cur.tagQuery.trim())}">+ Neu anlegen: „${esc(cur.tagQuery.trim())}“</button>` : '') +
          (!avail.length && (!q || exact) ? '<span class="ti-muted">Tippe einen Namen, um einen neuen Tag anzulegen.</span>' : '');
        suggestEl.querySelectorAll('button').forEach((b) => { b.onclick = () => addTag(b.dataset.tag); });
      };
      tagInput.value = cur.tagQuery;
      tagInput.oninput = () => { cur.tagQuery = tagInput.value; renderSuggest(); };
      tagInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const q = cur.tagQuery.trim().toLowerCase();
          const have = (r.tags || []).map((t) => t.toLowerCase());
          // Enter: exakter Treffer, sonst erster passender vorhandener Tag, sonst neu anlegen
          const match = allTags.find((t) => t.toLowerCase() === q) ||
            allTags.find((t) => !have.includes(t.toLowerCase()) && t.toLowerCase().includes(q));
          addTag(match || cur.tagQuery);
        } else if (e.key === 'Escape') {
          cur.tagOpen = false; renderPanel();
        }
      });
      panel.querySelector('.ti-tag-close').onclick = () => { cur.tagOpen = false; renderPanel(); };
      renderSuggest();
      if (!cur.busy) setTimeout(() => tagInput.focus(), 0);
    }

    const meBtn = panel.querySelector('.ti-me');
    if (meBtn) meBtn.onclick = async () => { if (await mutate('assign', { assignee: me })) { cur.pending = null; renderPanel(); } };
    panel.querySelectorAll('.ti-seg-btn').forEach((b) => {
      b.onclick = () => { if (b.dataset.status !== status) mutate('status', { status: b.dataset.status }); };
    });
    const save = async () => {
      const text = ta.value.trim();
      if (!text) return;
      if (await mutate('addNote', { text })) {
        const t = panel.querySelector('.ti-note-input');
        if (t) t.value = '';
      }
    };
    panel.querySelector('.ti-save').onclick = save;
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
    });
  }

  // ------------------------------------------------------------ Posteingangsliste

  async function refreshList(force) {
    if (listLoading || configError) return;
    if (!force && Date.now() - listLoadedAt < LIST_REFRESH_MS) return;
    listLoading = true;
    try {
      const data = await api('list');
      applyMeta(data);
      const map = new Map();
      for (const r of data.records) for (const id of r.threadIds) map.set(id, r);
      listMap = map;
      decorateRows();
      // Wurde mir seit dem letzten Mal etwas Neues zugewiesen (oder weggenommen)? → Ordner/Posteingang sofort abgleichen
      const mine = data.records.filter((r) => r.assignee === me && statusOf(r) !== 'geschlossen').map((r) => r.key).sort().join('|');
      if (lastMine !== null && mine !== lastMine) requestSync(true);
      lastMine = mine;
    } catch (e) {
      if (e.code === 'NOT_CONFIGURED' || e.code === 'AUTH') setConfigError(e.code);
    } finally {
      listLoadedAt = Date.now();
      listLoading = false;
    }
  }

  function decorateRows() {
    for (const row of document.querySelectorAll('tr.zA')) {
      const idEl = row.querySelector('[data-legacy-thread-id]');
      if (!idEl) continue;
      const r = listMap.get(idEl.getAttribute('data-legacy-thread-id'));
      const sig = r ? [r.assignee, r.status, r.noteCount, (r.tags || []).join(',')].join('|') : '';
      let badge = row.querySelector('.ti-badge');
      if ((badge ? badge.dataset.sig : '') === sig && (sig === '' || badge)) continue;
      if (!sig || (!r.assignee && !r.noteCount && !(r.tags || []).length)) {
        if (badge) badge.remove();
        continue;
      }
      if (!badge) {
        const host = row.querySelector('.xT') || (row.querySelector('.bog') || {}).parentElement;
        if (!host) continue;
        badge = document.createElement('span');
        badge.className = 'ti-badge';
        host.prepend(badge);
      }
      badge.dataset.sig = sig;
      const st = statusOf(r);
      const done = st === 'geschlossen';
      badge.title = (r.assignee ? 'Zugewiesen an ' + nameOf(r.assignee) : 'Nicht zugewiesen') +
        ' · ' + STATUSES.find((x) => x.id === st).label + (r.noteCount ? ` · ${r.noteCount} Notiz(en)` : '') +
        ((r.tags || []).length ? ' · Tags: ' + r.tags.join(', ') : '');
      badge.innerHTML =
        (r.assignee ? `<span class="ti-avatar ${done ? 'ti-avatar-done' : ''}" style="background:${colorOf(r.assignee)}">${esc(initials(r.assignee))}</span>` : '') +
        (st === 'geschlossen' ? '<span class="ti-check">✓</span>' : st === 'ausstehend' ? '<span class="ti-pend" title="Ausstehend">◷</span>' : '') +
        (r.noteCount ? `<span class="ti-notecount">✎${r.noteCount}</span>` : '') +
        (r.tags || []).slice(0, 3).map((t) => `<span class="ti-tag ti-tag-xs" style="${tagStyle(t)}">${esc(t)}</span>`).join('') +
        ((r.tags || []).length > 3 ? `<span class="ti-muted">+${r.tags.length - 3}</span>` : '');
    }
  }

  // ------------------------------------------------------------ Wer ist gerade in dieser Mail? (Kollisionsschutz)

  let presence = [];          // andere Personen in dieser Mail: [{ email, state: 'viewing' | 'replying' }]
  let presenceKey = null;     // Mail, für die wir zuletzt gemeldet haben
  let presenceState = null;
  let presenceSentAt = 0;
  let collisionDismissed = '';

  /** Ist in der geöffneten Mail gerade ein Antwortfeld offen? */
  function myReplyState() {
    const main = mainArea();
    if (!main) return 'viewing';
    for (const el of main.querySelectorAll('[contenteditable="true"][g_editable="true"], div[contenteditable="true"][role="textbox"]')) {
      if (el.offsetParent !== null) return 'replying';
    }
    return 'viewing';
  }

  function sendPresence() {
    const key = cur.record && cur.threadId ? cur.record.key : null;
    if (key !== presenceKey && presenceKey) {
      api('presence', { key: presenceKey, state: 'gone' }).catch(() => {});
      presence = [];
      renderPresence();
    }
    if (!key || configError || document.hidden) { presenceKey = key; return; }
    const state = myReplyState();
    const due = key !== presenceKey || state !== presenceState || Date.now() - presenceSentAt > 15000;
    presenceKey = key;
    if (!due) return;
    presenceState = state;
    presenceSentAt = Date.now();
    api('presence', { key, state }).then((d) => {
      if (presenceKey !== key) return;
      presence = (d && d.others) || [];
      renderPresence();
    }).catch(() => {});
  }

  function renderPresence() {
    const box = document.querySelector('#ti-sidebar .ti-sb-presence');
    if (box) {
      const html = presence
        .slice().sort((a, b) => (a.state === 'replying' ? -1 : 1) - (b.state === 'replying' ? -1 : 1))
        .map((p) => p.state === 'replying'
          ? `<div class="ti-presence ti-presence-warn"><span class="ti-avatar ti-avatar-xs" style="background:${colorOf(p.email)}">${esc(initials(p.email))}</span><span><b>${esc(nameOf(p.email))}</b> antwortet gerade</span></div>`
          : `<div class="ti-presence"><span class="ti-avatar ti-avatar-xs" style="background:${colorOf(p.email)}">${esc(initials(p.email))}</span><span>${esc(nameOf(p.email))} sieht sich das gerade an</span></div>`)
        .join('');
      if (box.innerHTML !== html) box.innerHTML = html;
      box.hidden = !html;
    }
    renderChip();
    renderCollisionCard();
  }

  /** Deutliche Warnung, wenn ich antworte, während jemand anderes auch schon antwortet. */
  function renderCollisionCard() {
    const other = presence.find((p) => p.state === 'replying');
    const id = presenceKey + '|' + (other ? other.email : '');
    let card = document.getElementById('ti-collision');
    if (!other || presenceState !== 'replying' || collisionDismissed === id) { if (card) card.remove(); return; }
    if (card && card.dataset.id === id) return;
    if (!card) {
      card = document.createElement('div');
      card.id = 'ti-collision';
      card.className = 'ti-card ti-card-warn';
      cardsHost().prepend(card);
    }
    card.dataset.id = id;
    card.innerHTML = `
      <div class="ti-card-title">⚠️ ${esc(nameOf(other.email))} antwortet gerade auch</div>
      <p>Damit der Kunde nicht zwei Antworten bekommt: kurz absprechen, wer antwortet – oder in der Team-Leiste eine Notiz hinterlassen.</p>
      <div class="ti-card-actions"><button class="ti-btn ti-primary ti-ok">Verstanden</button></div>`;
    card.querySelector('.ti-ok').onclick = () => { collisionDismissed = id; card.remove(); };
  }

  every(sendPresence, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { presenceSentAt = 0; sendPresence(); } });

  // ------------------------------------------------------------ Aktivierung (ein Klick)

  function cardsHost() {
    let host = document.getElementById('ti-cards');
    if (!host) {
      host = document.createElement('div');
      host.id = 'ti-cards';
      for (const ev of ['keydown', 'keypress', 'keyup']) host.addEventListener(ev, (e) => e.stopPropagation());
      document.body.appendChild(host);
      layoutSidebar();
    }
    return host;
  }

  let activationHiddenForSession = false;

  function setConfigError(code) {
    configError = code;
    if (code === 'AUTH' && !activationHiddenForSession) showActivationCard();
  }

  function showActivationCard(state = 'idle', text = '') {
    let card = document.getElementById('ti-activate');
    if (!card) {
      card = document.createElement('div');
      card.id = 'ti-activate';
      card.className = 'ti-card';
      cardsHost().prepend(card);
    }
    if (state === 'done') {
      card.innerHTML = `<div class="ti-card-title">✅ Team-Inbox ist aktiviert</div>
        <p>Deine Team-Ordner erscheinen links in den nächsten Minuten.</p>`;
      setTimeout(() => card.remove(), 4000);
      return;
    }
    card.innerHTML = `
      <div class="ti-card-title">👋 Willkommen bei der Team-Inbox</div>
      <p>Einmal aktivieren, dann siehst du Team-Postfächer, Zuweisungen, Tags und Notizen direkt hier in Gmail.</p>
      ${state === 'waiting'
        ? '<p class="ti-card-wait">Ein Google-Fenster ist offen – bitte dort auf <b>„Zulassen“</b> klicken. Es schließt sich danach von selbst.</p>'
        : `${text ? `<p class="ti-error">${esc(text)}</p>` : ''}
           <div class="ti-card-actions">
             <button class="ti-btn ti-primary ti-go">Team-Inbox aktivieren</button>
             <button class="ti-btn ti-link ti-later">Später</button>
           </div>`}`;
    const go = card.querySelector('.ti-go');
    if (go) go.onclick = () => startActivation();
    const later = card.querySelector('.ti-later');
    if (later) later.onclick = () => { activationHiddenForSession = true; card.remove(); };
  }

  function startActivation() {
    showActivationCard('waiting');
    send({ type: 'activate' }, (r, lastError) => {
      if (lastError) return showActivationCard('idle', 'Bitte Gmail neu laden und nochmal versuchen.');
      if (r && r.ok) onConnected();
      else showActivationCard('idle', (r && r.message) || 'Das hat nicht geklappt. Bitte nochmal versuchen.');
    });
  }

  function onConnected() {
    configError = '';
    listLoadedAt = 0;
    showActivationCard('done');
    if (cur.threadId) openThread(cur.threadId);
    refreshList(true);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'connected' && configError) onConnected();
  });

  // ------------------------------------------------------------ Assistent „Senden als info@“

  let sendAsPollUntil = 0;

  async function renderSendAsCard() {
    const { lastSyncResult, sendAsLater = {} } = await store('local', 'get', ['lastSyncResult', 'sendAsLater']);
    const list = (lastSyncResult && lastSyncResult.ok && lastSyncResult.data && lastSyncResult.data.sendAs) || [];
    const item = list.find((x) => !x.ok && !(sendAsLater[x.address] > Date.now()));
    let card = document.getElementById('ti-sendas');
    if (!item || configError) { if (card) card.remove(); return; }
    if (!card) {
      card = document.createElement('div');
      card.id = 'ti-sendas';
      card.className = 'ti-card';
      cardsHost().appendChild(card);
    }
    const sig = JSON.stringify(item);
    if (card.dataset.sig === sig) return;
    card.dataset.sig = sig;

    const copyBtn = (v) => `<button class="ti-copy" data-copy="${esc(v)}" title="Kopieren">Kopieren</button>`;
    let body;
    if (item.link) {
      body = `<p>Fast geschafft! Google hat die Bestätigung für <b>${esc(item.address)}</b> geschickt.</p>
        <div class="ti-card-actions"><a class="ti-btn ti-primary ti-confirm-link" href="${esc(item.link)}" target="_blank" rel="noopener">Jetzt bestätigen</a>
        <button class="ti-btn ti-link ti-later">Später</button></div>`;
    } else if (item.pending) {
      body = `<p>Bestätigung für <b>${esc(item.address)}</b> ist angefordert. Sobald Googles Mail da ist, erscheint hier der Button „Jetzt bestätigen“.</p>
        <div class="ti-card-actions"><button class="ti-btn ti-link ti-later">Später</button></div>`;
    } else {
      body = `<p>Damit Kunden deine Antworten von <b>${esc(item.address)}</b> bekommen – einmalig, ca. 1 Minute:</p>
        <ol>
          <li>Auf <b>„Einstellungen öffnen“</b> klicken, dann bei „Senden als“ auf <b>„Weitere E-Mail-Adresse hinzufügen“</b>.</li>
          <li>Eintragen:<br>
            Name: <code>${esc(item.name)}</code> ${copyBtn(item.name)}<br>
            E-Mail: <code>${esc(item.address)}</code> ${copyBtn(item.address)}<br>
            → <b>„Nächster Schritt“</b> → <b>„Bestätigung senden“</b>.</li>
          <li>Das war's – den Bestätigen-Button zeige ich dir dann hier.</li>
        </ol>
        <div class="ti-card-actions"><button class="ti-btn ti-primary ti-open-settings">Einstellungen öffnen</button>
        <button class="ti-btn ti-link ti-later">Später</button></div>`;
    }
    card.innerHTML = `<div class="ti-card-title">✉️ Als ${esc(item.address)} antworten</div>${body}`;

    card.querySelectorAll('.ti-copy').forEach((b) => {
      b.onclick = async () => {
        try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = '✓ Kopiert'; } catch { b.textContent = 'Bitte markieren'; }
        setTimeout(() => { b.textContent = 'Kopieren'; }, 1500);
      };
    });
    const settings = card.querySelector('.ti-open-settings');
    if (settings) settings.onclick = () => {
      location.hash = '#settings/accounts';
      sendAsPollUntil = Date.now() + 15 * 60 * 1000; // die nächsten 15 Minuten öfter nachsehen
    };
    const confirmLink = card.querySelector('.ti-confirm-link');
    if (confirmLink) confirmLink.onclick = () => {
      sendAsPollUntil = Date.now() + 5 * 60 * 1000;
      setTimeout(() => requestSync(true), 8000);
    };
    const later = card.querySelector('.ti-later');
    if (later) later.onclick = async () => {
      const { sendAsLater: l = {} } = await store('local', 'get', 'sendAsLater');
      l[item.address] = Date.now() + 3 * 24 * 3600 * 1000;
      await store('local', 'set', { sendAsLater: l });
      card.remove();
    };
  }

  every(() => { if (Date.now() < sendAsPollUntil) requestSync(true); }, 60 * 1000);

  // ------------------------------------------------------------ Hauptschleife

  function tick() {
    const h = visibleHeading();
    if (h) {
      const id = h.getAttribute('data-legacy-thread-id');
      if (id !== cur.threadId) openThread(id);
      else {
        if (!document.getElementById('ti-panel')) renderPanel();
        renderChip();
        layoutSidebar();
      }
    } else if (cur.threadId) {
      cur.threadId = null;
      layoutSidebar();
      sendPresence();
    }
    decorateRows();
    refreshList(false);
  }

  let timer = null;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; if (alive()) tick(); else shutdown(); }, 250);
  };
  observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', schedule);
  every(() => refreshList(false), LIST_REFRESH_MS);

  // Team-Ordner links in Gmail abgleichen (Hintergrund drosselt auf alle 4 Minuten)
  syncFolders();
  every(syncFolders, 5 * 60 * 1000);

  chrome.storage.onChanged.addListener((changes) => {
    // Neue Web-App-URL in den Einstellungen → Fehlerzustand zurücksetzen
    if (changes.webAppUrl) {
      configError = '';
      listLoadedAt = 0;
      if (cur.threadId) openThread(cur.threadId);
      refreshList(true);
    }
    if (changes.lastSyncResult) renderSendAsCard();
  });
  renderSendAsCard();

  tick();
})();
