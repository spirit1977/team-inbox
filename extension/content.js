// Team-Inbox: Panel in der geöffneten E-Mail + Markierungen in der Posteingangsliste.
(() => {
  'use strict';

  // Nur im normalen Gmail-Fenster laufen – nicht in kleinen Nebenfenstern wie
  // „Weitere E-Mail-Adresse hinzufügen“, Druckansicht oder „Original anzeigen“.
  if (/[?&](view|ui)=/.test(location.search) || window.top !== window) return;

  const LIST_REFRESH_MS = 60 * 1000; // Sicherheitsnetz – Änderungen kommen normalerweise per „ping“ viel schneller
  const PING_MS = 4 * 1000;          // so oft wird kurz gefragt „hat sich im Team etwas geändert?“

  let team = [];
  let inboxes = [];
  let labelNames = {}; // Kurznamen der Personen in den Gmail-Ordnern
  let root = 'Team';    // Name des Hauptordners (in den Optionen änderbar)
  let folderCounts = null; // vom letzten Abgleich: wie viele Mails wirklich in den Personen-Ordnern liegen
  let allTags = [];
  let templates = [];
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
    if (typeof pushedMain !== 'undefined' && pushedMain) pushedMain.style[pushedProp] = pushedOld;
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

  /** E-Mail-Adresse des Gmail-Kontos in diesem Tab (steht im Fenstertitel, z. B. „Posteingang - name@firma.de - Gmail“). */
  function pageAccount() {
    const m = document.title.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/);
    return m ? m[0].toLowerCase() : '';
  }
  /** Ist dieser Tab ein anderes Konto (z. B. privates @gmail.com) als das Firmenkonto der Team-Inbox? */
  function isForeign() {
    const acct = pageAccount();
    if (!acct) return false;
    if (/@(gmail|googlemail)\.com$/.test(acct)) return true;
    return !!(me && acct !== me);
  }

  function api(action, data = {}) {
    if (isForeign()) return Promise.reject(Object.assign(new Error('Anderes Konto'), { code: 'FOREIGN' }));
    return new Promise((resolve, reject) => {
      send({ type: 'api', payload: { action, ...data } }, (r, lastError) => {
        if (lastError) return reject(new Error('Die Erweiterung wurde aktualisiert. Bitte Gmail neu laden.'));
        if (r && r.ok) return resolve(r.data);
        let text = (r && (r.message || r.error)) || 'Keine Antwort';
        // Neue Funktion, aber das Script hat die neue Version noch nicht geladen
        if (/^Unbekannte Aktion/.test(text)) text = 'Das Script lädt gerade die neue Version – bitte in 2 Minuten noch einmal versuchen.';
        const err = new Error(text);
        err.code = r && r.error;
        reject(err);
      });
    });
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function applyMeta(data) {
    if (data && data.team) team = data.team;
    if (data && data.inboxes) inboxes = data.inboxes;
    if (data && data.labelNames) labelNames = data.labelNames;
    if (data && data.rootLabel) root = String(data.rootLabel);
    if (data && data.tags) allTags = data.tags;
    if (data && data.templates) templates = data.templates;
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

  function requestSync(force, quick) {
    if (isForeign()) return;
    send({ type: 'sync', force: !!force, quick: !!quick });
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
    // Sofort anzeigen, was wir aus der Liste schon wissen (Zuständig, Status, Tags) – Notizen kommen gleich nach
    const known = listMap.get(threadId);
    if (known) { cur.record = { ...known, notes: known.notes || null }; cur.loading = false; }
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

  // Änderungen sofort anzeigen, im Hintergrund der Reihe nach speichern
  let mutateQueue = Promise.resolve();
  let pendingOps = 0;
  function applyLocal(rec, action, extra) {
    const r = { ...rec, tags: [...(rec.tags || [])] };
    if (action === 'assign') r.assignee = extra.assignee || '';
    if (action === 'status') { r.status = extra.status; r.statusAt = new Date().toISOString(); }
    if (action === 'tag') {
      r.tags = r.tags.filter((t) => t.toLowerCase() !== String(extra.tag).toLowerCase());
      if (extra.op === 'add') r.tags.push(extra.tag);
    }
    return r;
  }

  /** Ordner-Zahlen links sofort anpassen (der Abgleich bestätigt sie gleich danach). */
  function folderOf(rec) {
    if (!rec || statusOf(rec) === 'geschlossen') return '';
    const ib = inboxOf(rec.inbox);
    if (!rec.assignee) return ib ? root + '/' + ib.name : '';
    return personFolder(rec.assignee, ib);
  }
  function personFolder(email, ib) {
    email = String(email || '').toLowerCase();
    const who = (labelNames[email] || nameOf(email)).replace(/[\/\\]/g, '-');
    if (!ib) return root + '/Zugewiesen/' + who;
    if (email === me) return ''; // eigene Mails: kein Ordner, nur Posteingang
    return root + '/' + ib.name + '/Aufgaben im Team/' + who;
  }
  function adjustFolderCounts(before, after) {
    if (!folderCounts) return;
    const a = folderOf(before);
    const b = folderOf(after);
    if (a === b) return;
    folderCounts = { ...folderCounts };
    if (a) folderCounts[a] = Math.max(0, (folderCounts[a] || 0) - 1);
    if (b) folderCounts[b] = (folderCounts[b] || 0) + 1;
    decorateNav();
  }

  function mutate(action, extra) {
    if (!cur.record) return Promise.resolve(false);
    const threadId = cur.threadId;
    const optimistic = action === 'assign' || action === 'status' || action === 'tag';
    const before = cur.record;
    cur.error = '';
    if (optimistic) {
      cur.record = applyLocal(cur.record, action, extra);
      adjustFolderCounts(before, cur.record);
      storeInList(cur.record);
      decorateRows();
    } else {
      cur.busy = true;
    }
    renderPanel();
    pendingOps++;
    const run = async () => {
      const r = cur.threadId === threadId ? cur.record : before;
      try {
        const data = await api(action, { threadId, key: r.key, subject: r.subject, from: r.from, inbox: r.inbox, ...extra });
        applyMeta(data);
        // Nur übernehmen, wenn nicht schon die nächste Änderung unterwegs ist (sonst springt die Anzeige zurück)
        if (pendingOps === 1) {
          if (cur.threadId === threadId) cur.record = data.record;
          storeInList(data.record);
        }
        decorateRows();
        // Eigene Team-Ordner gleich mitziehen
        if (action === 'assign' || action === 'status') requestSync(true, true);
        return true;
      } catch (e) {
        if (cur.threadId === threadId) {
          cur.error = e.message;
          if (optimistic) { adjustFolderCounts(cur.record, before); cur.record = before; storeInList(before); }
        }
        return false;
      } finally {
        pendingOps--;
        if (cur.threadId === threadId) {
          cur.busy = false;
          renderPanel();
        }
      }
    };
    const p = mutateQueue.then(run);
    mutateQueue = p.catch(() => {});
    return p;
  }

  // ------------------------------------------------------------ Seitenleiste rechts + Chip am Betreff

  const SIDEBAR_W = 280;
  const TAB_W = 44; // Breite der zugeklappten Leiste
  let sidebarOpen = true;
  let pushedMain = null; // Gmail-Hauptbereich, den wir zur Seite gerückt haben
  let pushedW = 0;
  let pushedFor = null; // zu welchem Hauptbereich die Verschiebung gehört
  let pushedProp = 'marginRight';
  let pushedOld = '';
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
      tab.innerHTML = '<span class="ti-tab-logo" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M16 11a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm-8 0a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm0 2c-2.3 0-7 1.2-7 3.5V19h14v-2.5C15 14.2 10.3 13 8 13zm8 0c-.3 0-.6 0-1 .1 1.2.8 2 2 2 3.4V19h6v-2.5c0-2.3-4.7-3.5-7-3.5z"/></svg></span>' +
        '<span class="ti-tab-who"></span><span class="ti-tab-status"></span><span class="ti-tab-label">Team-Inbox</span>';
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

  /** Nächster Bereich ab der Mail nach außen, der selbst scrollt (dort sitzt der Scrollbalken). */
  function scrollerOf(el) {
    for (let e = el, i = 0; e && e !== document.body && i < 10; e = e.parentElement, i++) {
      const oy = getComputedStyle(e).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && e.clientHeight < window.innerHeight) return e;
    }
    return el;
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
    // Nur bei Mails aus einem eingerichteten Team-Postfach (bzw. wenn die Team-Inbox noch aktiviert werden muss)
    const visible = !!cur.threadId && !!visibleHeading() && (isTeamMail() || configError === 'AUTH');
    const main = mainArea();
    // Der Bereich, der scrollt (mit Scrollbalken) – nur seine Position ist beim Scrollen fest
    const area = main ? scrollerOf(main) : null;
    const top = area ? Math.max(56, Math.round(area.getBoundingClientRect().top)) : 64;
    const inset = rightInset();
    sb.style.top = top + 'px';
    sb.style.maxHeight = Math.max(240, window.innerHeight - top - 16) + 'px'; // so hoch wie der Inhalt, nie über den Bildschirm
    sb.style.right = (inset + 6) + 'px';
    sb.style.width = SIDEBAR_W + 'px';
    tab.style.top = top + 'px';
    tab.style.right = (inset + 6) + 'px';
    sb.hidden = !(visible && sidebarOpen);
    renderTab(tab);
    tab.hidden = !(visible && !sidebarOpen);
    // Hinweis-Karten (Warnung, Aktivierung …) nicht über die Seitenleiste legen
    const cards = document.getElementById('ti-cards');
    if (cards) cards.style.right = (visible && sidebarOpen ? inset + 8 + SIDEBAR_W + 16 : 24) + 'px';

    // Platz schaffen: Gmail-Hauptbereich nach links rücken. Klappt das nicht sauber, liegt die Leiste darüber.
    // Auch zugeklappt: die Leiste bekommt ihren eigenen Platz neben dem Mailtext (liegt nicht darüber).
    // Reihenfolge von links nach rechts: Mailtext | Team-Inbox-Leiste | Scrollbalken der Mail
    const want = visible;
    const w = sidebarOpen ? SIDEBAR_W : TAB_W;
    if (pushedMain && (!want || pushedFor !== main || pushedW !== w)) {
      pushedMain.style[pushedProp] = pushedOld;
      pushedMain = null;
    }
    let right = inset + 6;
    if (want && area && main) {
      const ar = area.getBoundingClientRect();
      const bar = Math.max(0, Math.min(24, area.offsetWidth - area.clientWidth)); // Breite des Scrollbalkens
      if (!(pushedMain && pushedProp === 'marginRight' && pushedMain !== main)) right = Math.max(inset + 6, Math.round(window.innerWidth - ar.right + bar + 6));
      const limit = window.innerWidth - right - w - 8; // bis hierhin darf der Mailtext gehen
      if (!pushedMain && main.dataset.tiNoPush !== '1') {
        const tryPush = (el, prop, value) => {
          const old = el.style[prop];
          el.style[prop] = value;
          const mr = main.getBoundingClientRect();
          if (mr.right <= limit + 4 && mr.width > 300) { pushedMain = el; pushedProp = prop; pushedOld = old; pushedFor = main; pushedW = w; return true; }
          el.style[prop] = old;
          return false;
        };
        const gap = Math.round(main.getBoundingClientRect().right - limit);
        if (gap <= 0) { pushedMain = main; pushedProp = 'paddingRight'; pushedOld = main.style.paddingRight; pushedFor = main; pushedW = w; }
        else {
          // 1. Innenabstand im scrollenden Bereich → Scrollbalken bleibt ganz rechts
          const pad = (parseFloat(getComputedStyle(area).paddingRight) || 0) + gap;
          const ok = tryPush(area, 'paddingRight', pad + 'px') ||
            tryPush(main, 'marginRight', ((parseFloat(getComputedStyle(main).marginRight) || 0) + gap) + 'px');
          if (!ok) {
            // 2. Notlösung: ganzen Bereich samt Scrollbalken zur Seite rücken, Leiste ganz rechts
            right = inset + 6;
            const lim2 = window.innerWidth - right - w - 6;
            let el = area;
            for (let i = 0; i < 4 && el && el !== document.body && !pushedMain; i++, el = el.parentElement) {
              const before = area.getBoundingClientRect();
              const g2 = Math.round(before.right - lim2);
              const old = el.style.marginRight;
              el.style.marginRight = ((parseFloat(getComputedStyle(el).marginRight) || 0) + Math.max(0, g2)) + 'px';
              const after = area.getBoundingClientRect();
              if (after.right <= lim2 + 4 && after.width > 300 && Math.abs(after.left - before.left) < 2) {
                pushedMain = el; pushedProp = 'marginRight'; pushedOld = old; pushedFor = main; pushedW = w;
              } else el.style.marginRight = old;
            }
            if (!pushedMain) main.dataset.tiNoPush = '1';
          }
        }
      }
      if (pushedMain && pushedProp === 'marginRight' && pushedMain !== main) right = inset + 6;
    }
    sb.style.right = right + 'px';
    tab.style.right = right + 'px';
  }

  /** Zugeklappte Leiste: Kürzel der zuständigen Person und farbiger Status-Punkt. */
  function renderTab(tab) {
    if (!tab) return;
    const r = cur.record;
    const who = tab.querySelector('.ti-tab-who');
    const st = tab.querySelector('.ti-tab-status');
    if (!who || !st) return;
    const status = r ? statusOf(r) : '';
    const label = STATUSES.find((x) => x.id === status);
    const whoHtml = r && r.assignee
      ? `<span class="ti-avatar ti-avatar-sm" style="background:${colorOf(r.assignee)}">${esc(initials(r.assignee))}</span>`
      : '<span class="ti-avatar ti-avatar-sm ti-tab-nobody"><svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4z"/></svg></span>';
    if (who.innerHTML !== whoHtml) who.innerHTML = whoHtml;
    st.className = 'ti-tab-status' + (status ? ' ti-st-' + status : '');
    // Senkrechte Beschriftung: wer + Status, z. B. „Mark · Neu“ oder „Niemand · Neu“
    const lab = tab.querySelector('.ti-tab-label');
    if (lab) {
      const short = r && r.assignee ? (labelNames[String(r.assignee).toLowerCase()] || nameOf(r.assignee).split(' ')[0]) : 'Niemand';
      const text = r ? short + (label ? ' · ' + label.label : '') : 'Team-Inbox';
      if (lab.textContent !== text) lab.textContent = text;
    }
    tab.title = 'Team-Inbox aufklappen' + (r ? ` – ${r.assignee ? nameOf(r.assignee) : 'nicht zugewiesen'}${label ? ', ' + label.label : ''}` : '');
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
    hideTeamLabelChips(h);
    if (!isTeamMail() && configError !== 'AUTH') { const c = document.getElementById('ti-chip'); if (c) c.remove(); return; }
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
      if (replying.length) parts.push(`<span class="ti-chip-warn">✏️ ${esc(nameOf(replying[0].email).split(' ')[0])} antwortet</span>`);
      parts.push(r.assignee
        ? `<span class="ti-avatar ti-avatar-xs" style="background:${colorOf(r.assignee)}">${esc(initials(r.assignee))}</span>${esc(nameOf(r.assignee))}`
        : '<span class="ti-chip-muted">Nicht zugewiesen</span>');
      const st = STATUSES.find((x) => x.id === statusOf(r));
      parts.push(`<span class="ti-chip-status ti-st-${st.id}">${st.label}</span>`);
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

  /** Gmails Label-Chips „Team/…“ neben dem Betreff ausblenden – die Infos stehen in der Leiste rechts. */
  function hideTeamLabelChips(h) {
    const box = h.parentElement;
    if (!box) return;
    const clean = (t) => String(t || '').replace(/[×✕✖⨯]/g, '').trim();
    // Gmail kennzeichnet Label-Chips und ihre „×“ oft mit dem Label-Namen in name/title/aria-label
    const r0 = CSS.escape(root + '/');
    for (const el of box.querySelectorAll(`[name^="${r0}"], [title*="${r0}"], [aria-label*="${r0}"], [data-tooltip*="${r0}"]`)) {
      if (el !== h && !el.contains(h) && !el.closest('#ti-chip')) el.style.display = 'none';
    }
    for (const el of box.querySelectorAll('*')) {
      if (el.childElementCount || el.closest('#ti-chip')) continue;
      const text = clean(el.textContent);
      if (text.indexOf(root + '/') !== 0) continue;
      let chip = el;
      while (chip.parentElement && chip.parentElement !== box && clean(chip.parentElement.textContent) === text) chip = chip.parentElement;
      if (chip === h || chip.contains(h)) continue;
      chip.style.display = 'none';
      // Gmails „×“ (Label entfernen) steht direkt dahinter – ebenfalls ausblenden
      for (let x = chip.nextElementSibling; x && !clean(x.textContent) && x.id !== 'ti-chip'; x = x.nextElementSibling) x.style.display = 'none';
      // „×“ kann auch eine Ebene höher daneben stehen
      const par = chip.parentElement;
      if (par && par !== box && !clean(par.textContent).replace(text, '').trim()) par.style.display = 'none';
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
    inboxEl.innerHTML = '';
    const people = ib && ib.members.length ? team.filter((t) => ib.members.includes(t.email)) : team;
    const sel = (v) => (v === assignee ? ' selected' : '');
    const options = [`<option value=""${sel('')}>Niemand</option>`]
      .concat(people.map((t) => `<option value="${esc(t.email)}"${sel(t.email)}>${esc(t.name || t.email)}${t.email === me ? ' (ich)' : ''}</option>`));
    if (assignee && !people.some((t) => t.email === assignee)) {
      options.push(`<option value="${esc(assignee)}"${sel(assignee)}>${esc(nameOf(assignee))}</option>`);
    }
    const myTags = r.tags || [];
    const myTemplates = templates.filter((t) => !t.inbox || t.inbox === r.inbox);
    const caret = '<svg class="ti-caret" viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M7 10l5 5 5-5z"/></svg>';
    const inboxIcon = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 12h-4a3 3 0 0 1-6 0H5V5h14v10z"/></svg>';
    const personIcon = '<span class="ti-avatar ti-avatar-none"><svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4z"/></svg></span>';

    const noteList = (r.notes || []).filter((n) => n.type !== 'system');
    const historyList = (r.notes || []).filter((n) => n.type === 'system').reverse(); // neueste zuerst
    const notes = noteList.map((n) => `
      <div class="ti-note">
        <div class="ti-note-meta"><span class="ti-avatar ti-avatar-sm" style="background:${colorOf(n.author)}">${esc(initials(n.author))}</span>
          <b>${esc(nameOf(n.author))}</b><span class="ti-muted">${esc(fmt(n.createdAt))}</span></div>
        <div class="ti-note-text">${esc(n.text)}</div>
      </div>`).join('');
    const history = historyList.map((n) => `
      <div class="ti-sys"><span class="ti-avatar ti-avatar-xs" style="background:${colorOf(n.author)}">${esc(initials(n.author))}</span>
        <span class="ti-sys-text"><b>${esc(nameOf(n.author))}</b> ${esc(n.text)} <span class="ti-muted">· ${esc(fmt(n.createdAt))}</span></span></div>`).join('');

    panel.innerHTML = `
      <div class="ti-props">
        <div class="ti-prop">
          <span class="ti-prop-label">Postfach</span>
          <span class="ti-prop-val ti-prop-inbox" title="${esc(ib ? ib.address : '')}">${inboxIcon}<span>${esc(ib ? ib.name : 'Persönlich')}</span></span>
        </div>
        <div class="ti-prop">
          <span class="ti-prop-label">Zuständig</span>
          <label class="ti-dd">
            ${assignee ? `<span class="ti-avatar ti-avatar-sm" style="background:${colorOf(assignee)}">${esc(initials(assignee))}</span>` : personIcon}
            <select class="ti-assign" aria-label="Zuständig" ${cur.busy ? 'disabled' : ''}>${options.join('')}</select>${caret}
          </label>
        </div>
        <div class="ti-prop">
          <span class="ti-prop-label">Status</span>
          <label class="ti-dd ti-dd-status ti-st-${status}">
            <select class="ti-status-select" aria-label="Status" ${cur.busy ? 'disabled' : ''}>
              ${STATUSES.map((x) => `<option value="${x.id}"${x.id === status ? ' selected' : ''}>${x.label}</option>`).join('')}
            </select>${caret}
          </label>
        </div>
        <div class="ti-prop ti-prop-top">
          <span class="ti-prop-label">Tags</span>
          <div class="ti-tagbox">
            <button class="ti-dd ti-tag-toggle ${cur.tagOpen ? 'ti-dd-open' : ''}" ${cur.busy ? 'disabled' : ''} aria-expanded="${!!cur.tagOpen}">
              <span class="ti-tag-summary">${myTags.length ? myTags.map((t) => `<span class="ti-tag" style="${tagStyle(t)}">${esc(t)}</span>`).join('') : '<span class="ti-muted">Tags auswählen</span>'}</span>${caret}
            </button>
            ${cur.tagOpen ? `
            <div class="ti-tagmenu" role="listbox">
              <input type="text" class="ti-tag-input" maxlength="30" placeholder="Suchen oder neuen Tag anlegen …">
              <div class="ti-tag-options"></div>
            </div>` : ''}
          </div>
        </div>
      </div>

      ${cur.error ? `<div class="ti-sec ti-error">${esc(cur.error)}</div>` : ''}

      <div class="ti-sec ti-sec-notes">
        <div class="ti-sec-title">Notizen${(r.notes === null ? r.noteCount : noteList.length) ? ` <span class="ti-count">${r.notes === null ? r.noteCount : noteList.length}</span>` : ''}</div>
        ${r.notes === null ? '<div class="ti-muted" style="margin-bottom:8px">Notizen werden geladen …</div>' : ''}
        ${notes ? `<div class="ti-notes">${notes}</div>` : ''}
        <div class="ti-add">
          <textarea class="ti-note-input" rows="2" placeholder="Interne Notiz (nur fürs Team) …"></textarea>
          <div class="ti-row ti-row-end">
            ${cur.busy ? '<span class="ti-muted">Speichere …</span>' : '<span class="ti-muted ti-hint">Strg+Enter</span>'}
            <button class="ti-btn ti-primary ti-save" ${cur.busy ? 'disabled' : ''}>Speichern</button>
          </div>
        </div>
      </div>

      ${historyList.length ? `
      <div class="ti-sec ti-sec-history">
        <button class="ti-history-toggle" aria-expanded="${!!cur.historyOpen}">
          <span class="ti-sec-title">Verlauf <span class="ti-count">${historyList.length}</span></span>
          <svg class="ti-caret ${cur.historyOpen ? 'ti-caret-up' : ''}" viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M7 10l5 5 5-5z"/></svg>
        </button>
        ${cur.historyOpen ? `<div class="ti-history">${history}</div>` : ''}
      </div>` : ''}`;
    panel.scrollTop = scrollTop;

    const histBtn = panel.querySelector('.ti-history-toggle');
    if (histBtn) histBtn.onclick = () => { cur.historyOpen = !cur.historyOpen; renderPanel(); };

    const ta = panel.querySelector('.ti-note-input');
    ta.value = draft;

    // Zuständig: Namen auswählen = sofort zugewiesen
    panel.querySelector('.ti-assign').onchange = (e) => {
      if (e.target.value !== assignee) mutate('assign', { assignee: e.target.value });
    };
    // Status: auswählen = sofort gesetzt
    panel.querySelector('.ti-status-select').onchange = (e) => {
      if (e.target.value !== status) mutate('status', { status: e.target.value });
    };

    // Vorlage: in die Antwort einfügen (öffnet bei Bedarf „Antworten“)
    const tplSel = panel.querySelector('.ti-template');
    if (tplSel) tplSel.onchange = async () => {
      const t = myTemplates[Number(tplSel.value)];
      tplSel.value = '';
      if (t) await insertTemplate(t, r);
    };

    // Tags: Dropdown mit allen Tags zum An-/Abhaken, Suche und „neu anlegen“
    panel.querySelector('.ti-tag-toggle').onclick = () => {
      cur.tagOpen = !cur.tagOpen;
      cur.tagQuery = '';
      renderPanel();
    };
    const tagInput = panel.querySelector('.ti-tag-input');
    if (tagInput) {
      const optsEl = panel.querySelector('.ti-tag-options');
      const has = (t) => myTags.some((x) => x.toLowerCase() === t.toLowerCase());
      const toggleTag = (tag) => {
        tag = String(tag || '').trim();
        if (!tag) return;
        cur.tagQuery = '';
        mutate('tag', { op: has(tag) ? 'remove' : 'add', tag });
      };
      const check = '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';
      const renderOptions = () => {
        const q = cur.tagQuery.trim().toLowerCase();
        const list = Array.from(new Set([...myTags, ...allTags].map((t) => t)))
          .filter((t, i, a) => a.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i)
          .filter((t) => !q || t.toLowerCase().includes(q))
          .sort((a, b) => (has(b) - has(a)) || a.localeCompare(b, 'de'));
        const exact = [...myTags, ...allTags].some((t) => t.toLowerCase() === q);
        optsEl.innerHTML =
          list.map((t) => `<button class="ti-tag-opt ${has(t) ? 'ti-on' : ''}" role="option" aria-selected="${has(t)}" data-tag="${esc(t)}">
              <span class="ti-tag-check">${has(t) ? check : ''}</span><span class="ti-tag" style="${tagStyle(t)}">${esc(t)}</span></button>`).join('') +
          (q && !exact ? `<button class="ti-tag-opt ti-tag-create" data-tag="${esc(cur.tagQuery.trim())}"><span class="ti-tag-check">+</span>Neuen Tag „${esc(cur.tagQuery.trim())}“ anlegen</button>` : '') +
          (!list.length && !q ? '<div class="ti-muted ti-tag-empty">Noch keine Tags – tippe einen Namen, um den ersten anzulegen.</div>' : '');
        optsEl.querySelectorAll('button').forEach((b) => { b.onclick = () => toggleTag(b.dataset.tag); });
      };
      tagInput.value = cur.tagQuery;
      tagInput.oninput = () => { cur.tagQuery = tagInput.value; renderOptions(); };
      tagInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const q = cur.tagQuery.trim().toLowerCase();
          if (!q) return;
          // Enter: exakter Treffer, sonst erster passender Tag, sonst neu anlegen
          const match = allTags.find((t) => t.toLowerCase() === q) || allTags.find((t) => t.toLowerCase().includes(q));
          toggleTag(match || cur.tagQuery);
        } else if (e.key === 'Escape') {
          cur.tagOpen = false; renderPanel();
        }
      });
      renderOptions();
      if (!cur.busy) setTimeout(() => tagInput.focus(), 0);
    }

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

  document.addEventListener('mousedown', (e) => {
    if (cur.tagOpen && !e.target.closest('.ti-tagbox')) { cur.tagOpen = false; renderPanel(); }
  }, true);

  // ------------------------------------------------------------ Vorlagen einfügen

  /** Name aus „Max Kunde <max@…>“ bzw. „'Max Kunde' über emoose.de <info@…>“ (Google-Gruppen). */
  function customerName(from) {
    let n = String(from || '');
    const m = n.match(/^\s*"?([^"<]+?)"?\s*</);
    n = m ? m[1] : (n.includes('@') ? '' : n);
    n = n.replace(/\s+(via|über)\s+.*$/i, '').replace(/^['"\s]+|['"\s]+$/g, '').trim();
    const lastFirst = n.match(/^([^,]+),\s*(.+)$/); // „Müller, Hans“ → „Hans Müller“
    if (lastFirst) n = lastFirst[2] + ' ' + lastFirst[1];
    return n.includes('@') ? '' : n;
  }

  function fillPlaceholders(text, record, asHtml) {
    const myName = nameOf(me) || '';
    const fromRaw = String(record.from || '');
    const customer = customerName(fromRaw);
    const map = {
      MeinName: myName,
      MeinVorname: myName.split(' ')[0],
      KundeName: customer,
      KundeVorname: customer.split(' ')[0],
    };
    return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k) => (k in map ? (asHtml ? esc(map[k]) : map[k]) : all))
      // „Hallo ,“ vermeiden, wenn der Kundenname unbekannt ist
      .replace(/ ,/g, ',');
  }

  function visibleEditor() {
    const main = mainArea();
    if (!main) return null;
    for (const el of main.querySelectorAll('[contenteditable="true"][g_editable="true"], div[contenteditable="true"][role="textbox"]')) {
      if (el.offsetParent !== null) return el;
    }
    return null;
  }

  function clickReply() {
    const main = mainArea();
    if (!main) return false;
    const btn = main.querySelector('.ams.bkH') ||
      [...main.querySelectorAll('[role="button"], span.ams')].find((b) => /^(antworten|reply)$/i.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
    if (!btn) return false;
    btn.click();
    return true;
  }

  async function insertTemplate(t, record) {
    let editor = visibleEditor();
    if (!editor && clickReply()) {
      for (let i = 0; i < 30 && !editor; i++) { await new Promise((res) => setTimeout(res, 100)); editor = visibleEditor(); }
    }
    if (!editor) {
      cur.error = 'Bitte zuerst in Gmail auf „Antworten“ klicken, dann die Vorlage wählen.';
      renderPanel();
      return;
    }
    // Vorlagen mit Links/Formatierung als HTML einfügen, ältere reine Text-Vorlagen wie bisher
    const rich = TIRichText.isHtml(t.text);
    const filled = fillPlaceholders(t.text, record, rich);
    const html = rich ? TIRichText.clean(filled) : TIRichText.textToHtml(filled);
    editor.focus();
    const ok = document.execCommand && document.execCommand('insertHTML', false, html);
    if (!ok) editor.innerHTML = html + editor.innerHTML;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    // Bei Antworten bleibt „Re: …“ stehen (sonst würde Gmail eine neue Unterhaltung daraus machen)
    if (cur.error) { cur.error = ''; renderPanel(); }
  }

  // ------------------------------------------------------------ Vorlagen im Fenster „Schreiben“ (neue Mail)

  /** Fügt in jedes Gmail-Schreibfenster neben „Senden“ einen Knopf „Vorlage“ ein. */
  /** Alle offenen Gmail-Schreibfenster (neue Mail, Antwort direkt in der Unterhaltung, Antwort als eigenes Fenster). */
  function composeRoots() {
    const roots = new Set();
    for (const ed of document.querySelectorAll('[contenteditable="true"][g_editable="true"]')) {
      let el = ed;
      while (el && el !== document.body && !el.querySelector('tr.btC, .btC')) el = el.parentElement;
      if (el && el !== document.body) roots.add(el);
    }
    for (const subj of document.querySelectorAll('input[name="subjectbox"]')) {
      const r = subj.closest('div[role="dialog"]') || subj.closest('.M9');
      if (r) roots.add(r);
    }
    return [...roots];
  }

  /** Eigene Zeile UNTER Gmails Knopfleiste – Gmails Knöpfe bleiben unverändert in einer Zeile. */
  function ourRow(root) {
    let row = root.querySelector('.ti-compose-row');
    if (row) return row;
    row = document.createElement('div');
    row.className = 'ti-compose-row';
    const toolbar = root.querySelector('tr.btC') || root.querySelector('.btC');
    if (toolbar && toolbar.tagName === 'TR') {
      // In Gmails Knopfzeile, rechts vor dem Papierkorb – so bleibt alles im Rahmen des Schreibfensters
      const td = document.createElement('td');
      td.className = 'ti-compose-td';
      td.appendChild(row);
      const cells = toolbar.querySelectorAll(':scope > td');
      const last = cells[cells.length - 1];
      if (last && cells.length > 1) toolbar.insertBefore(td, last); else toolbar.appendChild(td);
    } else if (toolbar && toolbar.parentNode) toolbar.parentNode.insertBefore(row, toolbar.nextSibling);
    else {
      const subj = root.querySelector('input[name="subjectbox"]');
      (subj ? subj.parentElement : root).appendChild(row); // Rückfallebene
    }
    return row;
  }

  function addToToolbar(root, el) {
    const row = ourRow(root);
    // „Senden & schließen“ immer vorne, „Vorlage“ dahinter
    if (el.classList.contains('ti-sendclose')) row.insertBefore(el, row.firstChild); else row.appendChild(el);
  }

  /** Empfänger aus der Vorlage ins „An“-Feld eintragen (nur Adressen, die dort noch nicht stehen). */
  function addRecipients(root, list) {
    const addrs = String(list).split(/[,;\s]+/).map((x) => x.trim()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
    if (!addrs.length) return;
    // Bei Antworten ist das Empfängerfeld oft zugeklappt → einmal aufklappen
    let input = root.querySelector('input[name="to"]:not([type="hidden"]), input[aria-label="An"], input[aria-label="To"], input[aria-label*="Empfänger"]');
    if (!input || input.offsetParent === null) {
      const summary = root.querySelector('[aria-label*="Empfänger"][role="button"], .aoD.hl, .oL.aDm');
      if (summary) summary.click();
      input = root.querySelector('input[name="to"]:not([type="hidden"]), input[aria-label="An"], input[aria-label="To"], input[aria-label*="Empfänger"]');
    }
    if (!input) return;
    const present = (root.textContent || '').toLowerCase() + ' ' + [...root.querySelectorAll('[email]')].map((e) => e.getAttribute('email')).join(' ').toLowerCase();
    const todo = addrs.filter((a) => present.indexOf(a.toLowerCase()) < 0);
    if (!todo.length) return;
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, (input.value ? input.value + ', ' : '') + todo.join(', ') + ', ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // Gmail macht beim Verlassen des Feldes aus dem Text die Empfänger-Kästchen
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    input.blur();
  }

  /** Fügt in Gmail-Schreibfenster „Vorlage“ und – bei Antworten auf die offene Mail – „Senden & schließen“ ein. */
  /** Gehört die geöffnete Mail zu einem eingerichteten Team-Postfach? Nur dann zeigt sich die Team-Inbox. */
  function isTeamMail() {
    return !!(cur.record && cur.record.inbox && inboxOf(cur.record.inbox));
  }

  function decorateComposers() {
    for (const root of composeRoots()) {
      const main = mainArea();
      const inThread = !!(cur.threadId && main && main.contains(root));
      // Antwort auf eine Mail, die nicht zu einem Team-Postfach gehört → keine Team-Inbox-Knöpfe
      if (inThread && cur.record && !isTeamMail()) {
        root.querySelectorAll('.ti-compose-td, .ti-compose-row, .ti-from-warn').forEach((el) => el.remove());
        root.dataset.tiFromBad = '';
        continue;
      }
      // Vorlagen
      if (templates.length && !root.querySelector('.ti-compose-tpl')) {
        const btn = document.createElement('div');
        btn.className = 'ti-compose-tpl';
        btn.setAttribute('role', 'button');
        btn.tabIndex = 0;
        btn.title = 'Team-Inbox: Vorlage einfügen';
        btn.textContent = 'Vorlage';
        btn.onclick = (e) => { e.stopPropagation(); openComposeMenu(btn, root); };
        addToToolbar(root, btn);
      }
      // Senden & schließen – nur bei Antworten in der gerade geöffneten Team-Mail
      const isReplyHere = inThread && isTeamMail();
      const existing = root.querySelector('.ti-sendclose');
      if (isReplyHere && !existing) addToToolbar(root, sendCloseButton(root));
      if (!isReplyHere && existing) existing.remove();
      checkFromAddress(root, isReplyHere ? cur.record : null);
      const row = root.querySelector('.ti-compose-row');
      if (row && !row.children.length) (row.closest('.ti-compose-td') || row).remove();
    }
  }

  // ------------------------------------------------------------ Senden & schließen

  function sendCloseButton(root) {
    const wrap = document.createElement('div');
    wrap.className = 'ti-sendclose';
    wrap.innerHTML = `<div class="ti-sc-main" role="button" tabindex="0" title="Antwort senden und Mail auf „Geschlossen“ setzen">Senden &amp; schließen</div>` +
      `<div class="ti-sc-more" role="button" tabindex="0" title="Weitere Optionen">▾</div>`;
    wrap.querySelector('.ti-sc-main').onclick = (e) => { e.stopPropagation(); sendAndClose(root, false); };
    wrap.querySelector('.ti-sc-more').onclick = (e) => {
      e.stopPropagation();
      openMiniMenu(wrap, [
        ['Senden & schließen', () => sendAndClose(root, false)],
        ['Senden, schließen & Zuweisung aufheben', () => sendAndClose(root, true)],
      ]);
    };
    return wrap;
  }

  // ---------------------------------------------------------- Absender prüfen: Team-Mails nur von der Team-Adresse beantworten
  let sendAsStatus = []; // vom letzten Abgleich: [{ address, ok }]
  const isSendControl = (el) => {
    const b = el && el.closest && el.closest('[role="button"], .T-I');
    if (!b || b.closest('.ti-sendclose, .ti-compose-tpl, .ti-from-warn')) return false;
    if (b.classList.contains('aoO')) return true;
    return /^(senden|send)\b/i.test((b.getAttribute('aria-label') || b.getAttribute('data-tooltip') || b.textContent || '').trim());
  };
  function fromOf(root) {
    const inp = root.querySelector('input[name="from"]');
    const m = inp && String(inp.value || '').match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/);
    return m ? m[0].toLowerCase() : '';
  }
  function checkFromAddress(root, rec) {
    const team = rec && rec.inbox ? String(rec.inbox).toLowerCase() : '';
    let problem = '';
    if (team) {
      const from = fromOf(root);
      const st = sendAsStatus.find((x) => x.address === team);
      if (from === team) problem = '';                   // Absender stimmt – mehr muss man nicht wissen
      else if (from) problem = 'wrong:' + from;          // falscher Absender ausgewählt
      else if (st && !st.ok) problem = 'setup';           // kein „Von“-Feld und laut Abgleich nicht eingerichtet
    }
    root.dataset.tiFromBad = problem ? '1' : '';
    let warn = root.querySelector('.ti-from-warn');
    if (!problem) { if (warn) warn.remove(); return; }
    if (!warn) {
      warn = document.createElement('div');
      warn.className = 'ti-from-warn';
      const row = root.querySelector('tr.btC, .btC');
      const host = row && row.closest('table') ? row.closest('table') : null;
      if (host && host.parentNode) host.parentNode.insertBefore(warn, host); else root.appendChild(warn);
    }
    if (warn.dataset.sig === problem + team) return;
    warn.dataset.sig = problem + team;
    warn.innerHTML = problem === 'setup'
      ? `⚠ Antworten von <b>${esc(team)}</b> ist bei dir noch nicht eingerichtet – Senden ist gesperrt, damit der Kunde keine Antwort von deiner eigenen Adresse bekommt. <a href="#settings/accounts">Jetzt einrichten</a>`
      : `⚠ Du antwortest gerade als <b>${esc(problem.slice(6))}</b>. Bitte oben bei „Von“ <b>${esc(team)}</b> auswählen – vorher ist Senden gesperrt.`;
    if (!root.dataset.tiFromGuard) {
      root.dataset.tiFromGuard = '1';
      const block = (e) => {
        if (root.dataset.tiFromBad !== '1') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const w = root.querySelector('.ti-from-warn');
        if (w) { w.classList.remove('ti-flash'); void w.offsetWidth; w.classList.add('ti-flash'); }
      };
      root.addEventListener('click', (e) => { if (isSendControl(e.target)) block(e); }, true);
      root.addEventListener('mousedown', (e) => { if (isSendControl(e.target)) block(e); }, true);
      root.addEventListener('mouseup', (e) => { if (isSendControl(e.target)) block(e); }, true);
      root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) block(e); }, true);
    }
  }

  function gmailSendButton(root) {
    const own = (b) => b.closest('.ti-sendclose, .ti-compose-tpl');
    const byClass = [...root.querySelectorAll('.T-I.aoO')].find((b) => !own(b));
    if (byClass) return byClass;
    return [...root.querySelectorAll('[role="button"]')].find((b) => !own(b) &&
      /^(senden|send)\b/i.test((b.getAttribute('aria-label') || b.getAttribute('data-tooltip') || b.textContent || '').trim()));
  }

  async function sendAndClose(root, unassign) {
    const threadId = cur.threadId;
    checkFromAddress(root, cur.record);
    if (root.dataset.tiFromBad === '1') return; // falscher Absender → Hinweis steht schon da
    const send = gmailSendButton(root);
    if (!send || !cur.record) return;
    const wrap = root.querySelector('.ti-sendclose');
    if (wrap) wrap.classList.add('ti-busy');
    send.click();
    // Warten, bis Gmail die Antwort wirklich verschickt hat (Schreibfenster verschwindet)
    let sent = false;
    for (let i = 0; i < 60; i++) {
      await new Promise((res) => setTimeout(res, 250));
      if (!root.isConnected || root.offsetParent === null) { sent = true; break; }
    }
    if (!sent) { if (wrap) wrap.classList.remove('ti-busy'); return; } // z. B. Empfänger fehlt → nichts ändern
    if (cur.threadId !== threadId || !cur.record) return;
    if (unassign && cur.record.assignee) await mutate('assign', { assignee: '' });
    await mutate('status', { status: 'geschlossen' });
  }

  function openMiniMenu(anchor, items) {
    closeComposeMenu();
    const menu = document.createElement('div');
    menu.id = 'ti-compose-menu';
    menu.innerHTML = items.map(([label], i) => `<button class="ti-cm-item" data-i="${i}"><span>${esc(label)}</span></button>`).join('');
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = (r.top - menu.offsetHeight - 6 > 8 ? r.top - menu.offsetHeight - 6 : r.bottom + 6) + 'px';
    menu.querySelectorAll('.ti-cm-item').forEach((b) => { b.onclick = () => { closeComposeMenu(); items[Number(b.dataset.i)][1](); }; });
    setTimeout(() => document.addEventListener('mousedown', function off(e) {
      if (!e.target.closest('#ti-compose-menu')) { closeComposeMenu(); document.removeEventListener('mousedown', off, true); }
    }, true), 0);
  }

  function closeComposeMenu() {
    const m = document.getElementById('ti-compose-menu');
    if (m) m.remove();
  }

  function openComposeMenu(btn, root) {
    if (document.getElementById('ti-compose-menu')) { closeComposeMenu(); return; }
    const menu = document.createElement('div');
    menu.id = 'ti-compose-menu';
    for (const ev of ['keydown', 'keypress', 'keyup']) menu.addEventListener(ev, (e) => e.stopPropagation());
    menu.innerHTML = `<div class="ti-cm-title">Vorlage einfügen</div>` + templates.map((t, i) => {
      const ib = inboxOf(t.inbox);
      return `<button class="ti-cm-item" data-i="${i}"><span>${esc(t.name)}</span>${ib ? `<span class="ti-cm-sub">${esc(ib.name)}</span>` : ''}</button>`;
    }).join('');
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    const h = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = (r.top - h - 6 > 8 ? r.top - h - 6 : r.bottom + 6) + 'px';
    menu.querySelectorAll('.ti-cm-item').forEach((b) => {
      b.onclick = () => { closeComposeMenu(); insertIntoCompose(templates[Number(b.dataset.i)], root); };
    });
    setTimeout(() => document.addEventListener('mousedown', function off(e) {
      if (!e.target.closest('#ti-compose-menu')) { closeComposeMenu(); document.removeEventListener('mousedown', off, true); }
    }, true), 0);
  }

  function insertIntoCompose(t, root) {
    // Name des Empfängers (erster Empfänger) für {{KundeVorname}} / {{KundeName}}
    const main = mainArea();
    let pseudoRecord;
    if (cur.record && main && main.contains(root)) {
      pseudoRecord = cur.record; // Antwort auf die geöffnete Mail → deren Absender
    } else {
      const chip = root.querySelector('[email][name], [data-hovercard-id][data-name]');
      const name = chip ? (chip.getAttribute('name') || chip.getAttribute('data-name') || '') : '';
      pseudoRecord = { from: name && !name.includes('@') ? `${name} <x>` : '' };
    }
    const rich = TIRichText.isHtml(t.text);
    const filled = fillPlaceholders(t.text, pseudoRecord, rich);
    const html = rich ? TIRichText.clean(filled) : TIRichText.textToHtml(filled);

    if (t.to) addRecipients(root, t.to);
    const subj = root.querySelector('input[name="subjectbox"]');
    if (subj && t.subject && subj.offsetParent !== null) {
      subj.value = fillPlaceholders(t.subject, pseudoRecord, false);
      subj.dispatchEvent(new Event('input', { bubbles: true }));
      subj.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const editor = root.querySelector('[contenteditable="true"][g_editable="true"], div[contenteditable="true"][role="textbox"]');
    if (!editor) return;
    editor.focus();
    const ok = document.execCommand && document.execCommand('insertHTML', false, html);
    if (!ok) editor.innerHTML = html + editor.innerHTML;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // ------------------------------------------------------------ Zahlen neben „Team › Zugewiesen › <Person>“

  /**
   * Gmail zeigt neben Ordnern nur ungelesene Mails. Wir schreiben dazu, wie viele Mails jede Person
   * offen hat (Neu + Ausstehend) – wie die Team-Ansicht bei Hiver.
   */
  /**
   * Personen-Ordner links (Team/<Postfach>/<Person>): in Klammern, wie viele Mails dort offen liegen, z. B. „Mark (3)“.
   * Die fette Zahl rechts daneben ist Gmails eigene Zahl der ungelesenen.
   */
  /**
   * Postfach-Ordner links automatisch auf- bzw. zuklappen: aufgeklappt, wenn es dort ungelesene Mails gibt, sonst zu.
   * Reagiert nur, wenn sich das ändert – von Hand auf- oder zugeklappte Ordner bleiben bis dahin, wie sie sind.
   */
  const foldState = {};
  /** Ist der Ordner gerade aufgeklappt? = Unterordner (z. B. „…/Meine“) sind links sichtbar. */
  function childrenVisible(path) {
    return [...document.querySelectorAll('a[href*="#label/"]')].some((x) => {
      if (x.offsetParent === null) return false;
      try { return decodeURIComponent(x.getAttribute('href').split('#label/')[1].replace(/\+/g, ' ')).indexOf(path + '/') === 0; } catch (e) { return false; }
    });
  }
  /** Die eine Zeile links, in der der Ordnername steht (größter Vorfahr, der noch eine Zeile hoch ist). */
  function navRow(a) {
    let row = a;
    for (let el = a.parentElement, i = 0; el && i < 8; el = el.parentElement, i++) {
      const h = el.getBoundingClientRect().height;
      if (h > 44 || h === 0) break;
      row = el;
    }
    return row;
  }
  /**
   * Postfach-Ordner links automatisch auf- bzw. zuklappen: aufgeklappt, wenn es dort ungelesene Mails gibt, sonst zu.
   * Reagiert nur, wenn sich das ändert – von Hand auf- oder zugeklappte Ordner bleiben bis dahin, wie sie sind.
   */
  /** Hat dieser Ordner-Eintrag links ungelesene Mails? (Gmails Zahl in der Zeile oder fett geschriebener Name) */
  function linkUnread(a) {
    const row = navRow(a);
    const lr = a.getBoundingClientRect();
    for (const c of row.querySelectorAll('div, span')) {
      if (c.childElementCount || c.closest('.ti-navcount') || a.contains(c)) continue;
      const t = c.textContent.trim();
      if (/^\d+$/.test(t) && Number(t) > 0 && c.getBoundingClientRect().left > lr.left) return true;
    }
    const fw = parseInt(getComputedStyle(a).fontWeight, 10) || 400;
    const inner = a.querySelector('*');
    const fw2 = inner ? (parseInt(getComputedStyle(inner).fontWeight, 10) || 400) : 400;
    return Math.max(fw, fw2) >= 600;
  }
  const foldChangedAt = {};
  function autoFold(a, path) {
    const row = navRow(a);
    const lr = a.getBoundingClientRect();
    // Ungelesen = der Ordner selbst ODER einer seiner Unterordner (aufgeklappt sieht man das nur an den Unterordnern,
    // zugeklappt nur am fetten Namen) – sonst würde der Ordner ständig auf- und zuklappen
    let unread = linkUnread(a) ? 1 : 0;
    if (!unread) {
      for (const x of document.querySelectorAll('a[href*="#label/"]')) {
        if (x === a || x.offsetParent === null) continue;
        let p = '';
        try { p = decodeURIComponent(x.getAttribute('href').split('#label/')[1].replace(/\+/g, ' ')); } catch (e) { continue; }
        if (p.indexOf(path + '/') === 0 && linkUnread(x)) { unread = 1; break; }
      }
    }
    // Nach einem Auf-/Zuklappen kurz abwarten, bis Gmail die Liste neu gezeichnet hat
    if (Date.now() - (foldChangedAt[path] || 0) < 4000) return;
    const want = unread > 0 ? 'open' : 'closed';
    if (foldState[path] === want) return;
    // der kleine Pfeil links vom Namen
    const cands = [...row.querySelectorAll('div, span, [role="button"]')].filter((c) => {
      if (c.contains(a) || a.contains(c)) return false;
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.width < 40 && r.height > 0 && r.right <= lr.left + 2 && !c.textContent.trim();
    });
    // bevorzugt, was sich als Schalter zu erkennen gibt; sonst das am weitesten links (der Pfeil steht vor dem Farb-Symbol)
    const arrow = cands.find((c) => c.hasAttribute('aria-expanded') || c.getAttribute('role') === 'button') ||
      cands.filter((c) => getComputedStyle(c).cursor === 'pointer').sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left)[0] ||
      cands.sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left)[0];
    if (!arrow) return;
    foldState[path] = want;
    if ((want === 'open') !== childrenVisible(path)) {
      foldChangedAt[path] = Date.now();
      for (const type of ['mousedown', 'mouseup', 'click']) arrow.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
  }

  function decorateNav() {
    const links = [...document.querySelectorAll('a[href*="#label/"]')];
    if (!links.length) return;
    let counts = folderCounts;
    if (!counts) { // Fallback, bis der erste Abgleich da ist: aus der Liste zählen
      counts = {};
      const seen = new Set();
      for (const r of listMap.values()) {
        if (seen.has(r.key) || !r.assignee || statusOf(r) === 'geschlossen') continue;
        seen.add(r.key);
        const k = personFolder(r.assignee, inboxOf(r.inbox));
        if (k) counts[k] = (counts[k] || 0) + 1;
      }
    }
    for (const a of links) {
      let path = '';
      try { path = decodeURIComponent(a.getAttribute('href').split('#label/')[1].replace(/\+/g, ' ')); } catch (e) { continue; }
      const parts = path.split('/');
      // Ordner mit Zahl: Team/<Postfach>, …/Aufgaben im Team/<Name>, Team/Zugewiesen/<Name>
      if (parts[0] !== root) continue;
      const ibName = inboxes.some((i) => i.name === parts[1]);
      const isInbox = parts.length === 2 && ibName;
      const isPerson = (ibName && parts.length === 3 && parts[2] === 'Meine') ||
        (ibName && parts.length === 4 && parts[2] === 'Aufgaben im Team') ||
        (parts.length === 3 && parts[1] === 'Zugewiesen');
      if (!isInbox && !isPerson) continue;
      if (isInbox) {
        autoFold(a, path);
        if (!folderCounts) continue; // Postfach-Zahl kommt vom Abgleich
      }
      const n = counts[path] || 0;
      let badge = a.querySelector('.ti-navcount');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'ti-navcount';
        a.appendChild(badge);
      }
      const text = n ? `(${n})` : '';
      if (badge.textContent !== text) badge.textContent = text;
      badge.title = isInbox ? `${n} offene Mail(s), die noch niemand übernommen hat (gelesen und ungelesen) – die fette Zahl daneben sind die ungelesenen`
        : (n === 1 ? '1 offene Mail zugewiesen' : `${n} offene Mails zugewiesen`);
      badge.hidden = !n;
    }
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
      // Für den nächsten Gmail-Start merken → Leiste ist dann sofort da
      store('local', 'set', { tiListCache: { at: Date.now(), records: data.records, meta: { me: data.me, team: data.team, inboxes: data.inboxes, tags: data.tags, labelNames: data.labelNames, rootLabel: data.rootLabel, templates: data.templates } } });
      decorateRows();
      decorateComposers(); // Vorlagen sind jetzt geladen → „Vorlage“-Knopf in offene Schreibfenster
      decorateNav();
      // Wurde mir seit dem letzten Mal etwas Neues zugewiesen (oder weggenommen)? → Ordner/Posteingang sofort abgleichen
      // … oder hat jemand im Team eine Mail geschlossen/wieder geöffnet? → bei mir ebenfalls sofort einsortieren
      const mine = data.records.filter((r) => r.assignee === me && statusOf(r) !== 'geschlossen').map((r) => r.key).sort().join('|') +
        '#' + data.records.map((r) => r.key + ':' + statusOf(r)).sort().join('|');
      if (lastMine !== null && mine !== lastMine) requestSync(true, true);
      lastMine = mine;
    } catch (e) {
      if (e.code === 'NOT_CONFIGURED' || e.code === 'AUTH') setConfigError(e.code);
    } finally {
      listLoadedAt = Date.now();
      listLoading = false;
    }
  }

  // ---------------------------------------------------------- Mehrere Mails auf einmal (Häkchen in der Mail-Liste)
  let bulkBusy = false;
  /** Gmails Mail-Liste neu laden lassen (wie ein Klick auf „Aktualisieren“), damit verschobene Mails sofort verschwinden. */
  function refreshGmailList() {
    if (visibleHeading()) return; // nur in der Liste, nicht in einer offenen Mail
    const host = [...document.querySelectorAll('div[gh="mtb"]')].find((x) => x.offsetParent !== null);
    if (!host) return;
    const btn = host.querySelector('[act="20"]') || [...host.querySelectorAll('[role="button"]')]
      .find((b) => /aktualisieren|refresh/i.test(b.getAttribute('data-tooltip') || b.getAttribute('aria-label') || ''));
    if (!btn) return;
    for (const type of ['mousedown', 'mouseup', 'click']) btn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  }

  function selectedThreadIds() {
    const ids = [];
    for (const row of document.querySelectorAll('tr.zA')) {
      if (row.offsetParent === null) continue;
      const cb = row.querySelector('[role="checkbox"]');
      const on = row.classList.contains('x7') || (cb && cb.getAttribute('aria-checked') === 'true');
      const idEl = row.querySelector('[data-legacy-thread-id]');
      if (on && idEl) ids.push(idEl.getAttribute('data-legacy-thread-id'));
    }
    return ids;
  }
  /** Welches Team-Postfach ist gerade als Ordner geöffnet (z. B. „Team emoose/beeassist“)? Sonst null. */
  function folderInbox() {
    const m = location.hash.match(/#label\/([^/?]+)/);
    if (!m) return null;
    let name = '';
    try { name = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) { return null; }
    return inboxes.find((i) => name === root + '/' + i.name || name.indexOf(root + '/' + i.name + '/') === 0) || null;
  }
  function inTeamFolder() { return !!folderInbox(); }

  /** Hat man in Gmail „Alle … Konversationen in … auswählen“ geklickt? Dann die Gesamtzahl, sonst 0. */
  function allSelectedCount() {
    if (!folderInbox()) return 0;
    for (const el of document.querySelectorAll('div[role="main"] span, div[role="main"] div')) {
      if (el.childElementCount > 3) continue;
      const m = el.textContent.match(/^\s*(?:Alle|All)\s+(\d+)\s+(?:Konversationen|conversations)\b.*(?:ausgewählt|are selected)/i);
      if (m && el.offsetParent !== null) return Number(m[1]);
    }
    return 0;
  }
  function currentFolderLabel() {
    const m = location.hash.match(/#label\/([^/?]+)/);
    try { return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : ''; } catch (e) { return ''; }
  }

  function renderBulkBar() {
    let ids = visibleHeading() ? [] : selectedThreadIds();
    const allCount = ids.length ? allSelectedCount() : 0;
    // Nur für Team-Mails: im Team-Ordner, oder wenn alle angehakten Mails bekannte Team-Mails sind
    if (ids.length && !inTeamFolder()) {
      const recs = ids.map((id) => listMap.get(id));
      if (!recs.every((r) => r && inboxOf(r.inbox))) ids = [];
    }
    let bar = document.getElementById('ti-bulk');
    if (!ids.length && !bulkBusy) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'ti-bulk';
      // Klicks in unserer Leiste nicht an Gmail weitergeben (Gmail würde sonst die Auswahlliste sofort wieder schließen)
      for (const type of ['mousedown', 'mouseup', 'click', 'keydown', 'keyup']) bar.addEventListener(type, (e) => e.stopPropagation());
    }
    // Oben in Gmails Werkzeugleiste (neben Archivieren, Löschen …); sonst schwebend unten
    if (bar.parentNode !== document.body) document.body.appendChild(bar);
    const host = [...document.querySelectorAll('div[gh="mtb"]')].find((x) => x.offsetParent !== null);
    // rechts neben dem letzten sichtbaren Gmail-Knopf in derselben Zeile ausrichten
    const btns = host ? [...host.querySelectorAll('[role="button"], [data-tooltip]')].filter((x) => {
      const r = x.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !x.closest('#ti-bulk');
    }) : [];
    if (btns.length) {
      const first = btns[0].getBoundingClientRect();
      // nur die linke Knopf-Gruppe (rechts stehen z. B. „1–50 von 300“ und die Blätter-Pfeile)
      const row = btns.map((x) => x.getBoundingClientRect()).filter((r) => Math.abs(r.top - first.top) < 12).sort((a, b) => a.left - b.left);
      let lastRight = row[0].right;
      for (let i = 1; i < row.length; i++) {
        if (row[i].left - lastRight > 80) break;
        lastRight = Math.max(lastRight, row[i].right);
      }
      bar.className = 'ti-bulk-inline';
      bar.style.left = Math.round(lastRight + 16) + 'px';
      bar.style.top = Math.round(first.top + first.height / 2) + 'px';
    } else {
      bar.className = 'ti-bulk-float';
      bar.style.left = '';
      bar.style.top = '';
    }
    if (bulkBusy) return;
    // während man gerade eine Auswahlliste bedient, nichts neu aufbauen (sonst klappt sie zu)
    if (bar.contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return;
    // Nur Personen anbieten, die in ALLEN Postfächern der ausgewählten Mails Mitglied sind
    let allowed = team;
    // Postfächer der ausgewählten Mails: der geöffnete Team-Ordner und alle bekannten Mails
    const addrs = new Set(ids.map((id) => listMap.get(id)).filter((r) => r && r.inbox).map((r) => r.inbox));
    const fi = folderInbox();
    if (fi) addrs.add(fi.address);
    for (const addr of addrs) {
      const ib = inboxOf(addr);
      if (ib && ib.members.length) allowed = allowed.filter((t) => ib.members.includes(t.email));
    }
    const sig = ids.join(',') + '|' + allCount + '|' + allowed.map((t) => t.email).join(',') + '|' + me;
    if (bar.dataset.sig === sig) return;
    bar.dataset.sig = sig;
    const people = [...allowed].sort((a, b) => (a.email === me ? -1 : b.email === me ? 1 : (a.name || a.email).localeCompare(b.name || b.email)));
    bar.innerHTML = `<span class="ti-bulk-n">${allCount || ids.length} ausgewählt:</span>
      <select class="ti-bulk-assign" aria-label="Zuständig für alle ausgewählten"><option value="">Zuweisen an …</option>
        ${people.map((t) => `<option value="${esc(t.email)}">${esc(t.email === me ? (t.name || t.email) + ' (ich)' : (t.name || t.email))}</option>`).join('')}
        <option value="-">Niemand (Zuweisung aufheben)</option></select>
      <select class="ti-bulk-status" aria-label="Status für alle ausgewählten"><option value="">Status setzen …</option>
        ${STATUSES.map((x) => `<option value="${x.id}">${x.label}</option>`).join('')}</select>
      <span class="ti-bulk-msg"></span>`;
    const run = async (payload, label) => {
      let list = selectedThreadIds();
      if (!list.length) return;
      // „Alle … Konversationen“ ausgewählt → alle Mails des Ordners holen, nicht nur die sichtbaren
      if (allSelectedCount()) {
        try { list = (await api('folderThreads', { label: currentFolderLabel() })).threadIds || list; } catch (e) { /* dann nur die sichtbaren */ }
      }
      bulkBusy = true;
      const msgEl = bar.querySelector('.ti-bulk-msg');
      bar.querySelectorAll('select').forEach((x) => { x.disabled = true; });
      msgEl.textContent = `${label} … (${list.length})`;
      // sofort anzeigen (Markierungen in der Liste), gespeichert wird im Hintergrund
      for (const id of list) {
        const r = listMap.get(id);
        if (!r) continue;
        const upd = { ...r };
        if (payload.assignee !== undefined) upd.assignee = payload.assignee;
        if (payload.status) upd.status = payload.status;
        adjustFolderCounts(r, upd); // Zahlen links sofort mitziehen
        storeInList(upd);
      }
      decorateRows();
      try {
        // in Paketen zu 100 – so geht auch „alle auswählen“ ohne Grenze
        const data = { records: [] };
        for (let i = 0; i < list.length; i += 100) {
          if (list.length > 100) msgEl.textContent = `${label} … (${Math.min(i + 100, list.length)} von ${list.length})`;
          const part = await api('bulk', { threadIds: list.slice(i, i + 100), ...payload });
          data.records.push(...(part.records || []));
          data.skipped = (data.skipped || 0) + (part.skipped || 0);
        }
        (data.records || []).forEach((r) => {
          // Notizen hat der schnelle Weg nicht mitgeschickt → die bekannten behalten
          const prev = [...listMap.values()].find((x) => x.key === r.key);
          if (prev && !r.notes) { r.notes = prev.notes; r.noteCount = prev.noteCount; }
          storeInList(r);
        });
        decorateRows();
        requestSync(true, true);
        setTimeout(refreshGmailList, 300); // Mails sind im eigenen Postfach schon umsortiert → Liste neu laden
        msgEl.textContent = `✓ ${(data.records || []).length} Mail(s) aktualisiert` +
          (data.skipped ? ` – ${data.skipped} übersprungen (nicht aus einem Team-Postfach oder Person nicht im Postfach)` : '');
      } catch (e) {
        msgEl.textContent = '⚠ ' + e.message;
      }
      bulkBusy = false;
      bar.querySelectorAll('select').forEach((x) => { x.disabled = false; x.value = ''; });
      setTimeout(() => { if (bar.isConnected) { bar.dataset.sig = ''; renderBulkBar(); } }, 4000);
    };
    bar.querySelector('.ti-bulk-assign').onchange = (e) => {
      const v = e.target.value;
      if (v) run({ assignee: v === '-' ? '' : v }, 'Wird zugewiesen');
    };
    bar.querySelector('.ti-bulk-status').onchange = (e) => {
      const v = e.target.value;
      if (v) run({ status: v }, 'Status wird gesetzt');
    };
  }

  function decorateRows() {
    for (const row of document.querySelectorAll('tr.zA')) {
      const idEl = row.querySelector('[data-legacy-thread-id]');
      if (!idEl) continue;
      let r = listMap.get(idEl.getAttribute('data-legacy-thread-id'));
      if (r && !inboxOf(r.inbox)) r = null; // persönliche Mail → keine Team-Inbox-Markierung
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
    const pc = lastSyncResult && lastSyncResult.ok && lastSyncResult.data && lastSyncResult.data.personCounts;
    if (pc) {
      // Postfach-Zahl fehlt in diesem Abgleich (Gmail kurz überlastet)? → letzte bekannte Zahl behalten
      const next = { ...pc };
      if (folderCounts) for (const ib of inboxes) {
        const k = root + '/' + ib.name;
        if (next[k] == null && folderCounts[k] != null) next[k] = folderCounts[k];
      }
      folderCounts = next; decorateNav();
    }
    const list = (lastSyncResult && lastSyncResult.ok && lastSyncResult.data && lastSyncResult.data.sendAs) || [];
    sendAsStatus = list.map((x) => ({ address: String(x.address).toLowerCase(), ok: !!x.ok }));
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
    const urgent = !!item.link; // „Jetzt bestätigen“ immer direkt zeigen
    const expanded = urgent || card.dataset.open === '1';
    card.classList.toggle('ti-card-compact', !expanded);
    card.innerHTML = expanded
      ? `<div class="ti-card-title ti-card-toggle">✉️ Als ${esc(item.address)} antworten${urgent ? '' : ' <span class="ti-card-x" title="Zuklappen">▾</span>'}</div>${body}`
      : `<div class="ti-card-row"><span class="ti-card-toggle" title="Als ${esc(item.address)} antworten – einmalig einrichten">✉️ „Senden als“ <b>${esc(item.address.split('@')[0])}@</b> einrichten</span>
           <button class="ti-btn ti-link ti-card-open">Anleitung</button><button class="ti-btn ti-link ti-later">Später</button></div>`;
    const toggle = () => { card.dataset.open = expanded ? '' : '1'; card.dataset.sig = ''; renderSendAsCard(); };
    card.querySelectorAll('.ti-card-toggle, .ti-card-open').forEach((el) => { el.onclick = toggle; });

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
    if (isForeign()) { // privates/anderes Konto: Team-Inbox komplett ausblenden
      for (const id of ['ti-sidebar', 'ti-tab', 'ti-chip', 'ti-cards', 'ti-bulk']) { const el = document.getElementById(id); if (el) el.remove(); }
      document.querySelectorAll('.ti-compose-td, .ti-compose-row, .ti-navcount, .ti-badge, .ti-from-warn').forEach((el) => el.remove());
      if (pushedMain) { pushedMain.style[pushedProp] = pushedOld; pushedMain = null; }
      return;
    }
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
    renderBulkBar();
    decorateComposers();
    decorateNav();
    refreshList(false);
  }

  let timer = null;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; if (alive()) tick(); else shutdown(); }, 250);
  };
  // Letzte bekannte Liste vom vorigen Gmail-Start sofort nutzen (wird gleich danach frisch geladen)
  store('local', 'get', ['tiListCache']).then(({ tiListCache }) => {
    if (!tiListCache || listMap.size || Date.now() - tiListCache.at > 24 * 3600 * 1000) return;
    applyMeta(tiListCache.meta);
    const map = new Map();
    for (const r of tiListCache.records || []) for (const id of r.threadIds || []) map.set(id, r);
    listMap = map;
    schedule();
  });
  observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', schedule);
  every(() => refreshList(false), LIST_REFRESH_MS);
  // Schnelle Abfrage: nur wenn Gmail sichtbar ist (im Hintergrund bremst Chrome ohnehin)
  let lastVer = null;
  let lastCodeVer = null;
  let pinging = false;
  const ping = async () => {
    if (pinging || configError || document.visibilityState !== 'visible') return;
    pinging = true;
    try {
      const d = await api('ping');
      if (lastVer !== null && d && d.v !== lastVer) refreshList(true);
      lastVer = d ? d.v : lastVer;
      // Neue Script-Version ist live → einmal komplett abgleichen, damit Änderungen sofort greifen
      if (d && d.cv !== undefined) {
        if (lastCodeVer !== null && d.cv !== lastCodeVer) { requestSync(true); refreshList(true); }
        lastCodeVer = d.cv;
      }
    } catch (e) { /* nächster Versuch in ein paar Sekunden */ }
    pinging = false;
  };
  every(ping, PING_MS);
  // Neue Mail in einem Team-Ordner (Gmails Zahl links ändert sich) → sofort kurz abgleichen,
  // z. B. damit eine Kunden-Antwort eine geschlossene Mail gleich wieder öffnet
  let navSig = null;
  every(() => {
    if (isForeign() || document.visibilityState !== 'visible') return;
    const sig = [...document.querySelectorAll('a[href*="#label/"]')]
      .filter((a) => { try { return decodeURIComponent(a.getAttribute('href').split('#label/')[1].replace(/\+/g, ' ')).indexOf(root + '/') === 0; } catch (e) { return false; } })
      .map((a) => { const row = a.closest('.TO') || a.parentElement; return (row ? row.textContent : a.textContent).replace(/\s+/g, ' '); })
      .join('|') + '#' + document.title;
    if (navSig !== null && sig !== navSig) requestSync(true, true);
    navSig = sig;
  }, 3000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { ping(); refreshList(false); } });
  // Knöpfe im Schreibfenster regelmäßig prüfen – z. B. wenn die Mail-Daten erst nach dem Öffnen der Antwort ankommen
  every(() => { if (isForeign()) tick(); else decorateComposers(); }, 1500);
  // „Spam melden“ in Gmail (Knopf oder Taste „!“) → Team-Mail ist für alle weg und wird nicht aus dem Spam zurückgeholt
  const reportSpam = () => {
    if (isForeign()) return;
    const ids = visibleHeading() ? (cur.threadId ? [cur.threadId] : []) : selectedThreadIds();
    if (ids.length) api('bulk', { threadIds: ids.slice(0, 50), spam: true }).then(() => requestSync(true, true)).catch(() => {});
  };
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('[role="button"]');
    if (!b || b.closest('#ti-sidebar, #ti-bulk')) return;
    const label = (b.getAttribute('data-tooltip') || b.getAttribute('aria-label') || '').trim();
    if (/^(spam melden|als spam melden|report spam)/i.test(label)) reportSpam();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== '!' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
    reportSpam();
  }, true);

  // Häkchen in der Mail-Liste ändern nur Attribute → nach jedem Klick bzw. Tastendruck kurz nachsehen
  const bulkCheck = () => setTimeout(() => { if (alive() && !isForeign()) renderBulkBar(); }, 60);
  document.addEventListener('click', bulkCheck, true);
  document.addEventListener('keyup', bulkCheck, true);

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
