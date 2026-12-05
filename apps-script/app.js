// TEAM_INBOX_APP – der eigentliche Team-Inbox-Code. Wird vom Lader (Code.gs) automatisch von GitHub geladen.
/**
 * Team-Inbox – Backend (Google Apps Script)
 *
 * - Zuweisungen und Notizen liegen in einem Google Sheet, das alle im Team bearbeiten dürfen.
 * - Team-Postfächer (z. B. info@, fulfillment@) sind Google-Gruppen. Der Admin legt in der
 *   Erweiterung fest, wer Mitglied ist; jedes Mitglied bekommt in Gmail automatisch einen
 *   Ordner (Label) "Team/<Name>" mit passendem Filter.
 * - Die Web-App läuft als "Nutzer, der auf die Web-App zugreift": jede Person arbeitet mit
 *   ihren eigenen Rechten und ihrem eigenen Postfach.
 */

// Die Tabelle legt setup() automatisch an. Nur ausfüllen, wenn ihr eine bestimmte Tabelle nutzen wollt.
const SPREADSHEET_ID = '';

// Soll die zugewiesene Person eine kurze Info-Mail bekommen?
const SEND_NOTIFICATIONS = true;

// Name des Hauptordners – in den Optionen änderbar (Standard „Team“)
const LABEL_PARENT = rootLabel_();
const LABEL_ASSIGNED = LABEL_PARENT + '/Mir zugewiesen';
// Ordner je Team-Postfach: „Team/<Postfach>“ (noch nicht übernommen) mit den Unterordnern
// „Aufgabe im Team/<Name>“ (nur wenn vorhanden) und „Geschlossen“. Eigene Mails liegen nur im Posteingang.
// Name bewusst mit A, damit Gmail (sortiert alphabetisch) ihn über „Geschlossen“ anzeigt.
const COLLEAGUES = 'Aufgabe im Team';
const OLD_COLLEAGUE_SUBS = ['Kollegen', 'Aufgaben im Team']; // frühere Namen – werden automatisch ersetzt
const OLD_INBOXES = LABEL_PARENT + '/Postfächer';   // Zwischenstand vom 02.12. – wird automatisch zurückgebaut
const OLD_MINE = LABEL_PARENT + '/Meine';
const OLD_COLLEAGUES = LABEL_PARENT + '/Kollegen';
const LABEL_BY_PERSON = LABEL_PARENT + '/Zugewiesen'; // persönliche Mails: ein Ordner je Person

function rootLabel_() {
  const v = String(PropertiesService.getScriptProperties().getProperty('rootLabel') || '').trim();
  return v || 'Team';
}

// Farben, die Gmail für Labels erlaubt (Hintergrund, Schrift)
const LABEL_COLORS = {
  blau: ['#4a86e8', '#ffffff'], gruen: ['#16a766', '#ffffff'], mint: ['#43d692', '#000000'], gelb: ['#fad165', '#000000'],
  orange: ['#ffad47', '#000000'], rot: ['#fb4c2f', '#ffffff'], rosa: ['#f691b3', '#000000'], lila: ['#a479e2', '#ffffff'],
  tuerkis: ['#2da2bb', '#ffffff'], grau: ['#999999', '#ffffff'], schwarz: ['#000000', '#ffffff'],
};
const SYSTEM_AUTHOR = 'Team-Inbox';          // Autor automatischer Verlaufseinträge

// Status einer Mail
const STATUS_NEW = 'neu';                    // gilt als ungelesen
const STATUS_PENDING = 'ausstehend';         // wir warten auf eine Info
const STATUS_CLOSED = 'geschlossen';         // fertig – verschwindet aus Posteingang und Team-Ordner
const STATUS_LABEL = { neu: 'Neu', ausstehend: 'Ausstehend', geschlossen: 'Geschlossen' };

/** Alte Werte aus früheren Versionen übersetzen. */
function normStatus_(s) {
  s = String(s || '').toLowerCase();
  if (s === 'erledigt') return STATUS_CLOSED;
  if (s === STATUS_PENDING || s === STATUS_CLOSED) return s;
  return STATUS_NEW;
}
const PRESENCE_TTL_MS = 45 * 1000;           // so lange gilt „sieht gerade / antwortet gerade“

const SHEETS = {
  assign:  { name: 'Zuweisungen', headers: ['key', 'subject', 'from', 'assignee', 'status', 'threadIds', 'createdAt', 'updatedAt', 'updatedBy', 'inbox', 'tags', 'statusAt', 'deletedAt'] },
  notes:   { name: 'Notizen',     headers: ['key', 'author', 'createdAt', 'text', 'type'] },
  team:    { name: 'Team',        headers: ['email', 'name', 'lastSeen'] },
  inboxes: { name: 'Postfaecher', headers: ['address', 'name', 'members', 'skipInbox', 'updatedAt', 'color'] },
  tags:    { name: 'Tags',        headers: ['name', 'createdBy', 'createdAt'] },
  // Diese beiden Blätter pflegt der Admin direkt in der Tabelle (deshalb deutsche Spaltennamen)
  rules: {
    name: 'Regeln',
    headers: ['Aktiv', 'Betreff enthält', 'Absender enthält', 'Postfach', 'Zuweisen an', 'Tag', 'Status', 'Beschreibung'],
    examples: [
      ['nein', 'Rechnung', '', '', '', 'Rechnung', '', 'Beispiel – zum Einschalten „Aktiv“ auf ja setzen: Mails mit „Rechnung“ im Betreff bekommen den Tag „Rechnung“'],
      ['nein', 'Retoure', '', 'info@…', 'name@…', 'Retoure', 'neu', 'Beispiel: Retouren an info@ gehen an eine bestimmte Person'],
    ],
    widths: [70, 180, 180, 180, 180, 120, 110, 420],
  },
  templates: {
    name: 'Vorlagen',
    headers: ['Name', 'Text', 'Postfach', 'Betreff', 'An'],
    examples: [
      ['Danke – wir kümmern uns', 'Hallo {{KundeVorname}},\n\nvielen Dank für Ihre Nachricht. Wir kümmern uns darum und melden uns schnellstmöglich bei Ihnen.\n\nViele Grüße\n{{MeinName}}', ''],
    ],
    widths: [220, 520, 180, 260, 220],
  },
};

/**
 * Einmal im Editor ausführen: legt die Tabelle "Team-Inbox Daten" in deinem Drive an
 * (falls noch keine da ist) und richtet die Tabellenblätter ein.
 */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!SPREADSHEET_ID && !props.getProperty('spreadsheetId')) {
    const ss = SpreadsheetApp.create('Team-Inbox Daten');
    props.setProperty('spreadsheetId', ss.getId());
  }
  Object.keys(SHEETS).forEach(k => sheet_(SHEETS[k])); // inkl. „Regeln“ und „Vorlagen“ mit Beispielen
  const team = sheet_(SHEETS.team);
  if (team.getLastRow() < 2) team.appendRow([Session.getActiveUser().getEmail(), '']);
  const first = ss_().getSheets()[0];
  if (first.getName() !== SHEETS.assign.name && first.getLastRow() === 0) ss_().deleteSheet(first);
  console.log('Fertig. Tabelle: ' + ss_().getUrl());
}

// ---------------------------------------------------------------- Web-App

function doGet(e) {
  if (e && e.parameter && e.parameter.payload) return respond_(e.parameter.payload);
  const me = Session.getActiveUser().getEmail();
  return HtmlService.createHtmlOutput(
    '<div style="font-family:system-ui,sans-serif;padding:40px 24px;text-align:center">' +
    '<div style="font-size:48px">✅</div>' +
    '<h2 style="margin:8px 0">Team-Inbox ist aktiviert</h2>' +
    '<p style="color:#5f6368">Angemeldet als <b>' + escapeHtml_(me) + '</b>.<br>' +
    'Dieses Fenster schließt sich gleich von selbst.</p></div>'
  ).setTitle('Team-Inbox');
}

function doPost(e) {
  return respond_(e && e.postData ? e.postData.contents : '{}');
}

function respond_(raw) {
  let out;
  try {
    const req = JSON.parse(raw || '{}');
    out = { ok: true, data: route_(req) };
    // Änderung merken → die anderen sehen per „ping“ sofort, dass sie neu laden sollen
    if (CHANGING_ACTIONS_[req.action]) tryIt_(() => CacheService.getScriptCache().put('ti_ver', String(Date.now()), 21600));
  } catch (err) {
    out = { ok: false, error: (err && err.message) || String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Neue Version von GitHub schneller übernehmen: höchstens einmal pro Minute nachsehen (statt alle 5 Minuten im Lader).
 * Nutzt die Hilfsfunktionen des Laders (Code.gs) – fehlen sie, passiert einfach nichts.
 */
function maybeRefreshCode_() {
  if (typeof getChunked_ !== 'function' || typeof putChunked_ !== 'function' || typeof APP_URL === 'undefined') return;
  const cache = CacheService.getScriptCache();
  if (cache.get('ti_codecheck')) return;
  cache.put('ti_codecheck', '1', 60);
  const res = UrlFetchApp.fetch(APP_URL + '?v=' + Math.floor(Date.now() / 60000), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return;
  const code = res.getContentText();
  if (code.indexOf('TEAM_INBOX_APP') < 0 || code === getChunked_(cache, 'app:fresh')) return;
  putChunked_(cache, 'app:fresh', code, 300);
  putChunked_(cache, 'app:backup', code, 21600);
  cache.put('ti_codever', String(Date.now()), 21600); // Erweiterungen gleichen daraufhin sofort ab
}

const CHANGING_ACTIONS_ = { bulk: 1, assign: 1, status: 1, addNote: 1, tag: 1, adminSetConfig: 1, adminSaveInbox: 1, adminRemoveInbox: 1, adminDeleteTag: 1, rulesSave: 1, templatesSave: 1 };

function route_(req) {
  // Ganz schnelle Abfrage „hat sich etwas geändert?“ – ohne Tabelle, nur Zwischenspeicher
  if (req.action === 'ping') {
    tryIt_(maybeRefreshCode_);
    const c = CacheService.getScriptCache();
    return { v: c.get('ti_ver') || '0', cv: c.get('ti_codever') || '0' };
  }

  const me = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!me) throw new Error('Benutzer unbekannt. Bitte die Team-Inbox in Gmail einmal aktivieren.');

  switch (req.action) {
    case 'whoami': {
      const admin = isAdmin_(me);
      return Object.assign(meta_(me), {
        isAdmin: admin,
        sheetUrl: admin ? ss_().getUrl() : '',
        backup: admin ? backupInfo_() : null,
      });
    }

    case 'get':
      return Object.assign(meta_(me), { record: getRecord_(req) });

    case 'assign': {
      const assignee = String(req.assignee || '').trim().toLowerCase();
      if (assignee && !readTeam_().some(t => t.email === assignee)) {
        throw new Error(assignee + ' gehört nicht zum Team.');
      }
      // Bei Team-Postfächern nur Mitglieder dieses Postfachs
      const ibOf = req.inbox ? readInboxes_().find(i => i.address === String(req.inbox).toLowerCase()) : null;
      if (assignee && ibOf && ibOf.members.length && ibOf.members.indexOf(assignee) < 0) {
        throw new Error(displayName_(assignee) + ' gehört nicht zum Postfach „' + ibOf.name + '“.');
      }
      const comment = String(req.comment || '').trim().slice(0, 2000);
      let previous = '';
      const record = update_(req, me, row => {
        previous = String(row.assignee || '').toLowerCase();
        row.assignee = assignee;
        if (!row.status) row.status = STATUS_NEW;
        if (normStatus_(row.status) === STATUS_CLOSED) { row.status = STATUS_NEW; row.statusAt = new Date(); row.deletedAt = ''; }
      }, () => {
        if (previous === assignee && !comment) return;
        let text;
        if (!assignee) text = 'hat die Zuweisung aufgehoben – die Mail liegt wieder im Team-Postfach';
        else if (assignee === me) text = previous ? 'hat die Mail übernommen' : 'hat die Mail sich selbst zugewiesen';
        else text = (previous ? 'hat die Mail weitergegeben an ' : 'hat die Mail zugewiesen an ') + displayName_(assignee);
        appendNote_(req.key, me, text + (comment ? ': „' + comment + '“' : ''), 'system');
      });
      // Mails aus einem Team-Postfach hat jeder schon in seinem eigenen Postfach – sie wandern beim Abgleich
      // automatisch in den Posteingang der Person. Nur persönliche Mails (die nur ich habe) werden weitergeleitet.
      if (SEND_NOTIFICATIONS && assignee && assignee !== me && assignee !== previous && !record.inbox && req.threadId) {
        tryIt_(() => forwardToAssignee_(me, assignee, req.threadId, record, comment), e => console.warn('Weiterleiten: ' + e.message));
      }
      // Selbst übernommen → sofort in den eigenen Posteingang und Ordner legen (ohne auf den Abgleich zu warten)
      if (req.threadId) tryIt_(() => applyAssignmentNow_(me, req.threadId, record), e => console.warn('Sofort einsortieren: ' + e.message));
      return { record: record };
    }

    case 'status': {
      const status = normStatus_(req.status);
      let before = '';
      const record = update_(req, me, row => {
        before = normStatus_(row.status);
        row.status = status;
        if (status !== STATUS_CLOSED) row.deletedAt = '';
        if (status !== before || !row.statusAt) row.statusAt = new Date();
      }, () => {
        if (before === status) return;
        appendNote_(req.key, me, 'hat den Status auf „' + STATUS_LABEL[status] + '“ gesetzt', 'system');
      });
      // In meinem Postfach sofort umsortieren (die anderen ziehen per Abgleich nach)
      if (req.threadId && before !== status) tryIt_(() => applyStatusNow_(me, req.threadId, record), e => console.warn('Status sofort: ' + e.message));
      return { record: record };
    }

    case 'bulk':
      return bulk_(req, me);

    case 'folderThreads': {
      // alle Unterhaltungen eines Team-Ordners (für „Alle … Konversationen auswählen“ in Gmail)
      const l = (Gmail.Users.Labels.list('me').labels || []).find(x => x.name === String(req.label || ''));
      if (!l) return { threadIds: [] };
      let ids = [], pageToken;
      do {
        const res = Gmail.Users.Threads.list('me', { labelIds: [l.id], maxResults: 500, pageToken: pageToken });
        ids = ids.concat(((res && res.threads) || []).map(t => t.id));
        pageToken = res && res.nextPageToken;
      } while (pageToken && ids.length < 2000);
      return { threadIds: ids };
    }

    case 'addNote': {
      const text = String(req.text || '').trim();
      if (!text) throw new Error('Die Notiz ist leer.');
      if (text.length > 5000) throw new Error('Die Notiz ist zu lang (max. 5000 Zeichen).');
      const record = update_(req, me, () => {}, () => {
        appendNote_(req.key, me, text, 'note');
      });
      return { record: record };
    }

    case 'tag': {
      const op = req.op === 'remove' ? 'remove' : 'add';
      let tag = normalizeTag_(req.tag);
      if (!tag) throw new Error('Bitte einen Tag-Namen eingeben.');
      if (op === 'add') tag = ensureTag_(tag, me);
      const record = update_(req, me, row => {
        const list = splitList_(row.tags).filter(t => t.toLowerCase() !== tag.toLowerCase());
        if (op === 'add') list.push(tag);
        row.tags = joinList_(list);
      });
      return { record: record, tags: readTags_() };
    }

    case 'list':
      return Object.assign(meta_(me), { records: list_() });

    case 'presence':
      return { others: presence_(me, req) };

    case 'sync': {
      // Nie zwei Abgleiche gleichzeitig für dieselbe Person – sonst meldet Gmail „zu viele gleichzeitige Anfragen“
      const lock = LockService.getUserLock();
      if (!lock.tryLock(req.quick ? 2000 : 20000)) return { skipped: true, busy: true };
      try {
        if (!req.quick && isAdmin_(me)) tryIt_(backupDaily_, e => console.warn('Sicherung: ' + e.message));
        return sync_(me, !!req.quick);
      } finally {
        lock.releaseLock();
      }
    }

    // ----- nur Admin
    case 'adminLoad':
      requireAdmin_(me);
      return adminLoad_();

    case 'adminSaveInbox':
      requireAdmin_(me);
      return adminSaveInbox_(req, me);

    case 'adminRemoveInbox':
      requireAdmin_(me);
      return adminRemoveInbox_(req);

    case 'adminSendWelcome': {
      requireAdmin_(me);
      const ib = readInboxes_().find(i => i.address === String(req.address || '').toLowerCase());
      if (!ib) throw new Error('Postfach nicht gefunden.');
      const to = (req.members || ib.members).filter(m => ib.members.indexOf(m) >= 0);
      to.forEach(m => sendWelcome_(m, ib, me, req.webAppUrl));
      return { sent: to };
    }

    case 'adminDeleteTag': {
      requireAdmin_(me);
      const tag = normalizeTag_(req.tag).toLowerCase();
      withLock_(() => {
        const tt = readTable_(SHEETS.tags);
        tt.rows.filter(r => String(r.name).toLowerCase() === tag).reverse().forEach(r => tt.sh.deleteRow(r._row));
        const at = readTable_(SHEETS.assign);
        const col = SHEETS.assign.headers.indexOf('tags') + 1;
        at.rows.forEach(r => {
          const list = splitList_(r.tags);
          const next = list.filter(t => t.toLowerCase() !== tag);
          if (next.length !== list.length) at.sh.getRange(r._row, col).setValue(joinList_(next));
        });
      });
      return { tags: readTags_() };
    }

    // ----- Regeln (nur Admin) und Vorlagen (alle) – bearbeitet in den Optionen der Erweiterung
    case 'rulesGet':
      requireAdmin_(me);
      return { rules: readRules_() };

    case 'rulesSave': {
      requireAdmin_(me);
      const yesNo = v => (v ? 'ja' : 'nein');
      const rows = (req.rules || []).slice(0, 200).map(r => [
        yesNo(r.active), String(r.subject || '').trim(), String(r.from || '').trim(),
        String(r.inbox || '').trim().toLowerCase(), String(r.assignee || '').trim().toLowerCase(),
        normalizeTag_(r.tag), r.status ? normStatus_(r.status) : '', String(r.label || '').trim(),
      ]);
      writeRows_(SHEETS.rules, rows);
      return { rules: readRules_() };
    }

    case 'templatesGet':
      return { templates: readTemplates_() };

    case 'templatesSave': {
      const rows = (req.templates || []).slice(0, 200)
        .filter(t => String(t.name || '').trim() && String(t.text || '').trim())
        .map(t => [String(t.name).trim().slice(0, 100), String(t.text).slice(0, 45000), String(t.inbox || '').trim().toLowerCase(), String(t.subject || '').trim().slice(0, 250),
          String(t.to || '').split(/[,;\s]+/).map(x => x.trim()).filter(x => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)).join(', ').slice(0, 500)]);
      writeRows_(SHEETS.templates, rows);
      return { templates: readTemplates_() };
    }

    case 'adminSetConfig':
      requireAdmin_(me);
      if (req.rootLabel !== undefined) {
        const v = String(req.rootLabel || '').replace(/[\/\\]/g, '-').trim().slice(0, 40);
        PropertiesService.getScriptProperties().setProperty('rootLabel', v || 'Team');
      }
      if (req.extensionUrl !== undefined) PropertiesService.getScriptProperties().setProperty('extensionUrl', String(req.extensionUrl || '').trim());
      if (req.labelNames) {
        const clean = {};
        Object.keys(req.labelNames).forEach(e => {
          const v = String(req.labelNames[e] || '').trim().replace(/[\/\\]/g, '-').slice(0, 40);
          if (v) clean[String(e).toLowerCase()] = v;
        });
        PropertiesService.getScriptProperties().setProperty('labelNames', JSON.stringify(clean));
        labelNamesCache_ = null;
      }
      return { config: config_() };

    default:
      throw new Error('Unbekannte Aktion: ' + req.action);
  }
}

// ---------------------------------------------------------------- Zuweisungen & Notizen

function meta_(me) {
  return {
    me: me,
    team: readTeam_(),
    inboxes: readInboxes_().map(ib => ({ address: ib.address, name: ib.name, members: ib.members })),
    tags: readTags_(),
    templates: readTemplates_(),
    labelNames: labelNames_(),
    rootLabel: LABEL_PARENT,
  };
}

/** Regeln so, wie die Optionen-Seite sie anzeigt. */
function readRules_() {
  const yes = v => /^(ja|yes|x|1|true|wahr|an)$/i.test(String(v).trim());
  return readTable_(SHEETS.rules).rows.map(r => ({
    active: yes(r['Aktiv']),
    subject: String(r['Betreff enthält'] || ''),
    from: String(r['Absender enthält'] || ''),
    inbox: String(r['Postfach'] || '').trim().toLowerCase(),
    assignee: String(r['Zuweisen an'] || '').trim().toLowerCase(),
    tag: String(r['Tag'] || ''),
    status: String(r['Status'] || '').trim() ? normStatus_(r['Status']) : '',
    label: String(r['Beschreibung'] || ''),
  })).filter(r => !/^Beispiel/.test(r.label) || r.active); // Beispielzeilen aus der Tabelle ausblenden
}

/** Alle Datenzeilen eines Blatts ersetzen (Kopfzeile bleibt). */
function writeRows_(def, rows) {
  withLock_(() => {
    const sh = sheet_(def);
    const n = def.headers.length;
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, n).clearContent();
    if (rows.length) sh.getRange(2, 1, rows.length, n).setValues(rows.map(r => r.map(v => safe_(v))));
  });
}

/** E-Mail-Vorlagen aus dem Blatt „Vorlagen“. */
function readTemplates_() {
  return tryIt_(() => readTable_(SHEETS.templates).rows
    .filter(r => String(r['Name']).trim() && String(r['Text']).trim())
    .map(r => ({
      name: String(r['Name']).trim(),
      text: String(r['Text']),
      inbox: String(r['Postfach'] || '').trim().toLowerCase(),
      subject: String(r['Betreff'] || '').trim(),
      to: String(r['An'] || '').trim(),
    }))) || [];
}

/**
 * Ermittelt einen postfachübergreifenden Schlüssel für die Unterhaltung:
 * die Message-ID der ersten Nachricht. Die Thread-ID aus Gmail ist je Postfach
 * verschieden, die Message-ID ist überall gleich.
 */
function resolve_(threadId) {
  if (!threadId) throw new Error('Keine Thread-ID übergeben.');
  const thread = GmailApp.getThreadById(threadId);
  if (!thread) throw new Error('Unterhaltung nicht gefunden.');
  const first = thread.getMessages()[0];
  // Team-Postfach erkennen: erst über alle Nachrichten der Unterhaltung (An/Cc/Liste), sonst über den Team-Ordner
  const msgs = thread.getMessages();
  const headerText = msgs.slice(0, 10).map(m => [m.getTo(), m.getCc(), tryIt_(() => m.getHeader('List-Id')), tryIt_(() => m.getHeader('Delivered-To'))].join(' ')).join(' ').toLowerCase();
  let inbox = matchInbox_(headerText);
  if (!inbox) {
    const names = tryIt_(() => thread.getLabels().map(l => l.getName())) || [];
    const ib = readInboxes_().find(i => names.some(n => isInboxLabelOf_(n, i)));
    if (ib) inbox = ib.address;
  }
  return {
    key: messageKey_(first, threadId),
    subject: thread.getFirstMessageSubject() || '(kein Betreff)',
    from: realFrom_(first),
    inbox: inbox,
  };
}

function matchInbox_(text) {
  const ib = readInboxes_().find(i => text.indexOf(i.address) >= 0 || text.indexOf('<' + i.address.replace('@', '.') + '>') >= 0);
  return ib ? ib.address : '';
}

function getRecord_(req) {
  const info = resolve_(req.threadId);
  let table = readTable_(SHEETS.assign);
  // Früher unter einer Notlösungs-Kennung gespeichert? → jetzt auf die echte Kennung umstellen
  if (!table.rows.some(r => r.key === info.key) && migrateKey_('thread:' + req.threadId, info.key)) table = readTable_(SHEETS.assign);
  const row = table.rows.find(r => r.key === info.key);
  if (!row) {
    return toRecord_({ key: info.key, subject: info.subject, from: info.from, inbox: info.inbox, assignee: '', status: '', threadIds: '|' + req.threadId + '|' }, []);
  }
  // Thread-ID dieses Postfachs merken, damit die Liste in Gmail Markierungen zeigen kann.
  if (!hasThreadId_(row, req.threadId) || (!row.inbox && info.inbox)) {
    withLock_(() => {
      const fresh = readTable_(SHEETS.assign).rows.find(r => r.key === info.key);
      if (!fresh) return;
      addThreadId_(fresh, req.threadId);
      if (!fresh.inbox && info.inbox) fresh.inbox = info.inbox;
      table.sh.getRange(fresh._row, 1, 1, SHEETS.assign.headers.length).setValues([rowValues_(fresh)]);
      row.threadIds = fresh.threadIds;
      row.inbox = fresh.inbox;
    });
  }
  if (!row.inbox) row.inbox = info.inbox;
  return toRecord_(row, notesFor_(info.key));
}

function update_(req, me, mutate, extra) {
  if (!req.key) throw new Error('Kein Schlüssel übergeben.');
  let row;
  withLock_(() => {
    const table = readTable_(SHEETS.assign);
    row = table.rows.find(r => r.key === req.key);
    const now = new Date();
    if (!row) {
      row = { key: req.key, subject: req.subject || '', from: req.from || '', assignee: '', status: STATUS_NEW, threadIds: '', createdAt: now, inbox: req.inbox || '' };
    }
    mutate(row);
    if (req.threadId) addThreadId_(row, req.threadId);
    if (!row.inbox && req.inbox) row.inbox = req.inbox;
    row.updatedAt = now;
    row.updatedBy = me;
    const values = rowValues_(row);
    if (row._row) table.sh.getRange(row._row, 1, 1, values.length).setValues([values]);
    else table.sh.appendRow(values);
    if (extra) extra();
  });
  return toRecord_(row, notesFor_(req.key));
}

function rowValues_(row) {
  return SHEETS.assign.headers.map(h => (h === 'createdAt' || h === 'updatedAt' || h === 'statusAt' || h === 'deletedAt') ? (row[h] || '') : safe_(row[h]));
}

function list_() {
  // Nur, was gebraucht wird: alle offenen Mails + geschlossene der letzten 30 Tage (die Tabellen wachsen mit der Zeit)
  const since = Date.now() - 30 * 24 * 3600 * 1000;
  const rows = readTable_(SHEETS.assign).rows
    .filter(r => normStatus_(r.status) !== STATUS_CLOSED || !(r.updatedAt instanceof Date) || r.updatedAt.getTime() > since)
    .sort((a, b) => String(iso_(b.updatedAt)).localeCompare(String(iso_(a.updatedAt))))
    .slice(0, 500);
  const wantKey = {};
  rows.forEach(r => { wantKey[String(r.key)] = true; });
  const counts = {};
  const byKey = {}; // Notizen und Verlauf gleich mitschicken → die Leiste kann alles sofort zeigen
  readTable_(SHEETS.notes).rows.forEach(n => {
    if (!wantKey[String(n.key)]) return;
    if (n.type !== 'system') counts[n.key] = (counts[n.key] || 0) + 1;
    (byKey[n.key] = byKey[n.key] || []).push({ author: n.author, createdAt: iso_(n.createdAt), text: String(n.text), type: String(n.type || 'note') });
  });
  Object.keys(byKey).forEach(k => byKey[k].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  return rows
    .map(r => Object.assign(toRecord_(r, byKey[r.key] || []), { noteCount: counts[r.key] || 0 }))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, 500);
}

function notesFor_(key) {
  return readTable_(SHEETS.notes).rows
    .filter(n => n.key === key)
    .map(n => ({ author: n.author, createdAt: iso_(n.createdAt), text: String(n.text), type: String(n.type || 'note') }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function appendNote_(key, author, text, type) {
  sheet_(SHEETS.notes).appendRow([safe_(key), author, new Date(), safe_(text), type || 'note']);
}

// ---------------------------------------------------------------- Tags

function normalizeTag_(t) {
  return String(t || '').replace(/[|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
}

function readTags_() {
  const seen = {};
  return readTable_(SHEETS.tags).rows
    .map(r => normalizeTag_(r.name))
    .filter(n => n && !seen[n.toLowerCase()] && (seen[n.toLowerCase()] = true))
    .sort((a, b) => a.localeCompare(b, 'de'));
}

/** Gibt den vorhandenen Tag (mit dessen Schreibweise) zurück oder legt ihn neu an. */
function ensureTag_(tag, me) {
  let result = tag;
  withLock_(() => {
    const existing = readTags_().find(t => t.toLowerCase() === tag.toLowerCase());
    if (existing) result = existing;
    else sheet_(SHEETS.tags).appendRow([safe_(tag), me, new Date()]);
  });
  return result;
}

function splitList_(s) {
  return String(s || '').split('|').map(x => x.trim()).filter(Boolean);
}

function joinList_(list) {
  return list.length ? '|' + list.join('|') + '|' : '';
}

function displayName_(email) {
  const t = readTeam_().find(x => x.email === String(email).toLowerCase());
  return (t && t.name) || String(email).split('@')[0];
}

/**
 * Persönliche Mail jemandem zuweisen: Die Person hat diese Mail nicht in ihrem Postfach – also echt weiterleiten.
 * Die weitergeleitete Mail bekommt einen eigenen Eintrag, der ihr zugewiesen ist (Posteingang + Ordner + Leiste).
 */
function forwardToAssignee_(me, assignee, threadId, record, comment) {
  const t = GmailApp.getThreadById(String(threadId));
  if (!t) return;
  const msgs = t.getMessages();
  const m = msgs[msgs.length - 1];
  const started = Date.now();
  m.forward(assignee);
  // Die gesendete Weiterleitung suchen, um ihr einen eigenen Eintrag zu geben
  let sent = null;
  for (let i = 0; i < 5 && !sent; i++) {
    Utilities.sleep(800);
    GmailApp.search('in:sent to:' + assignee + ' newer_than:1d', 0, 5).some(th => {
      const last = th.getMessages().slice(-1)[0];
      if (last.getDate().getTime() >= started - 5000) { sent = last; return true; }
      return false;
    });
  }
  if (!sent) return;
  const key = messageKey_(sent, sent.getThread().getId());
  update_({ key: key, subject: sent.getSubject(), from: record.from, inbox: '' }, me, row => {
    row.assignee = assignee;
    row.status = STATUS_NEW;
    row.statusAt = new Date();
  }, () => appendNote_(key, me, 'hat die Mail an ' + displayName_(assignee) + ' weitergeleitet und zugewiesen' + (comment ? ': „' + comment + '“' : ''), 'system'));
  appendNote_(record.key, me, 'hat die Mail an ' + displayName_(assignee) + ' weitergeleitet (persönliche Mail)', 'system');
}

// ---------------------------------------------------------------- Gmail-Ordner je Person

/**
 * Läuft im Postfach der aufrufenden Person:
 * - legt für jedes Team-Postfach, in dem sie Mitglied ist, Label + Filter an (bzw. aktualisiert sie)
 * - entfernt Label + Filter von Postfächern, in denen sie nicht mehr Mitglied ist
 */
function sync_(me, quick) {
  const t0 = Date.now();
  const timeLeft = () => Date.now() - t0 < 240000; // Apps Script bricht nach 6 Minuten ab → Zusatzarbeit rechtzeitig vertagen
  const props = PropertiesService.getUserProperties();
  const state = JSON.parse(props.getProperty('ti_state') || '{}');
  const report = { added: [], removed: [], assigned: 0, errors: [] };
  const warn = label => e => { console.warn(label + ': ' + (e && e.message)); report.errors.push(label + ': ' + (e && e.message)); };

  let labels = gmailRetry_(() => Gmail.Users.Labels.list('me').labels) || [];

  // Hauptordner wurde in den Optionen umbenannt → alle eigenen Ordner mitnehmen (Mails und Filter bleiben erhalten)
  const prevRoot = props.getProperty('ti_root') || 'Team';
  if (prevRoot !== LABEL_PARENT) {
    labels.filter(l => l.name === prevRoot || l.name.indexOf(prevRoot + '/') === 0).forEach(l => {
      const name = LABEL_PARENT + l.name.slice(prevRoot.length);
      if (!labels.some(x => x.name === name)) tryIt_(() => Gmail.Users.Labels.patch({ name: name }, 'me', l.id));
    });
    labels = Gmail.Users.Labels.list('me').labels || [];
  }
  props.setProperty('ti_root', LABEL_PARENT);
  const filters = quick ? [] : (gmailRetry_(() => Gmail.Users.Settings.Filters.list('me').filter) || []);

  const findLabel = (name, id) => labels.find(l => (id && l.id === id) || l.name === name);
  // Reine Übersichts-Ordner (Mir zugewiesen, Zugewiesen/<Person>) links anzeigen, an der Mail selbst aber
  // nicht als zusätzlichen Chip – wer zuständig ist, zeigt schon der Team-Inbox-Chip am Betreff.
  const allInboxes = readInboxes_();
  const chipVisibility = name => (name === LABEL_ASSIGNED || name === LABEL_BY_PERSON || isPersonLabel_(name, allInboxes)) ? 'hide' : 'show';
  const ensureLabel = (name, oldId) => {
    let l = findLabel(name, null);
    if (l) {
      if (l.messageListVisibility && l.messageListVisibility !== chipVisibility(name)) {
        l = tryIt_(() => Gmail.Users.Labels.patch({ name: l.name, messageListVisibility: chipVisibility(name) }, 'me', l.id)) || l;
        labels = labels.filter(x => x.id !== l.id).concat([l]);
      }
      return l;
    }
    const old = oldId && labels.find(x => x.id === oldId);
    if (old) { // Postfach wurde umbenannt → Label umbenennen statt neu anlegen
      l = Gmail.Users.Labels.patch({ name: name }, 'me', old.id);
    } else {
      l = Gmail.Users.Labels.create({ name: name, labelListVisibility: 'labelShow', messageListVisibility: chipVisibility(name) }, 'me');
    }
    labels = labels.filter(x => x.id !== l.id).concat([l]);
    return l;
  };

  const inboxes = readInboxes_();
  const mine = inboxes.filter(ib => ib.members.indexOf(me) >= 0);

  // Schneller Abgleich (z. B. direkt nach einer Zuweisung): nur Status und Zuweisungs-Ordner
  if (quick) {
    const since = Number(props.getProperty('ti_lastSyncAt')) || 0;
    report.rescued = tryIt_(() => rescueFromSpam_(mine), warn('Spam')) || 0;
    report.reopened = tryIt_(() => reopenOnCustomerReply_(me, mine, since), warn('Wieder-Öffnen')) || [];
    report.rules = tryIt_(() => applyRules_(mine, since), warn('Regeln')) || [];
    report.deleted = tryIt_(() => detectDeletes_(me, mine), warn('Löschen')) || 0;
    report.statusApplied = tryIt_(() => applyStatusChanges_(mine, since), warn('Status')) || 0;
    report.closedFixed = tryIt_(() => fixClosedInMain_(mine), warn('Geschlossen')) || 0;
    report.reconciled = timeLeft() && tryIt_(() => reconcileMain_(mine), warn('Abgleich Hauptordner')) || 0;
    if (timeLeft()) tryIt_(() => syncAssignments_(me, props, labels, ensureLabel, report, since), warn('Zuweisungen'));
    addInboxCounts_(mine, report);
    report.quick = true;
    return report;
  }

  if (mine.length) ensureLabel(LABEL_PARENT);

  mine.forEach(ib => tryIt_(() => {
    const prev = state[ib.address] || {};
    const labelName = inboxLabelName_(ib);
    // älterer Ordner „Team/Postfächer/<Name>“ wird dabei umbenannt (gleiche Kennung → Filter und Mails bleiben erhalten)
    const label = ensureLabel(labelName, prev.labelId || (labels.find(l => l.name === legacyInboxLabelName_(ib)) || {}).id);
    // alten „Team/<Name>/Geschlossen“ mitnehmen und links ausblenden
    tryIt_(() => {
      const newClosed = labelName + '/Geschlossen';
      const oldClosed = labels.find(l => l.name === legacyInboxLabelName_(ib) + '/Geschlossen');
      let cur = labels.find(l => l.name === newClosed);
      if (oldClosed && !cur) cur = Gmail.Users.Labels.patch({ name: newClosed, labelListVisibility: 'labelShow' }, 'me', oldClosed.id);
      else if (oldClosed && cur) {
        const o = GmailApp.getUserLabelByName(oldClosed.name), n = GmailApp.getUserLabelByName(newClosed);
        const ts = o.getThreads(0, 500);
        for (let i = 0; i < ts.length; i += 100) n.addToThreads(ts.slice(i, i + 100));
        Gmail.Users.Labels.remove('me', oldClosed.id);
      }
      if (cur && cur.labelListVisibility === 'labelHide') Gmail.Users.Labels.patch({ name: newClosed, labelListVisibility: 'labelShow' }, 'me', cur.id);
    });
    // Farbe aus den Optionen für den Postfach-Ordner und alle Unterordner
    if (ib.color && LABEL_COLORS[ib.color]) tryIt_(() => {
      const [bg, fg] = LABEL_COLORS[ib.color];
      labels.filter(l => l.name === labelName || l.name.indexOf(labelName + '/') === 0).forEach(l => {
        if (l.color && l.color.backgroundColor === bg && l.color.textColor === fg) return;
        const upd = tryIt_(() => Gmail.Users.Labels.patch({ name: l.name, color: { backgroundColor: bg, textColor: fg } }, 'me', l.id));
        if (upd) labels = labels.filter(x => x.id !== upd.id).concat([upd]);
      });
    });
    const query = inboxQuery_(ib.address);
    const removeIds = ib.skipInbox ? ['INBOX'] : [];

    const existing = prev.filterId && filters.find(f => f.id === prev.filterId);
    const same = existing &&
      existing.criteria && existing.criteria.query === query &&
      existing.action && JSON.stringify(existing.action.addLabelIds || []) === JSON.stringify([label.id]) &&
      JSON.stringify(existing.action.removeLabelIds || []) === JSON.stringify(removeIds);

    let filterId = prev.filterId;
    if (!same) {
      const action = { addLabelIds: [label.id] };
      if (removeIds.length) action.removeLabelIds = removeIds;
      // Gibt es genau diesen Filter schon (z. B. nach einem Umbau oder doppelt angelegt)? Dann den übernehmen.
      const twin = filters.find(f => f.criteria && f.criteria.query === query && f.action &&
        JSON.stringify(f.action.addLabelIds || []) === JSON.stringify(action.addLabelIds) &&
        JSON.stringify(f.action.removeLabelIds || []) === JSON.stringify(action.removeLabelIds || []));
      if (twin) {
        filterId = twin.id;
      } else {
        if (existing) tryIt_(() => Gmail.Users.Settings.Filters.remove('me', existing.id));
        // Alte Filter für dieselbe Adresse (andere Einstellungen) entfernen, damit nichts doppelt greift
        filters.filter(f => f.criteria && f.criteria.query === query && (!existing || f.id !== existing.id))
          .forEach(f => tryIt_(() => Gmail.Users.Settings.Filters.remove('me', f.id)));
        const created = tryIt_(() => Gmail.Users.Settings.Filters.create({ criteria: { query: query }, action: action }, 'me'),
          warn('Filter'));
        if (created) filterId = created.id;
      }
    }

    if (!prev.filterId) {
      // Erstes Mal: vorhandene Mails dieses Postfachs ebenfalls einsortieren
      const gLabel = GmailApp.getUserLabelByName(labelName);
      const threads = GmailApp.search(query, 0, 300);
      for (let i = 0; i < threads.length; i += 100) gLabel.addToThreads(threads.slice(i, i + 100));
      report.added.push(ib.name);
    }
    state[ib.address] = { labelId: label.id, filterId: filterId };
  }, warn('Postfach ' + ib.name)));

  // Gelöschte Team-Postfächer: Ordner (samt Unterordnern) und Gmail-Filter bei jedem entfernen –
  // auch wenn dieses Postfach die Zuordnung nicht mehr kennt. Die Mails selbst bleiben in „Alle Nachrichten“.
  tryIt_(() => {
    const removed = JSON.parse(PropertiesService.getScriptProperties().getProperty('removedInboxes') || '[]')
      .filter(x => !inboxes.some(ib => ib.address === x.address || ib.name === x.name));
    // Ordner unter dem Hauptordner, die wie ein Team-Postfach aussehen (mit „Geschlossen“ oder „Meine“), es aber nicht mehr gibt
    const reserved = ['Zugewiesen', 'Mir zugewiesen', 'Kollegen', 'Meine', 'Postfächer'];
    labels.forEach(l => {
      const parts = l.name.split('/');
      if (parts.length !== 2 || parts[0] !== LABEL_PARENT || reserved.indexOf(parts[1]) >= 0) return;
      if (inboxes.some(ib => ib.name === parts[1])) return;
      const ours = labels.some(c => c.name === l.name + '/Geschlossen' || c.name === l.name + '/Meine');
      if (ours && !removed.some(x => x.name === parts[1])) removed.push({ address: '', name: parts[1] });
    });
    if (!removed.length) return;
    removed.forEach(x => {
      const base = LABEL_PARENT + '/' + x.name;
      labels.filter(l => l.name === base || l.name.indexOf(base + '/') === 0)
        .sort((a, b) => b.name.length - a.name.length) // Unterordner zuerst
        .forEach(l => tryIt_(() => Gmail.Users.Labels.remove('me', l.id)));
      if (x.address) {
        const q = inboxQuery_(x.address);
        filters.filter(f => f.criteria && f.criteria.query === q).forEach(f => tryIt_(() => Gmail.Users.Settings.Filters.remove('me', f.id)));
        delete state[x.address];
      }
    });
    labels = Gmail.Users.Labels.list('me').labels || [];
  });

  // Nicht mehr Mitglied → Filter und Label entfernen (die Mails selbst bleiben in "Alle Nachrichten")
  Object.keys(state).forEach(addr => {
    if (mine.some(ib => ib.address === addr)) return;
    const s = state[addr];
    if (s.filterId) tryIt_(() => Gmail.Users.Settings.Filters.remove('me', s.filterId));
    if (s.labelId) {
      // samt Unterordnern (z. B. „…/Geschlossen“)
      const own = labels.find(l => l.id === s.labelId);
      if (own) labels.filter(l => l.name.indexOf(own.name + '/') === 0).forEach(l => tryIt_(() => Gmail.Users.Labels.remove('me', l.id)));
      tryIt_(() => Gmail.Users.Labels.remove('me', s.labelId));
    }
    const ib = inboxes.find(i => i.address === addr);
    report.removed.push(ib ? ib.name : addr);
    delete state[addr];
  });

  const lastSync = Number(props.getProperty('ti_lastSyncAt')) || 0;
  const syncStarted = Date.now();
  report.reopened = tryIt_(() => reopenOnCustomerReply_(me, mine, lastSync), warn('Wieder-Öffnen')) || [];
  report.rules = tryIt_(() => applyRules_(mine, lastSync), warn('Regeln')) || [];
  report.rescued = tryIt_(() => rescueFromSpam_(mine), warn('Spam')) || 0;
  report.deleted = tryIt_(() => detectDeletes_(me, mine), warn('Löschen')) || 0;
  report.statusApplied = tryIt_(() => applyStatusChanges_(mine, lastSync), warn('Status')) || 0;
  report.closedFixed = tryIt_(() => fixClosedInMain_(mine), warn('Geschlossen')) || 0;
  report.reconciled = timeLeft() && tryIt_(() => reconcileMain_(mine), warn('Abgleich Hauptordner')) || 0;
  // Einmalig: schon früher geschlossene Mails in die neuen „Geschlossen“-Ordner einsortieren
  if (!props.getProperty('ti_closedBackfill')) {
    tryIt_(() => {
      readTable_(SHEETS.assign).rows
        .filter(r => normStatus_(r.status) === STATUS_CLOSED)
        .slice(0, 300)
        .forEach(r => {
          const ib = mine.find(i => i.address === String(r.inbox || ''));
          if (!ib) return;
          const key = String(r.key);
          const t = key.indexOf('thread:') === 0 ? tryIt_(() => GmailApp.getThreadById(key.slice(7)))
            : (GmailApp.search('rfc822msgid:' + key, 0, 1)[0] || null);
          if (t) closedLabel_(ib, true).addToThread(t);
        });
      props.setProperty('ti_closedBackfill', '1');
    }, warn('Geschlossen nachsortieren'));
  }
  if (timeLeft()) tryIt_(() => syncAssignments_(me, props, labels, ensureLabel, report, lastSync), warn('Zuweisungen'));
  addInboxCounts_(mine, report);
  props.setProperty('ti_lastSyncAt', String(syncStarted));

  props.setProperty('ti_state', JSON.stringify(state));
  touchLastSeen_(me);
  report.inboxes = mine.map(ib => ib.name);
  report.sendAs = tryIt_(() => sendAsStatus_(me, mine), warn('Senden als')) || [];
  report.ms = Date.now() - t0;
  return report;
}

/**
 * Zuweisungen im eigenen Postfach sichtbar machen:
 * - Posteingang für alles, was mir offen zugewiesen ist
 * - "Team/Zugewiesen/<Name>" für jede Person mit offenen Zuweisungen (Überblick fürs Team)
 * Geschlossene oder abgegebene Mails werden wieder aus dem Posteingang genommen –
 * aber nur, wenn das Script sie selbst dorthin gelegt hat.
 */
function syncAssignments_(me, props, labels, ensureLabel, report, lastSync) {
  const inboxes = readInboxes_();
  const open = readTable_(SHEETS.assign).rows
    .filter(r => r.assignee && normStatus_(r.status) !== STATUS_CLOSED)
    .slice(0, 200);

  // Message-ID → Thread-ID in diesem Postfach (nur Treffer werden gemerkt)
  const cache = JSON.parse(props.getProperty('ti_threads') || '{}');
  const newCache = {};
  let migrated = 0;
  const findThread = (key) => {
    key = String(key);
    // Mails im Papierkorb oder Spam zählen nicht (Gmail zeigt sie im Ordner nicht an)
    const usable = t => t && !tryIt_(() => t.isInTrash() || t.isInSpam());
    if (cache[key]) {
      const t = tryIt_(() => GmailApp.getThreadById(cache[key]));
      if (t) { newCache[key] = cache[key]; return usable(t) ? t : null; }
    }
    let t = key.indexOf('thread:') === 0
      ? tryIt_(() => GmailApp.getThreadById(key.slice(7)))
      : (tryIt_(() => GmailApp.search('rfc822msgid:' + key, 0, 1)[0]) || null);
    // Alte Notlösungs-Kennung (nur in einem Postfach gültig) → auf die echte Mail-Kennung umstellen,
    // damit die anderen im Team die Mail in ihrem eigenen Postfach finden
    if (t && key.indexOf('thread:') === 0) {
      const real = messageKey_(t.getMessages()[0], t.getId());
      if (migrateKey_(key, real)) migrated++;
    }
    if (t) newCache[key] = t.getId();
    return usable(t) ? t : null;
  };

  const wanted = {};          // Labelname → { threadId: thread }
  const inboxWanted = {};     // threadId → thread
  const repairs = [];
  const assignedThreads = {}; // Thread-ID → { thread, inbox, key } – offene, zugewiesene Team-Mails
  open.forEach(r => {
    // Mail aus einem gelöschten Team-Postfach → gehört nicht mehr zur Team-Inbox (kein „Zugewiesen“-Ordner)
    if (r.inbox && !inboxes.some(ib => ib.address === String(r.inbox).toLowerCase())) return;
    const t = findThread(r.key);
    if (!t) return; // Mail liegt nicht in meinem Postfach
    const id = t.getId();
    // Eintrag ohne Postfach, die Mail liegt aber in einem Team-Ordner → Postfach nachtragen
    // (sonst landet sie fälschlich unter „Team/Zugewiesen/…“ statt unter „Team/<Postfach>/…“)
    if (!r.inbox) {
      const names = tryIt_(() => t.getLabels().map(l => l.getName())) || [];
      const ib = inboxes.find(i => names.some(n => isInboxLabelOf_(n, i)));
      if (ib) { r.inbox = ib.address; repairs.push(r); }
    }
    const person = personLabelOf_(r, inboxes, me);
    if (person) (wanted[person] = wanted[person] || {})[id] = t;
    if (r.inbox) assignedThreads[id] = { thread: t, inbox: String(r.inbox), key: String(r.key) };
    if (String(r.assignee).toLowerCase() === me) inboxWanted[id] = t;
  });
  props.setProperty('ti_threads', JSON.stringify(newCache));
  if (migrated) report.migratedKeys = migrated;
  if (repairs.length) tryIt_(() => withLock_(() => {
    const a = readTable_(SHEETS.assign);
    const col = SHEETS.assign.headers.indexOf('inbox') + 1;
    repairs.forEach(r => { const row = a.rows.find(x => x.key === r.key); if (row && !row.inbox) a.sh.getRange(row._row, col).setValue(r.inbox); });
  }));

  // Alle von uns verwalteten Zuweisungs-Labels abgleichen
  const names = {};
  Object.keys(wanted).forEach(n => { names[n] = true; });
  labels.forEach(l => { if (isPersonLabel_(l.name, inboxes)) names[l.name] = true; });
  // Für jedes Mitglied meiner Postfächer gibt es den Personen-Ordner immer (auch leer) –
  // so muss Gmail bei einer Zuweisung keinen neuen Ordner anzeigen, das wäre langsam
  const keep = {};
  // „Meine“ gibt es nicht mehr (eigene Mails liegen im Posteingang) → alte „…/Meine“-Ordner werden unten entfernt;
  // Kollegen-Ordner nur, wenn dort etwas liegt
  // „Team/Mir zugewiesen“ gibt es nicht mehr – steht schon unter den einzelnen Postfächern
  labels.filter(l => l.name === LABEL_ASSIGNED).forEach(l => tryIt_(() => Gmail.Users.Labels.remove('me', l.id)));
  const anyWanted = Object.keys(wanted).some(n => Object.keys(wanted[n]).length);
  if (anyWanted) ensureLabel(LABEL_PARENT);
  // Übergeordnete Ordner anlegen (z. B. „Team/Info“ für „Team/Info/Mark …“)
  Object.keys(wanted).forEach(n => {
    if (!Object.keys(wanted[n]).length) return;
    const parts = n.split('/');
    for (let i = 2; i < parts.length; i++) ensureLabel(parts.slice(0, i).join('/'));
  });

  Object.keys(names).forEach(name => tryIt_(() => { // ein Ordner mit Problem hält die anderen nicht auf
    const want = wanted[name] || {};
    const wantIds = Object.keys(want);
    const isPerson = isPersonLabel_(name, inboxes);
    if (!wantIds.length && isPerson && !keep[name]) { // niemand mehr offen und kein Mitglied mehr → Ordner entfernen
      const l = labels.find(x => x.name === name);
      if (l) tryIt_(() => Gmail.Users.Labels.remove('me', l.id));
      return;
    }
    if (!wantIds.length && !GmailApp.getUserLabelByName(name)) return;
    ensureLabel(name);
    // Gerade erst angelegt? Dann kennt GmailApp den Ordner in diesem Durchlauf manchmal noch nicht →
    // beim nächsten Abgleich (wenige Sekunden später) befüllen
    const gl = GmailApp.getUserLabelByName(name);
    if (!gl) return;
    const current = gl.getThreads(0, 500);
    const have = {};
    current.forEach(t => { have[t.getId()] = true; });
    const toRemove = current.filter(t => !want[t.getId()]);
    const toAdd = wantIds.filter(id => !have[id]).map(id => want[id]);
    for (let i = 0; i < toRemove.length; i += 100) gl.removeFromThreads(toRemove.slice(i, i + 100));
    for (let i = 0; i < toAdd.length; i += 100) gl.addToThreads(toAdd.slice(i, i + 100));
    // Mails, die ein Kollege übernimmt, brauchen meine Aufmerksamkeit nicht → bei mir als gelesen markieren
    if (name.indexOf('/' + COLLEAGUES + '/') > 0) for (let i = 0; i < toAdd.length; i += 100) tryIt_(() => GmailApp.markThreadsRead(toAdd.slice(i, i + 100)));
  }, e => console.warn('Ordner ' + name + ': ' + e.message)));

  // Zahlen für die Ordner links: genau so viele, wie wirklich im Ordner liegen
  report.personCounts = {};
  Object.keys(wanted).forEach(n => { if (isPersonLabel_(n, inboxes)) report.personCounts[n] = Object.keys(wanted[n]).length; });

  // Posteingang: mir zugewiesene Mails hineinlegen, abgegebene/geschlossene wieder herausnehmen
  const inboxed = JSON.parse(props.getProperty('ti_inboxed') || '[]');
  const stillInboxed = [];
  const teamAddrs = teamAddresses_();
  Object.keys(inboxWanted).forEach(id => {
    const t = inboxWanted[id];
    if (inboxed.indexOf(id) >= 0) {
      stillInboxed.push(id);
      // Kunde hat auf eine archivierte, aber noch offene Mail geantwortet → zurück in den Posteingang
      if (lastSync && !t.isInInbox() && t.getLastMessageDate().getTime() > lastSync) {
        const msgs = t.getMessages();
        if (!teamAddrs[emailOf_(realFrom_(msgs[msgs.length - 1]))]) { t.moveToInbox(); t.markUnread(); }
      }
      return;
    }
    if (!t.isInInbox()) {
      t.moveToInbox();
      t.markUnread();
      stillInboxed.push(id);
    }
  });
  inboxed.forEach(id => {
    if (inboxWanted[id]) return;
    const t = tryIt_(() => GmailApp.getThreadById(id));
    if (t && t.isInInbox()) t.moveToArchive();
  });
  props.setProperty('ti_inboxed', JSON.stringify(stillInboxed));

  // Hauptordner „Team/<Postfach>“ = nur offene Mails, die noch NIEMANDEM zugewiesen sind.
  // Zugewiesene stehen im Ordner der Person, geschlossene unter „…/Geschlossen“.
  const myInboxes = inboxes.filter(ib => ib.members.indexOf(me) >= 0);
  const unlabeled = JSON.parse(props.getProperty('ti_unlabeled') || '{}'); // Thread-ID → { inbox, key }
  const nowUnlabeled = {};
  myInboxes.forEach(ib => {
    const label = GmailApp.getUserLabelByName(inboxLabelName_(ib));
    if (!label) return;
    const threads = [];
    Object.keys(assignedThreads).forEach(id => {
      const a = assignedThreads[id];
      if (a.inbox !== ib.address) return;
      threads.push(a.thread);
      nowUnlabeled[id] = { inbox: ib.address, key: a.key };
    });
    for (let i = 0; i < threads.length; i += 100) tryIt_(() => label.removeFromThreads(threads.slice(i, i + 100)));
  });
  // Nicht mehr zugewiesen (Zuweisung aufgehoben) und nicht geschlossen → zurück in den Hauptordner
  const byKey = {};
  readTable_(SHEETS.assign).rows.forEach(r => { byKey[String(r.key)] = r; });
  Object.keys(unlabeled).forEach(id => {
    if (nowUnlabeled[id]) return;
    const u = unlabeled[id];
    const r = byKey[u.key];
    if (r && normStatus_(r.status) === STATUS_CLOSED) return;
    if (r && String(r.assignee || '').trim()) return; // jemand anderem zugewiesen, Mail aber nicht bei mir
    const ib = myInboxes.find(i => i.address === u.inbox);
    const label = ib && GmailApp.getUserLabelByName(inboxLabelName_(ib));
    const t = label && tryIt_(() => GmailApp.getThreadById(id));
    if (t) tryIt_(() => label.addToThread(t));
  });
  props.setProperty('ti_unlabeled', JSON.stringify(nowUnlabeled));

  // Klare Regel bei „Nur im Ordner zeigen“: Team-Mails liegen nur im Posteingang der Person, der sie zugewiesen sind.
  // (Sonst landen z. B. Mails, die Gmail aus dem Spam zurückholt, bei allen im Posteingang.)
  // Ausnahme: Ich stehe selbst direkt als Empfänger in der Mail.
  {
    const myIbs = inboxes.filter(ib => ib.members.indexOf(me) >= 0);
    // Postfach-Ordner (samt „Geschlossen“) und die Kollegen-Ordner
    const watch = labels.filter(l => myIbs.some(ib => isInboxLabelOf_(l.name, ib)) || l.name.indexOf(OLD_COLLEAGUES + '/') === 0);
    const found = {}; // Thread-ID → Ordnername
    watch.forEach(l => {
      const res = tryIt_(() => Gmail.Users.Threads.list('me', { labelIds: [l.id, 'INBOX'], maxResults: 100 }));
      ((res && res.threads) || []).forEach(x => { if (!found[x.id]) found[x.id] = l.name; });
    });
    Object.keys(found).forEach(id => {
      if (inboxWanted[id]) return;
      const a = assignedThreads[id];
      const ib = (a && myIbs.find(i => i.address === a.inbox)) || myIbs.find(i => isInboxLabelOf_(found[id], i));
      if (!ib || !ib.skipInbox) return;
      const t = tryIt_(() => GmailApp.getThreadById(id));
      if (!t) return;
      const direct = t.getMessages().some(m => (String(m.getTo()) + ',' + String(m.getCc())).toLowerCase().indexOf(me) >= 0);
      if (!direct) t.moveToArchive();
    });
  }

  // Leere Sammelordner entfernen: „Team/<Postfach>/Kollegen“ ohne Kollegen, und Reste älterer Varianten
  tryIt_(() => {
    const now = Gmail.Users.Labels.list('me').labels || [];
    const containers = [];
    inboxes.forEach(ib => [COLLEAGUES].concat(OLD_COLLEAGUE_SUBS).forEach(n => containers.push(inboxLabelName_(ib) + '/' + n)));
    containers.push(OLD_COLLEAGUES, OLD_INBOXES);
    containers.forEach(c => {
      const l = now.find(x => x.name === c);
      if (l && !now.some(x => x.name.indexOf(c + '/') === 0)) Gmail.Users.Labels.remove('me', l.id);
    });
  });

  // Alter Sammelordner „Team/Zugewiesen“ ohne Unterordner → weg damit (die Personen stehen jetzt unter dem Postfach)
  const stillByPerson = Object.keys(wanted).some(n => n.indexOf(LABEL_BY_PERSON + '/') === 0 && Object.keys(wanted[n]).length);
  const byPerson = labels.find(l => l.name === LABEL_BY_PERSON);
  if (!stillByPerson && byPerson) tryIt_(() => Gmail.Users.Labels.remove('me', byPerson.id));

  report.assigned = Object.keys(inboxWanted).length;
}

/**
 * Kunde antwortet auf eine ausstehende oder geschlossene Mail → Status automatisch wieder „Neu“.
 * Geprüft werden nur Unterhaltungen der Team-Postfächer, in denen seit dem letzten Abgleich
 * etwas Neues angekommen ist – das hält den Abgleich schnell, egal wie groß das Archiv ist.
 */
/**
 * Automatisierungen aus dem Blatt „Regeln“: Für neu eingegangene Mails der Team-Postfächer,
 * die noch niemand angefasst hat, werden passende Regeln angewendet (zuweisen, Tag, Status).
 * Alle passenden Regeln greifen; bei „Zuweisen an“ und „Status“ gewinnt die erste passende Regel.
 * Läuft im Abgleich jedes Mitglieds – angewendet wird trotzdem nur einmal pro Mail.
 */
function applyRules_(mine, lastSync) {
  const applied = [];
  if (!mine.length) return applied;
  const yes = v => /^(ja|yes|x|1|true|wahr|an)$/i.test(String(v).trim());
  const team = readTeam_();
  const findPerson = v => {
    v = String(v || '').trim().toLowerCase();
    if (!v) return '';
    const t = team.find(m => m.email === v) || team.find(m => m.name.toLowerCase() === v) ||
      team.find(m => m.name.toLowerCase().split(' ')[0] === v);
    return t ? t.email : '';
  };
  const rules = readTable_(SHEETS.rules).rows.filter(r => yes(r['Aktiv'])).map(r => ({
    subject: String(r['Betreff enthält'] || '').trim().toLowerCase(),
    from: String(r['Absender enthält'] || '').trim().toLowerCase(),
    inbox: String(r['Postfach'] || '').trim().toLowerCase(),
    assignee: findPerson(r['Zuweisen an']),
    tag: normalizeTag_(r['Tag']),
    status: String(r['Status'] || '').trim() ? normStatus_(r['Status']) : '',
    label: String(r['Beschreibung'] || r['Betreff enthält'] || 'Regel').trim(),
  })).filter(r => (r.subject || r.from || r.inbox) && (r.assignee || r.tag || r.status));
  if (!rules.length) return applied;

  const since = lastSync ? lastSync - 2 * 60 * 1000 : Date.now() - 10 * 60 * 1000;
  const query = '(' + mine.map(ib => inboxQuery_(ib.address)).join(' OR ') + ') newer_than:2d';
  const threads = GmailApp.search(query, 0, 100).filter(t => t.getLastMessageDate().getTime() > since);
  if (!threads.length) return applied;
  const known = {};
  readTable_(SHEETS.assign).rows.forEach(r => { known[String(r.key)] = true; });

  threads.forEach(t => {
    const msgs = t.getMessages();
    const first = msgs[0];
    if (first.getDate().getTime() <= since) return; // nur wirklich neue Unterhaltungen
    const key = messageKey_(first, t.getId());
    if (known[key]) return;                          // schon bearbeitet → Regeln nicht anwenden
    const subject = String(t.getFirstMessageSubject() || '').toLowerCase();
    const from = String(realFrom_(first)).toLowerCase();
    const headerText = [first.getTo(), first.getCc(), first.getHeader('List-Id')].join(' ').toLowerCase();
    const inbox = matchInbox_(headerText);
    const hits = rules.filter(r =>
      (!r.subject || subject.indexOf(r.subject) >= 0) &&
      (!r.from || from.indexOf(r.from) >= 0) &&
      (!r.inbox || r.inbox === inbox));
    if (!hits.length) return;

    // Regel darf nur an Mitglieder des Postfachs zuweisen (andere haben die Mail gar nicht in ihrem Postfach)
    const ibRule = mine.find(i => i.address === inbox);
    const assignee = ((hits.find(r => r.assignee && (!ibRule || !ibRule.members.length || ibRule.members.indexOf(r.assignee) >= 0)) || {}).assignee) || '';
    const status = (hits.find(r => r.status) || {}).status || STATUS_NEW;
    const tags = [];
    hits.forEach(r => { if (r.tag && tags.every(x => x.toLowerCase() !== r.tag.toLowerCase())) tags.push(ensureTag_(r.tag, SYSTEM_AUTHOR)); });

    let created = false;
    withLock_(() => {
      const table = readTable_(SHEETS.assign);
      if (table.rows.some(r => String(r.key) === key)) return; // jemand anderes war schneller
      const now = new Date();
      const row = {
        key: key, subject: t.getFirstMessageSubject() || '', from: realFrom_(first), inbox: inbox,
        assignee: assignee, status: status, statusAt: status !== STATUS_NEW ? now : '',
        threadIds: '|' + t.getId() + '|', createdAt: now, updatedAt: now, updatedBy: SYSTEM_AUTHOR,
        tags: joinList_(tags),
      };
      table.sh.appendRow(rowValues_(row));
      const parts = [];
      if (assignee) parts.push('zugewiesen an ' + displayName_(assignee));
      if (tags.length) parts.push('Tag ' + tags.map(x => '„' + x + '“').join(', '));
      if (status !== STATUS_NEW) parts.push('Status „' + STATUS_LABEL[status] + '“');
      appendNote_(key, SYSTEM_AUTHOR, 'Regel „' + hits.map(h => h.label).join('“, „') + '“: ' + parts.join(', '), 'system');
      created = true;
    });
    if (created) {
      known[key] = true;
      applied.push(t.getFirstMessageSubject());
    }
  });
  return applied;
}

function reopenOnCustomerReply_(me, mine, lastSync) {
  const reopened = [];
  if (!mine.length) return reopened;
  const since = lastSync ? lastSync - 2 * 60 * 1000 : Date.now() - 24 * 3600 * 1000;
  const query = '(' + mine.map(ib => inboxQuery_(ib.address)).join(' OR ') + ') newer_than:2d';
  const fresh = GmailApp.search(query, 0, 100).filter(t => t.getLastMessageDate().getTime() > since);
  if (!fresh.length) return reopened;

  const doneByKey = {};
  readTable_(SHEETS.assign).rows.forEach(r => { if (normStatus_(r.status) !== STATUS_NEW) doneByKey[String(r.key)] = r; });
  if (!Object.keys(doneByKey).length) return reopened;
  const teamAddrs = teamAddresses_();

  fresh.forEach(t => {
    const msgs = t.getMessages();
    const key = messageKey_(msgs[0], t.getId());
    const row = doneByKey[key];
    if (!row) return;
    if (msgs.length < 2) return;                     // nur die erste Nachricht – das ist keine Antwort
    const last = msgs[msgs.length - 1];
    if (teamAddrs[emailOf_(realFrom_(last))]) return; // Antwort aus dem Team zählt nicht
    const doneAt = row.statusAt instanceof Date ? row.statusAt : (row.updatedAt instanceof Date ? row.updatedAt : null);
    if (doneAt && last.getDate().getTime() <= doneAt.getTime()) return;

    let changed = false;
    withLock_(() => {
      const table = readTable_(SHEETS.assign);
      const live = table.rows.find(r => String(r.key) === key);
      if (!live || normStatus_(live.status) === STATUS_NEW) return; // jemand anderes war schneller
      const was = normStatus_(live.status);
      live.status = STATUS_NEW;
      live.statusAt = new Date();
      live.deletedAt = '';
      live.updatedAt = new Date();
      live.updatedBy = SYSTEM_AUTHOR;
      table.sh.getRange(live._row, 1, 1, SHEETS.assign.headers.length).setValues([rowValues_(live)]);
      appendNote_(key, SYSTEM_AUTHOR, 'Kunde hat geantwortet – Status von „' + STATUS_LABEL[was] + '“ automatisch auf „Neu“ gesetzt', 'system');
      changed = true;
    });
    if (changed) reopened.push(String(row.subject || key));
  });
  return reopened;
}

/**
 * Status-Änderungen (von wem auch immer) seit dem letzten Abgleich im eigenen Postfach umsetzen:
 * - Neu:         als ungelesen markieren, wieder in den Team-Ordner
 * - Ausstehend:  wieder in den Team-Ordner (falls sie geschlossen war)
 * - Geschlossen: aus Posteingang und Team-Ordner nehmen
 */
function applyStatusChanges_(mine, lastSync) {
  if (!lastSync) return 0; // beim allerersten Abgleich nichts nachholen
  // Die neuesten zuerst und höchstens 60 pro Durchgang (der Rest wird über den Abgleich des Hauptordners nachgeholt)
  const changed = readTable_(SHEETS.assign).rows
    .filter(r => r.statusAt instanceof Date && r.statusAt.getTime() >= lastSync)
    .sort((x, y) => y.statusAt.getTime() - x.statusAt.getTime())
    .slice(0, 60);
  let n = 0;
  changed.forEach(r => {
    const key = String(r.key);
    const t = key.indexOf('thread:') === 0
      ? tryIt_(() => GmailApp.getThreadById(key.slice(7)))
      : (GmailApp.search('rfc822msgid:' + key, 0, 1)[0] || null);
    if (!t) return; // liegt nicht in meinem Postfach
    const ib = mine.find(i => i.address === String(r.inbox || ''));
    const teamLabel = ib ? GmailApp.getUserLabelByName(inboxLabelName_(ib)) : null;
    const status = normStatus_(r.status);
    if (status === STATUS_CLOSED && r.deletedAt instanceof Date) {
      if (!t.isInTrash()) t.moveToTrash();                     // im Team gelöscht → bei allen in den Papierkorb
    } else if (status === STATUS_CLOSED) {
      if (t.isInInbox()) t.moveToArchive();
      if (teamLabel) teamLabel.removeFromThread(t);
      if (ib) closedLabel_(ib, true).addToThread(t);           // → Team/<Postfach>/Geschlossen
      t.markRead();                                            // erledigt → bei allen als gelesen
    } else {
      if (t.isInTrash()) t.moveToArchive();                    // war im Team gelöscht → zurückholen
      // Wieder geöffnet: in den Hauptordner nur, wenn niemand zuständig ist (sonst steht sie im Ordner der Person)
      if (teamLabel && !String(r.assignee || '').trim()) teamLabel.addToThread(t);
      const closed = ib ? closedLabel_(ib, false) : null;
      if (closed) closed.removeFromThread(t);
      if (status === STATUS_NEW) t.markUnread();
    }
    n++;
  });
  return n;
}

/**
 * Ordner für „wer hat was offen“: pro Postfach und Person, z. B. „Team/Info/Mark von Fritschen“.
 * Mails ohne Team-Postfach (persönliche Mails, die jemand zugewiesen hat) landen unter „Team/Zugewiesen/<Person>“.
 */
/**
 * Zuweisung sofort in MEINEM Postfach sichtbar machen (ohne auf den Abgleich zu warten):
 * zugewiesen → raus aus dem Hauptordner, rein in den Ordner der Person (bei mir selbst auch in den Posteingang);
 * Zuweisung aufgehoben → zurück in den Hauptordner. Die anderen ziehen per Abgleich in Sekunden nach.
 */
function applyAssignmentNow_(me, threadId, record) {
  const t = GmailApp.getThreadById(String(threadId));
  if (!t) return;
  const inboxes = readInboxes_();
  const ib = inboxes.find(i => i.address === String(record.inbox || ''));
  const teamLabel = ib ? GmailApp.getUserLabelByName(inboxLabelName_(ib)) : null;
  // alte Personen-Ordner dieser Mail entfernen
  t.getLabels().forEach(l => { if (isPersonLabel_(l.getName(), inboxes)) l.removeFromThread(t); });
  if (!record.assignee) {
    if (teamLabel && normStatus_(record.status) !== STATUS_CLOSED) teamLabel.addToThread(t);
    return;
  }
  if (teamLabel) teamLabel.removeFromThread(t);
  const name = personLabelOf_(record, inboxes, me);
  if (name) {
    const parts = name.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const n = parts.slice(0, i).join('/');
      if (!GmailApp.getUserLabelByName(n)) GmailApp.createLabel(n);
    }
    GmailApp.getUserLabelByName(name).addToThread(t);
  }
  if (String(record.assignee).toLowerCase() === me && !t.isInInbox()) {
    t.moveToInbox();
    const props = PropertiesService.getUserProperties();
    const inboxed = JSON.parse(props.getProperty('ti_inboxed') || '[]');
    if (inboxed.indexOf(t.getId()) < 0) inboxed.push(t.getId());
    props.setProperty('ti_inboxed', JSON.stringify(inboxed));
  }
}

/**
 * Löschen = für alle gelöscht: Hat jemand eine Team-Mail in seinen Papierkorb gelegt, wird sie für das Team
 * geschlossen und landet beim Abgleich auch bei allen anderen im Papierkorb (dort 30 Tage wiederherstellbar).
 */
function detectDeletes_(me, mine) {
  if (!mine.length) return 0;
  const props = PropertiesService.getUserProperties();
  const firstRun = !props.getProperty('ti_trashSeen'); // beim ersten Mal nur merken, nichts nachträglich löschen
  const seen = JSON.parse(props.getProperty('ti_trashSeen') || '{}');
  const all = Gmail.Users.Labels.list('me').labels || [];
  const watch = all.filter(l => mine.some(ib => isInboxLabelOf_(l.name, ib)));
  const found = {};
  watch.forEach(l => {
    const res = tryIt_(() => Gmail.Users.Threads.list('me', { labelIds: [l.id], q: 'in:trash newer_than:30d', includeSpamTrash: true, maxResults: 50 }));
    ((res && res.threads) || []).forEach(x => { found[x.id] = l.name; });
  });
  let n = 0;
  const now = Date.now();
  Object.keys(found).forEach(id => {
    if (seen[id]) return;
    seen[id] = now;
    if (firstRun) return;
    const ib = mine.find(i => isInboxLabelOf_(found[id], i));
    const info = tryIt_(() => resolve_(id));
    if (!ib || !info) return;
    const rec = readTable_(SHEETS.assign).rows.find(r => r.key === info.key);
    if (rec && rec.deletedAt instanceof Date && normStatus_(rec.status) === STATUS_CLOSED) return; // schon im Team gelöscht
    update_({ key: info.key, subject: info.subject, from: info.from, inbox: ib.address, threadId: id }, me, row => {
      row.status = STATUS_CLOSED;
      row.statusAt = new Date();
      row.deletedAt = new Date();
    }, () => appendNote_(info.key, me, 'hat die Mail gelöscht', 'system'));
    n++;
  });
  // Merkliste klein halten (30 Tage)
  Object.keys(seen).forEach(id => { if (now - seen[id] > 31 * 24 * 3600 * 1000) delete seen[id]; });
  props.setProperty('ti_trashSeen', JSON.stringify(seen));
  return n;
}

/**
 * Geschlossene Mails dürfen nie im Hauptordner oder Posteingang stehen.
 * Das passiert, wenn auf eine geschlossene Mail noch eine Nachricht eingeht (z. B. eine Antwort aus dem Team):
 * Gmails Filter legt sie dann wieder in den Hauptordner. Hier wird das bei jedem Abgleich korrigiert.
 */
function fixClosedInMain_(mine) {
  const all = Gmail.Users.Labels.list('me').labels || [];
  let n = 0;
  mine.forEach(ib => {
    const main = all.find(l => l.name === inboxLabelName_(ib));
    const closed = all.find(l => l.name === inboxLabelName_(ib) + '/Geschlossen');
    if (!main || !closed) return;
    // Geschlossene Mails sind erledigt → nicht mehr als ungelesen anzeigen
    const unread = tryIt_(() => Gmail.Users.Threads.list('me', { labelIds: [closed.id, 'UNREAD'], maxResults: 100 }));
    ((unread && unread.threads) || []).forEach(t => tryIt_(() => Gmail.Users.Threads.modify({ removeLabelIds: ['UNREAD'] }, 'me', t.id)));
    const res = Gmail.Users.Threads.list('me', { labelIds: [main.id, closed.id], maxResults: 100 });
    const threads = (res && res.threads) || [];
    if (!threads.length) return;
    const status = {};
    readTable_(SHEETS.assign).rows.forEach(r => { status[String(r.key)] = normStatus_(r.status); });
    threads.forEach(t => tryIt_(() => {
      const th = GmailApp.getThreadById(t.id);
      const key = th && messageKey_(th.getMessages()[0], t.id);
      if (key && status[key] && status[key] !== STATUS_CLOSED) {
        Gmail.Users.Threads.modify({ removeLabelIds: [closed.id] }, 'me', t.id); // wieder offen → „Geschlossen“ weg
      } else {
        Gmail.Users.Threads.modify({ removeLabelIds: [main.id, 'INBOX'] }, 'me', t.id); // geschlossen → raus aus dem Hauptordner
      }
      n++;
    }));
  });
  return n;
}

/**
 * Vollständiger Abgleich des Hauptordners „Team/<Postfach>“ mit der Tabelle – unabhängig davon, was vorher passiert ist:
 * Jede Mail im Hauptordner, die laut Tabelle geschlossen, gelöscht oder jemandem zugewiesen ist, wird korrekt einsortiert.
 * (Die Zuordnung Unterhaltung → Mail-Kennung wird zwischengespeichert, damit das schnell bleibt.)
 */
function reconcileMain_(mine) {
  if (!mine.length) return 0;
  const cache = CacheService.getUserCache();
  const keys = JSON.parse(cache.get('ti_tkeys2') || '{}'); // Thread-ID → Mail-Kennung
  const byKey = {};
  readTable_(SHEETS.assign).rows.forEach(r => { byKey[String(r.key)] = r; });
  const all = Gmail.Users.Labels.list('me').labels || [];
  let fresh = 0, n = 0;
  // Kennungen fehlender Unterhaltungen gleichzeitig nachschlagen (bis zu 500 pro Abgleich)
  const prefetch = (ids) => {
    const need = ids.filter(id => !keys[id]).slice(0, 500);
    if (!need.length) return;
    const res = gmailFetchAll_(need.map(id => ({ url: 'threads/' + encodeURIComponent(id) + '?format=metadata&metadataHeaders=Message-ID&metadataHeaders=Message-Id' })));
    need.forEach((id, i) => {
      if (!res[i]) return; // Abfrage fehlgeschlagen → beim nächsten Mal erneut versuchen
      const m = res[i] && res[i].messages && res[i].messages[0];
      const h = m && ((m.payload && m.payload.headers) || []).find(x => String(x.name).toLowerCase() === 'message-id');
      keys[id] = h ? String(h.value).replace(/^\s*</, '').replace(/>\s*$/, '').trim() : ('thread:' + id);
    });
  };
  mine.forEach(ib => {
    const main = all.find(l => l.name === inboxLabelName_(ib));
    if (!main) return;
    let threads = [], pageToken;
    do {
      const res = Gmail.Users.Threads.list('me', { labelIds: [main.id], maxResults: 100, pageToken: pageToken });
      threads = threads.concat((res && res.threads) || []);
      pageToken = res && res.nextPageToken;
    } while (pageToken && threads.length < 500);
    tryIt_(() => prefetch(threads.map(x => x.id)));
    const mods = [];
    let closedId;
    threads.forEach(x => {
      let key = keys[x.id];
      if (!key) {
        if (fresh >= 60) return; // pro Abgleich höchstens 60 neue nachschlagen, der Rest beim nächsten Mal
        const t = tryIt_(() => GmailApp.getThreadById(x.id));
        if (!t) return;
        key = messageKey_(t.getMessages()[0], x.id);
        keys[x.id] = key;
        fresh++;
      }
      const r = byKey[key];
      if (!r) return; // noch nie angefasst → gehört in den Hauptordner
      const st = normStatus_(r.status);
      if (st === STATUS_CLOSED && r.deletedAt instanceof Date) {
        mods.push({ url: 'threads/' + encodeURIComponent(x.id) + '/trash', method: 'post' });
      } else if (st === STATUS_CLOSED) {
        if (closedId === undefined) {
          const c = closedLabel_(ib, true);
          const l = c && (Gmail.Users.Labels.list('me').labels || []).find(z => z.name === c.getName());
          closedId = l ? l.id : null;
        }
        mods.push({ url: 'threads/' + encodeURIComponent(x.id) + '/modify', method: 'post',
          payload: { removeLabelIds: [main.id, 'INBOX', 'UNREAD'], addLabelIds: closedId ? [closedId] : [] } });
      } else if (String(r.assignee || '').trim()) {
        mods.push({ url: 'threads/' + encodeURIComponent(x.id) + '/modify', method: 'post', payload: { removeLabelIds: [main.id] } }); // steht im Ordner der Person
      }
    });
    if (mods.length) { gmailFetchAll_(mods); n += mods.length; }
  });
  // Gegenrichtung: unter „Geschlossen“ darf nichts liegen, was laut Tabelle wieder offen ist
  mine.forEach(ib => {
    const main = all.find(l => l.name === inboxLabelName_(ib));
    const closed = all.find(l => l.name === inboxLabelName_(ib) + '/Geschlossen');
    if (!closed) return;
    const res = tryIt_(() => Gmail.Users.Threads.list('me', { labelIds: [closed.id], maxResults: 100 }));
    tryIt_(() => prefetch(((res && res.threads) || []).map(x => x.id)));
    ((res && res.threads) || []).forEach(x => {
      let key = keys[x.id];
      if (!key) {
        if (fresh >= 60) return;
        const t = tryIt_(() => GmailApp.getThreadById(x.id));
        if (!t) return;
        key = messageKey_(t.getMessages()[0], x.id);
        keys[x.id] = key;
        fresh++;
      }
      const r = byKey[key];
      if (!r || normStatus_(r.status) === STATUS_CLOSED) return;
      const add = (!String(r.assignee || '').trim() && main) ? [main.id] : [];
      tryIt_(() => { Gmail.Users.Threads.modify({ removeLabelIds: [closed.id], addLabelIds: add }, 'me', x.id); n++; });
    });
  });
  // Zwischenspeicher klein halten
  const ids = Object.keys(keys);
  if (ids.length > 3000) ids.slice(0, ids.length - 3000).forEach(id => delete keys[id]);
  tryIt_(() => cache.put('ti_tkeys2', JSON.stringify(keys), 21600));
  return n;
}

/**
 * Mehrere Mails auf einmal zuweisen / Status setzen / als Spam melden – in EINEM Schreibvorgang
 * (statt Mail für Mail), danach im eigenen Postfach umsortieren. Deutlich schneller als einzeln.
 */
function bulk_(req, me) {
  const inboxes = readInboxes_();
  const assignee = (req.assignee === undefined || req.assignee === null) ? null : String(req.assignee).trim().toLowerCase();
  const status = req.status ? normStatus_(req.status) : null;
  if (assignee && !readTeam_().some(t => t.email === assignee)) throw new Error(assignee + ' gehört nicht zum Team.');

  // 1. Mails nachschlagen – alle gleichzeitig über die Gmail-Schnittstelle (statt eine nach der anderen)
  const ids = (req.threadIds || []).slice(0, 100).map(String);
  const metas = gmailFetchAll_(ids.map(id => ({
    url: 'threads/' + encodeURIComponent(id) + '?format=metadata' +
      ['Message-ID', 'Message-Id', 'To', 'Cc', 'List-Id', 'From', 'Subject', 'Reply-To', 'X-Original-From', 'X-Original-Sender']
        .map(h => '&metadataHeaders=' + encodeURIComponent(h)).join(''),
  })));
  const all = Gmail.Users.Labels.list('me').labels || [];
  const labelName = {};
  all.forEach(l => { labelName[l.id] = l.name; });
  const items = [];
  ids.forEach((id, i) => {
    const th = metas[i];
    const first = th && th.messages && th.messages[0];
    if (!first) return;
    const h = {};
    ((first.payload && first.payload.headers) || []).forEach(x => { const k = String(x.name).toLowerCase(); if (!(k in h)) h[k] = String(x.value); });
    const msgLike = { getFrom: () => h['from'] || '', getHeader: n => h[String(n).toLowerCase()] || '' };
    let inbox = matchInbox_([h['to'], h['cc'], h['list-id']].join(' ').toLowerCase());
    if (!inbox) {
      const names = [];
      th.messages.forEach(m => (m.labelIds || []).forEach(l => { if (labelName[l]) names.push(labelName[l]); }));
      const ib = inboxes.find(x => names.some(n => isInboxLabelOf_(n, x)));
      if (ib) inbox = ib.address;
    }
    if (!inbox) return; // persönliche Mail → geht das Team nichts an
    const ib = inboxes.find(x => x.address === inbox);
    if (assignee && ib && ib.members.length && ib.members.indexOf(assignee) < 0) return; // nicht im Postfach
    const mid = String(h['message-id'] || '').replace(/^\s*</, '').replace(/>\s*$/, '').trim();
    items.push({ id: id, ib: ib, key: mid || ('thread:' + id), subject: h['subject'] || '', from: realFrom_(msgLike), inbox: inbox });
  });

  // 2. Tabelle einmal lesen, alles ändern, einmal schreiben
  const records = [];
  withLock_(() => {
    const table = readTable_(SHEETS.assign);
    const byKey = {};
    table.rows.forEach(r => { byKey[String(r.key)] = r; });
    const now = new Date();
    const newRows = [];
    const notes = [];
    items.forEach(it => {
      let row = byKey[it.key];
      const isNew = !row;
      if (isNew) row = { key: it.key, subject: it.subject, from: it.from, assignee: '', status: STATUS_NEW, threadIds: '', createdAt: now, inbox: it.inbox };
      const before = { assignee: String(row.assignee || '').toLowerCase(), status: normStatus_(row.status) };
      if (req.spam) {
        row.status = STATUS_CLOSED; row.statusAt = now; row.deletedAt = now;
        notes.push([safe_(it.key), me, now, 'hat die Mail als Spam gemeldet', 'system']);
      }
      if (assignee !== null && assignee !== before.assignee) {
        row.assignee = assignee;
        if (before.status === STATUS_CLOSED && !status) { row.status = STATUS_NEW; row.statusAt = now; row.deletedAt = ''; }
        notes.push([safe_(it.key), me, now, !assignee ? 'hat die Zuweisung aufgehoben – die Mail liegt wieder im Team-Postfach'
          : assignee === me ? 'hat die Mail übernommen' : 'hat die Mail zugewiesen an ' + displayName_(assignee), 'system']);
      }
      if (status && status !== normStatus_(row.status)) {
        row.status = status; row.statusAt = now;
        if (status !== STATUS_CLOSED) row.deletedAt = '';
        notes.push([safe_(it.key), me, now, 'hat den Status auf „' + STATUS_LABEL[status] + '“ gesetzt', 'system']);
      }
      addThreadId_(row, it.id);
      if (!row.inbox) row.inbox = it.inbox;
      row.updatedAt = now;
      row.updatedBy = me;
      if (isNew) { newRows.push(rowValues_(row)); byKey[it.key] = row; }
      else table.sh.getRange(row._row, 1, 1, SHEETS.assign.headers.length).setValues([rowValues_(row)]);
      it.row = row;
      records.push(toRecord_(row, null));
    });
    if (newRows.length) table.sh.getRange(table.sh.getLastRow() + 1, 1, newRows.length, newRows[0].length).setValues(newRows);
    if (notes.length) {
      const ns = sheet_(SHEETS.notes);
      ns.getRange(ns.getLastRow() + 1, 1, notes.length, notes[0].length).setValues(notes);
    }
  });

  // 3. Im eigenen Postfach sofort umsortieren – wieder alle gleichzeitig (die anderen ziehen per Abgleich nach)
  let labels = Gmail.Users.Labels.list('me').labels || [];
  const idOf = (name, create) => {
    let l = labels.find(x => x.name === name);
    if (!l && create) {
      const parts = name.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const n = parts.slice(0, i).join('/');
        if (!labels.some(x => x.name === n)) {
          const c = tryIt_(() => Gmail.Users.Labels.create({ name: n, labelListVisibility: 'labelShow', messageListVisibility: 'show' }, 'me'));
          if (c) labels.push(c);
        }
      }
      l = labels.find(x => x.name === name);
    }
    return l ? l.id : null;
  };
  const mods = [];
  items.forEach(it => {
    if (!it.row || !it.ib) return;
    const base = inboxLabelName_(it.ib);
    const mainId = idOf(base, false);
    // alle Personen-Ordner dieses Postfachs (Meine, Kollegen/…) – werden neu gesetzt
    const personIds = labels.filter(l => l.name === base + '/Meine' || [COLLEAGUES].concat(OLD_COLLEAGUE_SUBS).some(n => l.name.indexOf(base + '/' + n + '/') === 0)).map(l => l.id);
    const add = [], remove = [];
    const st = normStatus_(it.row.status);
    const who = String(it.row.assignee || '').toLowerCase();
    if (req.spam) return; // liegt beim Melden schon im Spam
    if (st === STATUS_CLOSED) {
      const closedId = idOf(base + '/Geschlossen', true);
      if (closedId) add.push(closedId);
      if (mainId) remove.push(mainId);
      remove.push('INBOX', 'UNREAD');
      remove.push.apply(remove, personIds);
    } else {
      const closedId = idOf(base + '/Geschlossen', false);
      if (closedId) remove.push(closedId);
      remove.push.apply(remove, personIds);
      if (!who) { if (mainId) add.push(mainId); }
      else {
        if (mainId) remove.push(mainId);
        const pl = personLabelOf_({ assignee: who, inbox: it.inbox }, inboxes, me);
        const pid = pl && idOf(pl, true);
        if (pid) add.push(pid);
        if (who === me) add.push('INBOX');
        else remove.push('UNREAD'); // übernimmt ein Kollege → bei mir als gelesen
      }
    }
    const rm = remove.filter(x => add.indexOf(x) < 0);
    mods.push({ url: 'threads/' + encodeURIComponent(it.id) + '/modify', method: 'post', payload: { addLabelIds: add, removeLabelIds: rm } });
  });
  gmailFetchAll_(mods);
  // selbst übernommene Mails merken (werden beim Abgeben wieder aus dem Posteingang genommen)
  if (assignee === me) tryIt_(() => {
    const props = PropertiesService.getUserProperties();
    const inboxed = JSON.parse(props.getProperty('ti_inboxed') || '[]');
    items.forEach(it => { if (inboxed.indexOf(it.id) < 0) inboxed.push(it.id); });
    props.setProperty('ti_inboxed', JSON.stringify(inboxed));
  });
  return { records: records, skipped: ids.length - items.length };
}

/** Viele Gmail-Anfragen gleichzeitig senden (statt nacheinander). Antwort je Anfrage als Objekt, bei Fehler null. */
function gmailFetchAll_(reqs) {
  if (!reqs.length) return [];
  const token = ScriptApp.getOAuthToken();
  const out = new Array(reqs.length).fill(null);
  const build = r => ({
    url: 'https://gmail.googleapis.com/gmail/v1/users/me/' + r.url,
    method: r.method || 'get',
    contentType: 'application/json',
    payload: r.payload ? JSON.stringify(r.payload) : undefined,
    headers: { Authorization: 'Bearer ' + token },
    muteHttpExceptions: true,
  });
  // Gmail erlaubt nur wenige gleichzeitige Anfragen pro Person → Pakete zu 8, bei Überlast kurz warten und wiederholen
  let todo = reqs.map((r, i) => i);
  for (let attempt = 0; attempt < 4 && todo.length; attempt++) {
    if (attempt) Utilities.sleep(800 * attempt);
    const retry = [];
    for (let i = 0; i < todo.length; i += 8) {
      const idx = todo.slice(i, i + 8);
      const res = UrlFetchApp.fetchAll(idx.map(k => build(reqs[k])));
      res.forEach((x, j) => {
        const code = x.getResponseCode();
        if (code < 300) out[idx[j]] = tryIt_(() => JSON.parse(x.getContentText() || '{}')) || {};
        else if (code === 429 || code === 403 || code >= 500) retry.push(idx[j]);
      });
    }
    todo = retry;
  }
  return out;
}

/** Gmail-Aufruf mit Wiederholung, falls Gmail kurz „zu viele Anfragen“ meldet. */
function gmailRetry_(fn) {
  for (let i = 0; i < 4; i++) {
    try { return fn(); } catch (e) {
      if (!/concurrent|rate limit|too many|limit überschritten|quota/i.test(String(e && e.message)) || i === 3) throw e;
      Utilities.sleep(700 * (i + 1));
    }
  }
}

/** Status sofort in MEINEM Postfach umsetzen: Geschlossen → raus aus Posteingang/Ordnern, rein in „Geschlossen“. */
function applyStatusNow_(me, threadId, record) {
  const t = GmailApp.getThreadById(String(threadId));
  if (!t) return;
  const inboxes = readInboxes_();
  const ib = inboxes.find(i => i.address === String(record.inbox || ''));
  const teamLabel = ib ? GmailApp.getUserLabelByName(inboxLabelName_(ib)) : null;
  if (normStatus_(record.status) === STATUS_CLOSED) {
    if (t.isInInbox()) t.moveToArchive();
    if (teamLabel) teamLabel.removeFromThread(t);
    t.getLabels().forEach(l => { if (isPersonLabel_(l.getName(), inboxes)) l.removeFromThread(t); });
    if (ib) closedLabel_(ib, true).addToThread(t);
    t.markRead();
  } else if (ib) {
    const closed = closedLabel_(ib, false);
    if (closed) closed.removeFromThread(t);
    if (!record.assignee && teamLabel) teamLabel.addToThread(t);
    const pl = record.assignee && personLabelOf_(record, inboxes, me);
    if (pl) { const p = GmailApp.getUserLabelByName(pl); if (p) p.addToThread(t); }
  }
}

/** Anzahl Mails im Ordner „Team/<Postfach>“ (offene; geschlossene liegen unter „…/Geschlossen“). */
function addInboxCounts_(mine, report) {
  report.personCounts = report.personCounts || {};
  const all = tryIt_(() => gmailRetry_(() => Gmail.Users.Labels.list('me').labels)) || [];
  mine.forEach(ib => {
    const name = inboxLabelName_(ib);
    const l = all.find(x => x.name === name);
    let n = null;
    if (l) {
      const full = tryIt_(() => gmailRetry_(() => Gmail.Users.Labels.get('me', l.id)));
      if (full && full.threadsTotal != null) n = Number(full.threadsTotal) || 0;
    }
    // Ersatzweg, falls Gmail die Zahl gerade nicht liefert: Mails mit genau diesem Ordner zählen
    if (n === null) {
      const lab = tryIt_(() => GmailApp.getUserLabelByName(name));
      if (lab) n = tryIt_(() => lab.getThreads(0, 500).length);
    }
    if (n !== null && n !== undefined) report.personCounts[name] = n;
  });
}

/**
 * Ordner für eine zugewiesene Mail – aus Sicht von „me“:
 * „Team/<Postfach>/Aufgabe im Team/<Name>“ (eigene: kein Ordner, nur Posteingang) (persönliche Mails: „Team/Zugewiesen/<Name>“).
 */
function personLabelOf_(record, inboxes, me) {
  const who = String(record.assignee || '').toLowerCase();
  const ib = inboxes.find(i => i.address === String(record.inbox || ''));
  if (!ib) return LABEL_BY_PERSON + '/' + labelNameOf_(who);
  // Eigene Mails brauchen keinen Ordner – sie liegen ohnehin im eigenen Posteingang
  if (who === String(me || '').toLowerCase()) return '';
  return inboxLabelName_(ib) + '/' + COLLEAGUES + '/' + labelNameOf_(who);
}

function isPersonLabel_(name, inboxes) {
  const parts = name.split('/');
  if (parts[0] !== LABEL_PARENT) return false;
  const isIb = n => inboxes.some(ib => ib.name === n);
  if (parts.length === 3 && isIb(parts[1]) && parts[2] === 'Meine') return true;
  if (parts.length === 4 && isIb(parts[1]) && (parts[2] === COLLEAGUES || OLD_COLLEAGUE_SUBS.indexOf(parts[2]) >= 0)) return true;
  if (name.indexOf(LABEL_BY_PERSON + '/') === 0) return true;
  // ältere Varianten
  if (name === OLD_MINE || name.indexOf(OLD_COLLEAGUES + '/') === 0) return true;
  return parts.length === 3 && isIb(parts[1]) && ['Geschlossen', 'Meine', COLLEAGUES].concat(OLD_COLLEAGUE_SUBS).indexOf(parts[2]) < 0;
}

/** Ordner eines Team-Postfachs: „Team/Postfächer/<Name>“ (früher „Team/<Name>“). */
function inboxLabelName_(ib) { return LABEL_PARENT + '/' + ib.name; }
function legacyInboxLabelName_(ib) { return OLD_INBOXES + '/' + ib.name; }
/** Gehört dieser Ordnername (neu oder alt, auch Unterordner) zu diesem Postfach? */
function isInboxLabelOf_(name, ib) {
  return [inboxLabelName_(ib), legacyInboxLabelName_(ib)].some(b => name === b || name.indexOf(b + '/') === 0);
}

/** Unterordner „Geschlossen“ eines Team-Postfachs (wird bei Bedarf angelegt). */
function closedLabel_(ib, create) {
  const name = inboxLabelName_(ib) + '/Geschlossen';
  const l = GmailApp.getUserLabelByName(name);
  if (l || !create) return l;
  return GmailApp.createLabel(name);
}

/** Lücke 2: Wer sieht sich die Mail gerade an, wer antwortet gerade? (geteilt über den Script-Cache) */
function presence_(me, req) {
  const key = String(req.key || '');
  if (!key) return [];
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, key)
    .map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
  const ck = 'presence:' + digest;
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  const locked = lock.tryLock(2000);
  try {
    const map = JSON.parse(cache.get(ck) || '{}');
    const now = Date.now();
    if (req.state === 'gone') delete map[me];
    else map[me] = { s: req.state === 'replying' ? 'replying' : 'viewing', t: now, since: (map[me] && map[me].s === req.state && map[me].since) || now };
    Object.keys(map).forEach(e => { if (now - map[e].t > PRESENCE_TTL_MS) delete map[e]; });
    cache.put(ck, JSON.stringify(map), 300);
    return Object.keys(map).filter(e => e !== me).map(e => ({ email: e, state: map[e].s, since: map[e].since }));
  } finally {
    if (locked) lock.releaseLock();
  }
}

function messageKey_(msg, threadId) {
  let id = String(tryIt_(() => msg.getHeader('Message-ID')) || tryIt_(() => msg.getHeader('Message-Id')) || '');
  if (!id) {
    // Kopfzeile in jeder Schreibweise (Message-ID / Message-Id / message-id) über die Gmail-Schnittstelle lesen
    const meta = tryIt_(() => Gmail.Users.Messages.get('me', msg.getId(), { format: 'metadata', metadataHeaders: ['Message-ID', 'Message-Id'] }));
    const h = meta && meta.payload && (meta.payload.headers || []).find(x => String(x.name).toLowerCase() === 'message-id');
    id = h ? String(h.value) : '';
  }
  id = id.replace(/^\s*</, '').replace(/>\s*$/, '').trim();
  return id || ('thread:' + threadId);
}

/** Alte Einträge mit Notlösungs-Kennung („thread:…“) auf die echte, für alle gleiche Mail-Kennung umstellen. */
function migrateKey_(oldKey, newKey) {
  if (!newKey || oldKey === newKey || newKey.indexOf('thread:') === 0) return false;
  let done = false;
  withLock_(() => {
    const a = readTable_(SHEETS.assign);
    const row = a.rows.find(r => r.key === oldKey);
    if (!row || a.rows.some(r => r.key === newKey)) return;
    a.sh.getRange(row._row, 1).setValue(newKey);
    const n = readTable_(SHEETS.notes);
    n.rows.filter(r => r.key === oldKey).forEach(r => n.sh.getRange(r._row, 1).setValue(newKey));
    done = true;
  });
  return done;
}

/**
 * Echter Absender einer Nachricht. Bei Mails über eine Google-Gruppe schreibt Google den Absender
 * oft um („Max Kunde über emoose.de <info@emoose.de>“) und legt den echten in eigene Kopfzeilen.
 */
function realFrom_(msg) {
  const from = String(msg.getFrom() || '');
  const header = (h) => String(tryIt_(() => msg.getHeader(h)) || '').trim();
  const original = header('X-Original-From');
  if (original) return original;
  if (/\s(via|über)\s/i.test(from) || teamAddresses_()[emailOf_(from)]) {
    const replyTo = header('Reply-To');
    if (replyTo && !teamAddresses_()[emailOf_(replyTo)]) {
      const name = (from.match(/^\s*"?'?([^'"<]+?)'?"?\s+(via|über)\s/i) || [])[1];
      return name && replyTo.indexOf('<') < 0 ? name + ' <' + replyTo + '>' : replyTo;
    }
    const sender = header('X-Original-Sender');
    if (sender && !teamAddresses_()[emailOf_(sender)]) {
      const name = (from.match(/^\s*"?'?([^'"<]+?)'?"?\s+(via|über)\s/i) || [])[1];
      return name ? name + ' <' + sender + '>' : sender;
    }
  }
  return from;
}

function emailOf_(from) {
  const m = String(from || '').match(/<([^>]+)>/);
  return (m ? m[1] : String(from || '')).trim().toLowerCase();
}

/** Alle Adressen, deren Mails als „aus dem Team“ gelten: Mitarbeiter und Team-Postfächer. */
let teamAddrCache_ = null; // pro Ausführung nur einmal lesen
function teamAddresses_() {
  if (teamAddrCache_) return teamAddrCache_;
  const set = {};
  readTeam_().forEach(t => { set[t.email] = true; });
  readInboxes_().forEach(ib => { set[ib.address] = true; });
  teamAddrCache_ = set;
  return set;
}

/** Merkt sich, dass die Person die Erweiterung benutzt (für die Willkommens-Mail). */
function touchLastSeen_(me) {
  const t = readTable_(SHEETS.team);
  const row = t.rows.find(r => String(r.email).toLowerCase() === me);
  const last = row && row.lastSeen instanceof Date ? row.lastSeen.getTime() : 0;
  if (row && Date.now() - last > 3600 * 1000) {
    t.sh.getRange(row._row, SHEETS.team.headers.indexOf('lastSeen') + 1).setValue(new Date());
  }
}

/**
 * Ist "Senden als <Team-Adresse>" eingerichtet? Falls nicht: liegt schon eine Bestätigungs-Mail
 * von Google für diese Person bereit? Dann geben wir den Bestätigungslink an die Erweiterung.
 */
function sendAsStatus_(me, mine) {
  if (!mine.length) return [];
  const aliases = tryIt_(() => Gmail.Users.Settings.SendAs.list('me').sendAs) || [];
  let confirmations = null;
  return mine.map(ib => {
    const a = aliases.find(x => String(x.sendAsEmail).toLowerCase() === ib.address);
    // eingerichtet = in „Senden als“ vorhanden und nicht mehr „wartet auf Bestätigung“
    const ok = !!a && (a.isPrimary || String(a.verificationStatus || 'accepted').toLowerCase() !== 'pending');
    const out = { address: ib.address, name: ib.name, ok: ok, pending: !!a && !ok, link: '', code: '' };
    if (ok) return out;
    if (confirmations === null) {
      confirmations = tryIt_(() => GmailApp.search('from:(forwarding-noreply@google.com) newer_than:7d', 0, 20)) || [];
    }
    for (const t of confirmations) {
      const body = tryIt_(() => t.getMessages().slice(-1)[0].getPlainBody()) || '';
      const lower = body.toLowerCase();
      // Die Mail geht an die ganze Gruppe – nur die eigene Anfrage verwenden
      if (lower.indexOf(ib.address) < 0 || lower.indexOf(me) < 0) continue;
      const link = body.match(/https:\/\/[^\s<>"]*\/vf-[^\s<>"]*/) || body.match(/https:\/\/mail[^\s<>"]*google\.com\/[^\s<>"]*(?:verif|confirm)[^\s<>"]*/i);
      const code = body.match(/\b\d{9}\b/);
      out.link = link ? link[0] : '';
      out.code = code ? code[0] : '';
      out.pending = true;
      break;
    }
    return out;
  });
}

// ---------------------------------------------------------------- Willkommens-Mail

function config_() {
  return { extensionUrl: PropertiesService.getScriptProperties().getProperty('extensionUrl') || '', labelNames: labelNames_(), rootLabel: rootLabel_() };
}

/** Kurznamen für die Gmail-Ordner (z. B. „Mark“ statt „Mark von Fritschen“), vom Admin in den Optionen festgelegt. */
let labelNamesCache_ = null;
function labelNames_() {
  if (!labelNamesCache_) labelNamesCache_ = tryIt_(() => JSON.parse(PropertiesService.getScriptProperties().getProperty('labelNames') || '{}')) || {};
  return labelNamesCache_;
}
function labelNameOf_(email) {
  email = String(email || '').toLowerCase();
  return (labelNames_()[email] || displayName_(email)).replace(/[\/\\]/g, '-');
}

function sendWelcome_(to, ib, me, webAppUrl) {
  const row = readTable_(SHEETS.team).rows.find(r => String(r.email).toLowerCase() === to);
  const name = (row && row.name) ? String(row.name).split(' ')[0] : '';
  const isSetUp = !!(row && row.lastSeen);
  const ext = config_().extensionUrl;
  const folder = inboxLabelName_(ib);

  const lines = [];
  lines.push('Hallo' + (name ? ' ' + name : '') + ',', '');
  lines.push(displayName_(me) + ' hat dir Zugriff auf das Team-Postfach „' + ib.name + '“ (' + ib.address + ') gegeben.', '');

  if (!isSetUp) {
    lines.push('SO GEHT\'S LOS (einmalig, 1 Minute):', '');
    lines.push('1. Öffne Gmail in Chrome.' + (ext
      ? ' Falls dort unten rechts noch nichts von „Team-Inbox“ steht, installiere zuerst die Erweiterung: ' + ext
      : ' Wichtig: Dafür muss die Chrome-Erweiterung „Team-Inbox für Gmail“ installiert sein. Falls du sie noch nicht hast, bekommst du sie von ' + displayName_(me) + '.'));
    lines.push('2. Unten rechts erscheint „Team-Inbox aktivieren“. Klicke darauf und dann bei Google auf „Zulassen“.');
    lines.push('3. Fertig! Das Fenster schließt sich von selbst.', '');
  }

  lines.push('Links in Gmail erscheint danach der Ordner „' + folder + '“ mit allen offenen Mails an ' + ib.address + ', die noch niemand übernommen hat.');
  lines.push('Was dir zugewiesen ist, liegt in deinem Posteingang, was Kollegen offen haben unter „<Postfach>/Aufgabe im Team“.');
  lines.push('Mails, die dir zugewiesen werden, landen außerdem in deinem Posteingang.', '');
  lines.push('Damit deine Antworten an Kunden von ' + ib.address + ' kommen, zeigt dir die Team-Inbox in Gmail einen kurzen Hinweis zum Einrichten – einfach den Schritten dort folgen.', '');

  lines.push('SO ARBEITEN WIR DAMIT', '');
  lines.push('- Rechts neben jeder Mail siehst du die Team-Inbox-Leiste (auf- und zuklappbar).');
  lines.push('- „Zugewiesen an“: Mail an dich, an jemand anderen oder an niemanden geben – beim Weitergeben kurz dazuschreiben, warum.');
  lines.push('- Status setzen: „Neu“ (noch nicht bearbeitet), „Ausstehend“ (wir warten auf eine Info) oder „Geschlossen“ (fertig – verschwindet aus dem Posteingang).');
  lines.push('- Tags setzen und interne Notizen schreiben (sieht nur das Team).', '');
  lines.push('Viele Grüße', displayName_(me));

  MailApp.sendEmail({
    to: to,
    subject: 'Du hast jetzt Zugriff auf das Team-Postfach „' + ib.name + '“',
    name: displayName_(me) + ' (Team-Inbox)',
    body: lines.join('\n'),
  });
}

/**
 * Mails an ein Team-Postfach dürfen nie im Spam landen: Die Google-Gruppe hat sie schon geprüft und an alle verteilt –
 * nur Gmail stuft sie bei einzelnen Personen manchmal als Spam ein. Solche Mails holen wir zurück und sortieren sie ein.
 */
function rescueFromSpam_(mine) {
  let n = 0;
  mine.forEach(ib => {
    const res = Gmail.Users.Threads.list('me', { q: 'in:spam (' + inboxQuery_(ib.address) + ') newer_than:30d', maxResults: 50 });
    const threads = (res && res.threads) || [];
    if (!threads.length) return;
    const label = GmailApp.getUserLabelByName(inboxLabelName_(ib));
    const labelId = label && (Gmail.Users.Labels.list('me').labels || []).find(l => l.name === label.getName());
    const gone = {};
    readTable_(SHEETS.assign).rows.forEach(r => { if (r.deletedAt instanceof Date) gone[String(r.key)] = true; });
    threads.forEach(t => {
      // Hat jemand im Team die Mail gelöscht oder als Spam gemeldet, bleibt sie im Spam
      const th = tryIt_(() => GmailApp.getThreadById(t.id));
      const key = th && messageKey_(th.getMessages()[0], t.id);
      if (key && gone[key]) return;
      const add = labelId ? [labelId.id] : [];
      if (!ib.skipInbox) add.push('INBOX');
      tryIt_(() => { Gmail.Users.Threads.modify({ removeLabelIds: ['SPAM'], addLabelIds: add }, 'me', t.id); n++; });
    });
  });
  return n;
}

function inboxQuery_(address) {
  return 'list:(' + address + ') OR to:(' + address + ') OR cc:(' + address + ')';
}

// ---------------------------------------------------------------- Admin: Team-Postfächer

function isAdmin_(me) {
  const cache = CacheService.getUserCache();
  const hit = cache.get('isAdmin');
  if (hit) return hit === '1';
  let admin = false;
  try { admin = !!AdminDirectory.Users.get(me, { fields: 'isAdmin' }).isAdmin; } catch (e) { admin = false; }
  cache.put('isAdmin', admin ? '1' : '0', 600);
  return admin;
}

function requireAdmin_(me) {
  if (!isAdmin_(me)) throw new Error('Das dürfen nur Workspace-Administratoren.');
}

/** Lädt alle Nutzer der Domain (= Team) und den aktuellen Stand der Postfächer. */
function adminLoad_() {
  const team = [];
  let pageToken;
  do {
    const res = AdminDirectory.Users.list({ customer: 'my_customer', maxResults: 200, orderBy: 'email', pageToken: pageToken });
    (res.users || []).forEach(u => {
      if (!u.suspended && !u.archived) team.push({ email: u.primaryEmail.toLowerCase(), name: (u.name && u.name.fullName) || '' });
    });
    pageToken = res.nextPageToken;
  } while (pageToken);

  // Team-Blatt aktualisieren, damit alle (auch Nicht-Admins) die Liste sehen
  withLock_(() => {
    const sh = sheet_(SHEETS.team);
    const old = {};
    readTable_(SHEETS.team).rows.forEach(r => { old[String(r.email).toLowerCase()] = r; });
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 3).clearContent();
    if (team.length) {
      sh.getRange(2, 1, team.length, 3).setValues(team.map(t => {
        const o = old[t.email] || {};
        return [t.email, safe_(o.name || t.name), o.lastSeen || ''];
      }));
    }
  });

  const teamEmails = team.map(t => t.email);
  const warnings = [];
  shareSheetWithTeam_(teamEmails, warnings);
  const inboxes = readInboxes_().map(ib => {
    const kind = addressKind_(ib.address);
    let members = ib.members;
    let others = [];
    if (kind.type === 'group') {
      const live = groupMembers_(ib.address);
      members = live.filter(m => teamEmails.indexOf(m) >= 0);
      others = live.filter(m => teamEmails.indexOf(m) < 0);
    }
    return { address: ib.address, name: ib.name, skipInbox: ib.skipInbox, color: ib.color, members: members, otherMembers: others, kind: kind };
  });

  const seen = {};
  readTable_(SHEETS.team).rows.forEach(r => { if (r.lastSeen) seen[String(r.email).toLowerCase()] = true; });
  return {
    team: readTeam_().map(t => Object.assign(t, { setUp: !!seen[t.email] })),
    inboxes: inboxes,
    domain: Session.getActiveUser().getEmail().split('@')[1],
    config: config_(),
    sheetWarnings: warnings,
  };
}

function adminSaveInbox_(req, me) {
  const address = String(req.address || '').trim().toLowerCase();
  const name = String(req.name || '').trim().replace(/[\/\\]/g, '-');
  const domain = me.split('@')[1];
  if (!/^[^@\s]+@[^@\s]+$/.test(address)) throw new Error('Bitte eine gültige E-Mail-Adresse eingeben.');
  if (address.split('@')[1] !== domain) throw new Error('Die Adresse muss auf @' + domain + ' enden.');
  if (!name) throw new Error('Bitte einen Namen für den Ordner eingeben.');

  const team = readTeam_().map(t => t.email);
  const wanted = (req.members || []).map(m => String(m).toLowerCase()).filter(m => team.indexOf(m) >= 0);
  const warnings = [];

  let kind = addressKind_(address);
  if (kind.type === 'user') {
    throw new Error(address + ' ist ein eigenes Benutzerkonto. Siehe Anleitung, Abschnitt „info@ ist ein Benutzerkonto“.');
  }
  if (kind.type === 'alias') {
    // Wie bei Hiver: Die Adresse hängt heute als Zusatzadresse an einem Konto.
    // Erst nachfragen, dann auf Knopfdruck automatisch umstellen.
    if (!req.convertAlias) {
      return { needsConvert: true, aliasOf: kind.of, aliasOfName: displayName_(kind.of) };
    }
    convertAliasToGroup_(address, kind.of, name);
    warnings.push(address + ' ist jetzt ein Team-Postfach. Die bisherigen Mails bleiben im Postfach von ' + displayName_(kind.of) + '.');
    kind = { type: 'group' };
  }
  if (kind.type === 'none') {
    AdminDirectory.Groups.insert({ email: address, name: name, description: 'Team-Postfach (Team-Inbox)' });
    Utilities.sleep(2000);
    configureGroup_(address);
    warnings.push('Gruppe ' + address + ' wurde neu angelegt. Es kann einige Minuten dauern, bis Mails ankommen.');
  } else if (kind.type === 'group') {
    const s = tryIt_(() => AdminGroupsSettings.Groups.get(address));
    if (s && s.whoCanPostMessage !== 'ANYONE_CAN_POST') {
      warnings.push('Achtung: In dieser Gruppe dürfen externe Absender keine Mails schicken (' + s.whoCanPostMessage + '). ' +
        'Kunden-Mails kommen dann nicht an. Ändern unter groups.google.com → Gruppe → Einstellungen → „Wer kann posten“: „Jeder im Web“.');
    }
  }

  // Mitglieder abgleichen – nur Team-Mitglieder werden verwaltet, andere bleiben unberührt
  const current = groupMembers_(address);
  const previousInSheet = (readInboxes_().find(i => i.address === address) || { members: [] }).members;
  const added = [];
  wanted.filter(m => current.indexOf(m) < 0).forEach(m => {
    tryIt_(() => { AdminDirectory.Members.insert({ email: m, role: 'MEMBER' }, address); added.push(m); },
      e => warnings.push(m + ': ' + e.message));
  });
  // Auch wer schon in der Gruppe war, aber neu in der Team-Inbox ist, bekommt die Anleitung
  wanted.filter(m => current.indexOf(m) >= 0 && previousInSheet.indexOf(m) < 0).forEach(m => added.push(m));
  current.filter(m => team.indexOf(m) >= 0 && wanted.indexOf(m) < 0).forEach(m => {
    tryIt_(() => AdminDirectory.Members.remove(address, m), e => warnings.push(m + ' konnte nicht entfernt werden: ' + e.message));
  });

  withLock_(() => {
    const t = readTable_(SHEETS.inboxes);
    const existing = t.rows.find(r => String(r.address).toLowerCase() === address);
    const color = LABEL_COLORS[String(req.color || '')] ? String(req.color) : (existing ? String(existing.color || '') : '');
    const values = [address, safe_(name), '|' + wanted.join('|') + '|', req.skipInbox ? 'ja' : 'nein', new Date(), color];
    if (existing) t.sh.getRange(existing._row, 1, 1, values.length).setValues([values]);
    else t.sh.appendRow(values);
  });

  const welcomed = [];
  if (req.sendWelcome) {
    const ib = readInboxes_().find(i => i.address === address);
    added.filter(m => m !== me).forEach(m => {
      tryIt_(() => { sendWelcome_(m, ib, me, req.webAppUrl); welcomed.push(m); },
        e => warnings.push('Anleitung an ' + m + ' nicht gesendet: ' + e.message));
    });
  }

  return { warnings: warnings, welcomed: welcomed, data: adminLoad_() };
}

function adminRemoveInbox_(req) {
  const address = String(req.address || '').trim().toLowerCase();
  withLock_(() => {
    const t = readTable_(SHEETS.inboxes);
    const row = t.rows.find(r => String(r.address).toLowerCase() === address);
    if (row) {
      // merken, damit bei allen der Ordner und der Gmail-Filter dieses Postfachs verschwinden
      const props = PropertiesService.getScriptProperties();
      const removed = JSON.parse(props.getProperty('removedInboxes') || '[]').filter(x => x.address !== address);
      removed.push({ address: address, name: String(row.name || '').trim() || address.split('@')[0] });
      props.setProperty('removedInboxes', JSON.stringify(removed.slice(-50)));
      t.sh.deleteRow(row._row);
    }
  });
  return { data: adminLoad_() };
}

/**
 * Zusatzadresse (Alias) eines Nutzers in ein Team-Postfach (Google-Gruppe) umwandeln.
 * Google gibt die Adresse nach dem Entfernen des Alias manchmal erst nach einigen Sekunden frei –
 * deshalb mehrere Versuche. Klappt es nicht, wird der Alias wiederhergestellt (keine Mail geht verloren).
 */
function convertAliasToGroup_(address, owner, name) {
  AdminDirectory.Users.Aliases.remove(owner, address);
  let lastErr = null;
  for (let i = 0; i < 15; i++) {
    try {
      AdminDirectory.Groups.insert({ email: address, name: name, description: 'Team-Postfach (Team-Inbox)' });
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      if (!/exist|duplicate|conflict|409|in use/i.test(String(e && e.message))) break;
      Utilities.sleep(8000);
    }
  }
  if (lastErr) {
    const restored = tryIt_(() => { AdminDirectory.Users.Aliases.insert({ alias: address }, owner); return true; });
    throw new Error('Google hat die Adresse ' + address + ' noch nicht freigegeben. ' +
      (restored ? 'Es wurde alles zurückgestellt, es geht keine Mail verloren. ' : 'ACHTUNG: Der Alias konnte nicht wiederhergestellt werden – bitte in der Admin-Konsole bei ' + owner + ' wieder eintragen. ') +
      'Bitte in 10 Minuten noch einmal versuchen. (' + (lastErr.message || lastErr) + ')');
  }
  Utilities.sleep(2000);
  configureGroup_(address);
}

function configureGroup_(address) {
  tryIt_(() => AdminGroupsSettings.Groups.patch({
    whoCanPostMessage: 'ANYONE_CAN_POST',     // Kunden dürfen schreiben
    messageModerationLevel: 'MODERATE_NONE',
    spamModerationLevel: 'ALLOW',             // Spam nicht in der Gruppe festhalten, Gmail filtert selbst
    whoCanViewGroup: 'ALL_MEMBERS_CAN_VIEW',
    whoCanJoin: 'INVITED_CAN_JOIN',
    allowExternalMembers: 'false',
    includeInGlobalAddressList: 'true',
    isArchived: 'true',
    replyTo: 'REPLY_TO_IGNORE',
  }, address), e => console.warn('Gruppeneinstellungen: ' + e.message));
}

/** Was steckt hinter der Adresse? group | user | alias | none */
function addressKind_(address) {
  const g = tryIt_(() => AdminDirectory.Groups.get(address));
  if (g && g.email) return { type: 'group' };
  const u = tryIt_(() => AdminDirectory.Users.get(address, { fields: 'primaryEmail' }));
  if (u && u.primaryEmail) {
    return u.primaryEmail.toLowerCase() === address ? { type: 'user' } : { type: 'alias', of: u.primaryEmail.toLowerCase() };
  }
  return { type: 'none' };
}

function groupMembers_(address) {
  const out = [];
  let pageToken;
  do {
    const res = tryIt_(() => AdminDirectory.Members.list(address, { maxResults: 200, pageToken: pageToken })) || {};
    (res.members || []).forEach(m => { if (m.email) out.push(m.email.toLowerCase()); });
    pageToken = res.nextPageToken;
  } while (pageToken);
  return out;
}

// ---------------------------------------------------------------- Tabelle

let ssCache_ = null;
const sheetCache_ = {};
/**
 * Tägliche Sicherungskopie aller Daten in eine zweite Tabelle „Team-Inbox Daten – Sicherung“ (im Drive des Admins).
 * Läuft automatisch einmal am Tag beim Abgleich des Admins. Wird die Haupttabelle gelöscht, ist dort alles noch da.
 */
function backupDaily_() {
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty('backupAt')) || 0;
  if (Date.now() - last < 23 * 3600 * 1000) return;
  let target = null;
  const id = props.getProperty('backupId');
  if (id) target = tryIt_(() => SpreadsheetApp.openById(id));
  if (!target) {
    target = SpreadsheetApp.create('Team-Inbox Daten – Sicherung');
    props.setProperty('backupId', target.getId());
  }
  const src = ss_();
  Object.keys(SHEETS).forEach(k => {
    const name = SHEETS[k].name;
    const from = src.getSheetByName(name);
    if (!from) return;
    // Texte, die wie Formeln aussehen (=, +, -, @), als reinen Text sichern
    const values = from.getDataRange().getValues().map(row => row.map(v => (typeof v === 'string' && /^[=+\-@]/.test(v)) ? "'" + v : v));
    const to = target.getSheetByName(name) || target.insertSheet(name);
    to.clearContents();
    if (values.length && values[0].length) to.getRange(1, 1, values.length, values[0].length).setValues(values);
  });
  const first = target.getSheetByName('Sheet1') || target.getSheetByName('Tabellenblatt1');
  if (first && target.getSheets().length > 1) tryIt_(() => target.deleteSheet(first));
  props.setProperty('backupAt', String(Date.now()));
}
function backupInfo_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('backupId');
  const at = Number(props.getProperty('backupAt')) || 0;
  return id ? { url: 'https://docs.google.com/spreadsheets/d/' + id + '/edit', at: at ? new Date(at).toISOString() : '' } : null;
}

function ss_() {
  if (ssCache_) return ssCache_; // pro Aufruf nur einmal öffnen (spart spürbar Zeit)
  const id = SPREADSHEET_ID || PropertiesService.getScriptProperties().getProperty('spreadsheetId');
  if (!id) throw new Error('Die Team-Inbox ist noch nicht eingerichtet: Bitte im Apps-Script-Editor einmal "setup" ausführen.');
  ssCache_ = SpreadsheetApp.openById(id);
  return ssCache_;
}

/** Alle im Team brauchen Bearbeitungsrechte an der Tabelle – das erledigen wir automatisch. */
function shareSheetWithTeam_(emails, warnings) {
  tryIt_(() => {
    const ss = ss_();
    const have = {};
    ss.getEditors().forEach(u => { have[String(u.getEmail()).toLowerCase()] = true; });
    have[String(ss.getOwner() ? ss.getOwner().getEmail() : '').toLowerCase()] = true;
    const missing = emails.filter(e => !have[e]);
    if (missing.length) ss.addEditors(missing);
  }, e => warnings.push('Tabelle konnte nicht automatisch freigegeben werden (' + e.message + '). Bitte „Team-Inbox Daten“ in Google Drive für das Team freigeben.'));
}

function sheet_(def) {
  if (sheetCache_[def.name]) return sheetCache_[def.name];
  sheetCache_[def.name] = sheetUncached_(def);
  return sheetCache_[def.name];
}
function sheetUncached_(def) {
  const ss = ss_();
  let sh = ss.getSheetByName(def.name);
  if (!sh) {
    sh = ss.insertSheet(def.name);
    sh.appendRow(def.headers);
    sh.setFrozenRows(1);
    if (def.examples) def.examples.forEach(r => sh.appendRow(r.map(v => safe_(String(v).replace(/\\n/g, '\n')))));
    if (def.widths) def.widths.forEach((w, i) => sh.setColumnWidth(i + 1, w));
    if (def.widths) sh.getRange(1, 1, 1, def.headers.length).setFontWeight('bold').setBackground('#e8f0fe');
    if (def.name === 'Vorlagen') sh.getRange('B:B').setWrap(true);
  } else if (sh.getLastColumn() < def.headers.length) {
    // Neue Spalten aus einer neueren Version ergänzen
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
  }
  return sh;
}

function readTable_(def) {
  const sh = sheet_(def);
  const last = sh.getLastRow();
  if (last < 2) return { sh: sh, rows: [] };
  const values = sh.getRange(2, 1, last - 1, def.headers.length).getValues();
  const rows = [];
  values.forEach((v, i) => {
    if (v.every(c => c === '')) return;
    const o = { _row: i + 2 };
    def.headers.forEach((h, j) => { o[h] = v[j]; });
    rows.push(o);
  });
  return { sh: sh, rows: rows };
}

function readTeam_() {
  return readTable_(SHEETS.team).rows
    .filter(r => String(r.email).indexOf('@') > 0)
    .map(r => ({ email: String(r.email).trim().toLowerCase(), name: String(r.name || '').trim() }));
}

function readInboxes_() {
  return readTable_(SHEETS.inboxes).rows
    .filter(r => String(r.address).indexOf('@') > 0)
    .map(r => ({
      address: String(r.address).trim().toLowerCase(),
      name: String(r.name || '').trim() || String(r.address).split('@')[0],
      members: String(r.members || '').split('|').filter(Boolean).map(m => m.toLowerCase()),
      skipInbox: r.skipInbox === true || String(r.skipInbox).toLowerCase() === 'ja',
      color: LABEL_COLORS[String(r.color || '')] ? String(r.color) : '',
    }));
}

function toRecord_(row, notes) {
  const rec = {
    key: String(row.key),
    subject: String(row.subject || ''),
    from: String(row.from || ''),
    assignee: String(row.assignee || ''),
    status: normStatus_(row.status),
    statusAt: iso_(row.statusAt),
    inbox: String(row.inbox || ''),
    tags: splitList_(row.tags),
    threadIds: String(row.threadIds || '').split('|').filter(Boolean),
    createdAt: iso_(row.createdAt),
    updatedAt: iso_(row.updatedAt),
    updatedBy: String(row.updatedBy || ''),
  };
  if (notes) rec.notes = notes;
  return rec;
}

// ---------------------------------------------------------------- Helfer

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function tryIt_(fn, onError) {
  try { return fn(); } catch (e) { if (onError) onError(e); return null; }
}

function hasThreadId_(row, id) {
  return String(row.threadIds || '').indexOf('|' + id + '|') >= 0;
}

function addThreadId_(row, id) {
  let s = String(row.threadIds || '') || '|';
  if (s.indexOf('|' + id + '|') < 0) s += id + '|';
  row.threadIds = s;
}

/** Verhindert, dass Texte wie "=..." als Formel in der Tabelle landen. */
function safe_(v) {
  const s = v == null ? '' : String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function iso_(v) {
  if (v instanceof Date) return v.toISOString();
  return v ? String(v) : '';
}

function escapeHtml_(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
