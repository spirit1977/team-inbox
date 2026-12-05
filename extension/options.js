const urlEl = document.getElementById('url');
const statusEl = document.getElementById('status');
const adminEl = document.getElementById('admin');
const inboxesEl = document.getElementById('inboxes');
const adminMsg = document.getElementById('adminMsg');

let admin = null; // { team, inboxes, domain }
let currentUrl = '';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function msg(el, kind, text) {
  el.className = 'msg ' + kind;
  el.textContent = text;
}

function send(message) {
  return new Promise((resolve) => chrome.runtime.sendMessage(message, (r) => resolve(r)));
}

function api(action, data = {}) {
  return send({ type: 'api', payload: { action, ...data } }).then((r) => {
    if (r && r.ok) return r.data;
    const err = new Error((r && (r.message || r.error)) || 'Keine Antwort.');
    err.code = r && r.error;
    throw err;
  });
}

function validUrl(u) {
  return /^https:\/\/script\.google\.com\/.+\/exec$/.test(u);
}

// ------------------------------------------------------------ Status & Aktivierung

async function refreshStatus() {
  const cfg = await send({ type: 'config' });
  currentUrl = cfg.url;
  // URL-Feld nur, wenn sie nicht fest eingebaut ist (= Admin-Version)
  const fixed = cfg.source === 'built-in' || cfg.source === 'managed';
  document.getElementById('urlSec').hidden = fixed;
  if (!fixed) urlEl.value = cfg.url || '';

  document.getElementById('activateRow').hidden = true;
  if (!cfg.url) {
    msg(statusEl, 'info', 'Noch nicht eingerichtet. Als Admin: unten die Web-App-URL eintragen. Als Mitarbeiter: bitte an deinen Admin wenden.');
    return;
  }
  try {
    const d = await api('whoami');
    msg(statusEl, 'ok', d.isAdmin
      ? `✓ Aktiv – angemeldet als ${d.me}. Du bist Admin: Unten verwaltest du Team-Postfächer und Tags.`
      : `✓ Aktiv – angemeldet als ${d.me}. Du musst hier nichts weiter tun.`);
    // Ordner in Gmail sofort abgleichen und das Ergebnis anzeigen (hilft bei „Ordner fehlt“)
    const syncEl = document.getElementById('syncStatus');
    msg(syncEl, 'info', 'Team-Ordner in Gmail werden abgeglichen …');
    let answered = false;
    setTimeout(() => {
      if (!answered) msg(syncEl, 'info', 'Der Abgleich dauert gerade länger – er läuft im Hintergrund weiter. Diese Seite einfach in ein, zwei Minuten neu laden.');
    }, 45000);
    send({ type: 'sync', force: true }).then((r) => {
      answered = true;
      if (r && r.ok && r.data && r.data.busy) {
        msg(syncEl, 'info', 'Gerade läuft schon ein Abgleich (z. B. aus Gmail). Bitte diese Seite in einer Minute neu laden.');
      } else if (r && r.ok) {
        const names = (r.data && r.data.inboxes) || [];
        const missing = ((r.data && r.data.sendAs) || []).filter((x) => !x.ok).map((x) => x.address);
        const hasErr = !!(r.data && r.data.errors && r.data.errors.length);
        msg(syncEl, names.length ? (missing.length || hasErr ? 'warn' : 'ok') : 'warn', names.length
          ? `✓ Deine Team-Ordner in Gmail: ${names.map((n) => ((meta && meta.rootLabel) || 'Team') + '/' + n).join(', ')} – Gmail einmal neu laden (F5), falls sie links noch fehlen.` +
            (missing.length
              ? `\n\nNoch einzurichten: Antworten von ${missing.join(', ')} („Senden als“). In Gmail erscheint dazu unten rechts ein Hinweis mit den Schritten.`
              : '\n✓ „Senden als“ ist für alle deine Team-Postfächer eingerichtet.') +
            ((r.data && r.data.errors && r.data.errors.length) ? '\n\n⚠ Beim Abgleich gab es Probleme (bitte Bildschirmfoto an den Admin):\n' + r.data.errors.slice(0, 5).join('\n') : '') +
            ((r.data && r.data.ms) ? `\n\nAbgleich-Dauer: ${Math.round(r.data.ms / 1000)} Sekunden` : '')
          : 'Du bist noch in keinem Team-Postfach. Der Admin muss dich in den Optionen bei einem Postfach anhaken.');
      } else {
        msg(syncEl, 'err', 'Die Team-Ordner konnten nicht eingerichtet werden: ' + ((r && (r.message || r.error)) || 'keine Antwort'));
      }
    });
    meta = d;
    loadTemplates();
    if (d.isAdmin) {
      loadRules();
      document.getElementById('deploySec').hidden = false;
      if (d.sheetUrl) document.getElementById('sheetLink').innerHTML = `Alle Daten liegen in der Tabelle <a href="${esc(d.sheetUrl)}" target="_blank">„Team-Inbox Daten“</a>.` +
        (d.backup && d.backup.at
          ? ` Tägliche Sicherungskopie: <a href="${esc(d.backup.url)}" target="_blank">„Team-Inbox Daten – Sicherung“</a> (zuletzt ${esc(new Date(d.backup.at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}).`
          : ' Eine tägliche Sicherungskopie wird beim nächsten Abgleich automatisch angelegt.');
      loadAdmin();
    }
  } catch (e) {
    if (e.code === 'AUTH') {
      msg(statusEl, 'info', 'Fast fertig: Die Team-Inbox muss einmal aktiviert werden.');
      document.getElementById('activateRow').hidden = false;
    } else {
      msg(statusEl, 'err', e.message);
    }
  }
}

document.getElementById('activate').onclick = async () => {
  msg(statusEl, 'info', 'Ein Google-Fenster ist offen – bitte dort auf „Zulassen“ klicken. Es schließt sich danach von selbst.');
  document.getElementById('activateRow').hidden = true;
  const r = await send({ type: 'activate' });
  if (r && r.ok) refreshStatus();
  else {
    msg(statusEl, 'err', (r && r.message) || 'Das hat nicht geklappt. Bitte nochmal versuchen.');
    document.getElementById('activateRow').hidden = false;
  }
};

document.getElementById('save').onclick = async () => {
  const u = urlEl.value.trim();
  if (!validUrl(u)) return msg(document.getElementById('urlMsg'), 'err', 'Die URL muss mit https://script.google.com/ beginnen und auf /exec enden.');
  await chrome.storage.sync.set({ webAppUrl: u });
  msg(document.getElementById('urlMsg'), 'ok', 'Gespeichert.');
  refreshStatus();
};

refreshStatus();

// ------------------------------------------------------------ Team-Paket (ZIP mit eingebauter URL)

const PACKAGE_FILES = [
  'manifest.json', 'background.js', 'richtext.js', 'changelog.js', 'content.js', 'content.css', 'popup.html', 'popup.js',
  'options.html', 'options.js', 'schema.json',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimaler ZIP-Writer (ohne Kompression) – reicht für den Chrome Web Store. */
function makeZip(files) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = f.data;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true); local.setUint16(10, 0, true); local.setUint16(12, 0x21, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true); cen.setUint16(12, 0, true); cen.setUint16(14, 0x21, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cenSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true); end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

document.getElementById('buildPkg').onclick = async () => {
  const out = document.getElementById('deployMsg');
  if (!validUrl(currentUrl)) return msg(out, 'err', 'Keine gültige Web-App-URL eingestellt.');
  try {
    const files = [];
    for (const name of PACKAGE_FILES) {
      const res = await fetch(chrome.runtime.getURL(name));
      files.push({ name, data: new Uint8Array(await res.arrayBuffer()) });
    }
    const config = '// Automatisch erstellt von „Team-Paket erstellen“.\n' +
      'self.TEAM_INBOX_CONFIG = {\n  webAppUrl: ' + JSON.stringify(currentUrl) + ',\n};\n';
    files.push({ name: 'config.js', data: new TextEncoder().encode(config) });
    const blob = makeZip(files);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'team-inbox-fuer-chrome-web-store.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    msg(out, 'ok', 'Team-Paket wurde heruntergeladen: team-inbox-fuer-chrome-web-store.zip – diese Datei im Chrome Web Store hochladen.');
  } catch (e) {
    msg(out, 'err', 'Paket konnte nicht erstellt werden: ' + e.message);
  }
};

// ------------------------------------------------------------ Team-Postfächer (Admin)

async function loadAdmin() {
  adminEl.hidden = false;
  inboxesEl.innerHTML = '<p>Lade Team und Postfächer …</p>';
  try {
    admin = await api('adminLoad');
    loadTags();
    document.getElementById('extUrl').value = (admin.config && admin.config.extensionUrl) || '';
    renderInboxes();
  } catch (e) {
    inboxesEl.innerHTML = '';
    msg(adminMsg, 'err', e.message);
  }
}

const KIND_TEXT = {
  group: '✓ Google-Gruppe vorhanden – Mitglieder werden direkt in Workspace gesetzt.',
  none: 'Diese Adresse gibt es noch nicht – beim Speichern wird eine Google-Gruppe angelegt.',
  user: '✗ Diese Adresse ist ein eigenes Benutzerkonto. Siehe Anleitung, Abschnitt „Umstieg von Hiver“.',
  alias: 'Diese Adresse ist heute eine Zusatzadresse eines Nutzers – beim Speichern stellt die Team-Inbox sie automatisch um.',
};

function renderInboxes() {
  inboxesEl.innerHTML = '';
  if (!admin.inboxes.length) {
    inboxesEl.innerHTML = '<p>Noch keine Team-Postfächer. Klicke auf „+ Postfach hinzufügen“.</p>';
  }
  admin.inboxes.forEach((ib) => inboxesEl.appendChild(inboxCard(ib, false)));
  renderRootName();
  renderLabelNames();
}

/** Name des Hauptordners in Gmail (Standard „Team“). */
function renderRootName() {
  const box = document.getElementById('rootNameBox');
  const card = document.createElement('div');
  card.className = 'inbox';
  card.innerHTML = `
    <p style="margin:0 0 10px">Unter diesem Ordner stehen links in Gmail alle Team-Postfächer. Eine Änderung wird bei allen automatisch übernommen –
      Mails, Unterordner und Filter bleiben erhalten.</p>
    <div class="row" style="margin-top:0"><input type="text" class="rootName" maxlength="40" style="flex:1" value="${esc(rootName())}" placeholder="Team">
      <button class="primary rootSave">Speichern</button></div>
    <div class="msg" id="rootMsg"></div>`;
  card.querySelector('.rootSave').onclick = async (ev) => {
    const btn = ev.currentTarget;
    const v = card.querySelector('.rootName').value.trim().replace(/[\/\\]/g, '-');
    const out = card.querySelector('#rootMsg');
    if (!v) return msg(out, 'err', 'Bitte einen Namen eintragen, z. B. „Team“ oder „emoose“.');
    btn.disabled = true;
    try {
      const res = await api('adminSetConfig', { rootLabel: v });
      if (!res.config || !res.config.rootLabel) { btn.disabled = false; return msg(out, 'warn', 'Das Script lädt gerade die neue Version – bitte in 2 Minuten noch einmal speichern.'); }
      admin.config = res.config;
      const sub = card.querySelector('.card-toggle .s');
      if (sub) sub.textContent = '„' + rootName() + '“';
      msg(out, 'info', 'Gespeichert. Deine Ordner werden jetzt umbenannt …');
      const r = await send({ type: 'sync', force: true });
      msg(out, r && r.ok ? 'ok' : 'err', r && r.ok
        ? `Fertig – der Hauptordner heißt jetzt „${res.config.rootLabel}“. Bitte Gmail neu laden (F5). Bei den Kollegen passiert es in den nächsten Minuten von selbst.`
        : 'Gespeichert, aber beim Umbenennen gab es einen Fehler: ' + ((r && (r.message || r.error)) || 'keine Antwort'));
    } catch (e) { msg(out, 'err', e.message); }
    btn.disabled = false;
  };
  box.innerHTML = '';
  box.appendChild(card);
  collapsible(card, 'rootname', { title: () => 'Name des Hauptordners', sub: () => '„' + rootName() + '“' });
}

/** Kurznamen der Personen für die Gmail-Ordner (z. B. „Team/Info/Mark“ statt „Team/Info/Mark von Fritschen“). */
function renderLabelNames() {
  const box = document.getElementById('labelNamesBox');
  const names = (admin.config && admin.config.labelNames) || {};
  const card = document.createElement('div');
  card.className = 'inbox';
  card.innerHTML = `
    <p style="margin:0 0 10px">Lange Namen werden links in Gmail abgeschnitten. Trage hier einen kurzen Namen ein –
      der Ordner heißt dann z. B. <b>Team/Info/Mark</b>. Leer lassen = voller Name.</p>
    <div class="lnames">
      ${admin.team.map((t) => `
        <label class="lname"><span>${esc(t.name || t.email)}<br><span class="sub">${esc(t.email)}</span></span>
          <input type="text" maxlength="40" data-email="${esc(t.email)}" placeholder="(voller Name)" value="${esc(names[t.email] || '')}"></label>`).join('')}
    </div>
    <div class="row"><button class="primary lnSave">Kurznamen speichern</button></div>
    <div class="msg" id="lnMsg"></div>`;
  card.querySelector('.lnSave').onclick = async (ev) => {
    const btn = ev.currentTarget;
    const out = {};
    card.querySelectorAll('input[data-email]').forEach((i) => { if (i.value.trim()) out[i.dataset.email] = i.value.trim(); });
    const vals = Object.values(out).map((v) => v.toLowerCase());
    const lnMsg = card.querySelector('#lnMsg');
    if (new Set(vals).size !== vals.length) return msg(lnMsg, 'err', 'Zwei Personen haben denselben Kurznamen – bitte unterschiedliche Namen wählen.');
    btn.disabled = true;
    try {
      const res = await api('adminSetConfig', { labelNames: out });
      if (!res.config || !res.config.labelNames) {
        // Das Script hat sich noch nicht aktualisiert (dauert nach einer neuen Version bis zu 10 Minuten)
        btn.disabled = false;
        return msg(lnMsg, 'warn', 'Noch nicht gespeichert: Das Script lädt gerade die neue Version. Bitte in ca. 10 Minuten noch einmal auf „Kurznamen speichern“ klicken.');
      }
      admin.config = res.config;
      msg(lnMsg, 'info', 'Gespeichert. Deine Ordner in Gmail werden jetzt umbenannt …');
      // Eigene Ordner sofort abgleichen; die Kollegen folgen bei ihrem nächsten Abgleich (spätestens 5 Minuten)
      const r = await send({ type: 'sync', force: true });
      if (r && r.ok) msg(lnMsg, 'ok', 'Gespeichert und umbenannt. Bitte Gmail einmal neu laden (F5). Bei den Kollegen passiert es in den nächsten Minuten von selbst.');
      else msg(lnMsg, 'err', 'Gespeichert, aber beim Umbenennen gab es einen Fehler: ' + ((r && (r.message || r.error)) || 'keine Antwort'));
    } catch (e) { msg(lnMsg, 'err', e.message); }
    btn.disabled = false;
  };
  box.innerHTML = '';
  box.appendChild(card);
  collapsible(card, 'labelnames', {
    title: () => 'Kurznamen in den Gmail-Ordnern',
    sub: () => { const n = Object.keys((admin.config && admin.config.labelNames) || {}).length; return n ? n + ' festgelegt' : 'z. B. „Mark“ statt „Mark von Fritschen“'; },
  });
}

// Farben, die Gmail für Labels erlaubt (gleiche Liste wie im Script)
const COLORS = {
  blau: ['#4a86e8', '#ffffff', 'Blau'], gruen: ['#16a766', '#ffffff', 'Grün'], mint: ['#43d692', '#000000', 'Mint'],
  gelb: ['#fad165', '#000000', 'Gelb'], orange: ['#ffad47', '#000000', 'Orange'], rot: ['#fb4c2f', '#ffffff', 'Rot'],
  rosa: ['#f691b3', '#000000', 'Rosa'], lila: ['#a479e2', '#ffffff', 'Lila'], tuerkis: ['#2da2bb', '#ffffff', 'Türkis'],
  grau: ['#999999', '#ffffff', 'Grau'], schwarz: ['#000000', '#ffffff', 'Schwarz'],
};
const rootName = () => (admin && admin.config && admin.config.rootLabel) || 'Team';

function inboxCard(ib, isNew) {
  const card = document.createElement('div');
  card.className = 'inbox';
  const kind = ib.kind || { type: 'none' };
  const kindText = isNew ? 'Neues Postfach' : (KIND_TEXT[kind.type] || '') + (kind.of ? ` (${kind.of})` : '');
  card.innerHTML = `
    <div class="grid">
      <div><label>Name des Ordners (erscheint als „${esc(rootName())}/…“)</label>
        <input type="text" class="name" placeholder="z. B. Info" value="${esc(ib.name || '')}"></div>
      <div><label>E-Mail-Adresse</label>
        <input type="email" class="address" placeholder="z. B. info@${esc(admin.domain)}" value="${esc(ib.address || '')}" ${isNew ? '' : 'readonly'}></div>
    </div>
    <div class="kind ${isNew ? '' : kind.type}">${esc(kindText)}</div>
    <div class="sub" style="margin-top:12px"><b>Wer hat Zugriff?</b></div>
    <div class="members">
      ${admin.team.map((t) => `
        <label><input type="checkbox" value="${esc(t.email)}" ${(ib.members || []).includes(t.email) ? 'checked' : ''}>
          <span>${esc(t.name || t.email)}<br><span class="sub">${esc(t.email)} ·
            ${t.setUp ? '<span class="ok-dot">● aktiv</span>' : '<span class="no-dot">● noch nicht aktiviert</span>'}</span></span></label>`).join('')}
    </div>
    ${(ib.otherMembers || []).length ? `<div class="sub" style="margin-top:8px">Weitere Mitglieder der Gruppe (werden nicht verändert): ${esc(ib.otherMembers.join(', '))}</div>` : ''}
    <div class="sub" style="margin-top:12px"><b>Farbe des Ordners in Gmail</b></div>
    <div class="swatches">
      <label class="sw" title="Keine Farbe"><input type="radio" name="col-${esc(ib.address || 'neu')}" value="" ${!ib.color ? 'checked' : ''}><span style="background:#fff;border:1px dashed #9aa0a6"></span></label>
      ${Object.keys(COLORS).map((k) => `<label class="sw" title="${esc(COLORS[k][2])}"><input type="radio" name="col-${esc(ib.address || 'neu')}" value="${k}" ${ib.color === k ? 'checked' : ''}><span style="background:${COLORS[k][0]}"></span></label>`).join('')}
    </div>
    <label class="opt"><input type="checkbox" class="skip" ${ib.skipInbox !== false ? 'checked' : ''}>
      <span>Nur im Ordner zeigen, nicht zusätzlich im persönlichen Posteingang<br>
        <span class="sub">Zugewiesene Mails landen trotzdem im Posteingang der zuständigen Person.</span></span></label>
    <label class="opt"><input type="checkbox" class="welcome" checked>
      <span>Neuen Mitgliedern eine kurze Willkommens-Mail schicken</span></label>
    <div class="row">
      <button class="primary saveBtn">Speichern</button>
      ${isNew ? '' : '<button class="resendBtn">Anleitung erneut senden …</button>'}
      ${isNew ? '<button class="cancelBtn">Abbrechen</button>' : '<button class="danger removeBtn">Aus Team-Inbox entfernen</button>'}
    </div>`;

  const saveBtn = card.querySelector('.saveBtn');
  saveBtn.onclick = async () => {
    // Adresse versehentlich ins Namensfeld getippt? Dann automatisch richtig zuordnen.
    const nameEl = card.querySelector('.name');
    const addrEl = card.querySelector('.address');
    let nameVal = nameEl.value.trim();
    let addrVal = addrEl.value.trim();
    if (!addrVal && nameVal.includes('@')) {
      addrVal = nameVal;
      const local = nameVal.split('@')[0];
      nameVal = local.charAt(0).toUpperCase() + local.slice(1);
      addrEl.value = addrVal;
      nameEl.value = nameVal;
    }
    if (!addrVal) { addrEl.focus(); return msg(adminMsg, 'err', 'Bitte rechts die E-Mail-Adresse des Postfachs eintragen, z. B. info@' + admin.domain + '.'); }
    if (!nameVal) { nameEl.focus(); return msg(adminMsg, 'err', 'Bitte links einen Namen für den Ordner eintragen, z. B. „Info“.'); }
    const payload = {
      address: addrVal,
      name: nameVal,
      members: [...card.querySelectorAll('.members input:checked')].map((i) => i.value),
      skipInbox: card.querySelector('.skip').checked,
      color: (card.querySelector('.swatches input:checked') || {}).value || '',
      sendWelcome: card.querySelector('.welcome').checked,
      convertAlias: card.dataset.convert === '1',
      webAppUrl: currentUrl,
    };
    saveBtn.disabled = true;
    msg(adminMsg, 'ok', payload.convertAlias
      ? 'Stelle um … das dauert meist unter einer Minute, manchmal bis zu zwei. Bitte dieses Fenster offen lassen.'
      : 'Speichere … (das kann bei einer neuen Gruppe etwas dauern)');
    try {
      const res = await api('adminSaveInbox', payload);
      if (res.needsConvert) {
        // Adresse hängt heute als Zusatzadresse an einem Konto (wie bei Hiver) → erklären und auf Knopfdruck umstellen
        saveBtn.disabled = false;
        adminMsg.className = 'msg';
        showConvertBox(card, payload, res);
        return;
      }
      admin = res.data;
      renderInboxes();
      const sent = res.welcomed && res.welcomed.length ? `\nAnleitung per E-Mail gesendet an: ${res.welcomed.join(', ')}` : '';
      if (res.warnings && res.warnings.length) msg(adminMsg, 'warn', 'Gespeichert.' + sent + '\n' + res.warnings.join('\n'));
      else msg(adminMsg, 'ok', `„${payload.name}“ gespeichert. Die Ordner erscheinen bei den Mitgliedern beim nächsten Abgleich (spätestens nach ca. 5 Minuten, Gmail ggf. neu laden).` + sent);
      chrome.runtime.sendMessage({ type: 'sync', force: true }, () => void chrome.runtime.lastError);
    } catch (e) {
      saveBtn.disabled = false;
      msg(adminMsg, 'err', e.message);
    }
  };

  function showConvertBox(card, payload, info) {
    let box = card.querySelector('.convert');
    if (!box) {
      box = document.createElement('div');
      box.className = 'convert';
      card.querySelector('.row').before(box);
    }
    const ownerChecked = payload.members.includes(info.aliasOf);
    box.innerHTML = `
      <b>${esc(payload.address)} kommt heute bei ${esc(info.aliasOfName)} an</b>
      <p>Die Adresse ist im Moment eine Zusatzadresse von ${esc(info.aliasOfName)} (${esc(info.aliasOf)}) – so hatte Hiver sie genutzt.
      Damit alle Angehakten die Mails direkt bekommen, stellt die Team-Inbox sie jetzt auf ein Team-Postfach um:</p>
      <ul>
        <li>dauert ca. 1 Minute, du musst nichts weiter tun</li>
        <li>alle bisherigen Mails bleiben im Postfach von ${esc(info.aliasOfName)}</li>
        <li>falls Google zu lange braucht, wird automatisch alles zurückgestellt – es geht keine Mail verloren</li>
      </ul>
      ${ownerChecked ? '' : `<p class="warnline">⚠️ ${esc(info.aliasOfName)} ist nicht angehakt und bekäme danach keine Mails an ${esc(payload.address)} mehr. Falls das nicht gewollt ist: oben anhaken.</p>`}
      <div class="row"><button class="primary goConvert">Jetzt umstellen</button><button class="noConvert">Abbrechen</button></div>`;
    box.querySelector('.noConvert').onclick = () => box.remove();
    box.querySelector('.goConvert').onclick = () => {
      box.remove();
      card.dataset.convert = '1';
      card.querySelector('.saveBtn').click();
    };
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const resend = card.querySelector('.resendBtn');
  if (resend) resend.onclick = async () => {
    const members = [...card.querySelectorAll('.members input:checked')].map((i) => i.value)
      .filter((m) => (ib.members || []).includes(m));
    if (!members.length) return msg(adminMsg, 'err', 'Keine (gespeicherten) Mitglieder angehakt.');
    if (!confirm(`Anleitung für „${ib.name}“ an ${members.length} Person(en) senden?\n\n${members.join('\n')}`)) return;
    try {
      const res = await api('adminSendWelcome', { address: ib.address, members, webAppUrl: currentUrl });
      msg(adminMsg, 'ok', 'Anleitung gesendet an: ' + res.sent.join(', '));
    } catch (e) {
      msg(adminMsg, 'err', e.message);
    }
  };

  const cancel = card.querySelector('.cancelBtn');
  if (cancel) cancel.onclick = () => renderInboxes();

  const remove = card.querySelector('.removeBtn');
  if (remove) remove.onclick = async () => {
    if (!confirm(`„${ib.name}“ aus der Team-Inbox entfernen?\n\nDie Ordner und Filter verschwinden bei allen. ` +
      `Die Google-Gruppe ${ib.address} und ihre Mitglieder bleiben in Workspace unverändert bestehen.`)) return;
    try {
      admin = (await api('adminRemoveInbox', { address: ib.address })).data;
      renderInboxes();
      msg(adminMsg, 'ok', `„${ib.name}“ entfernt.`);
    } catch (e) {
      msg(adminMsg, 'err', e.message);
    }
  };
  const memberCount = (ib.members || []).length;
  collapsible(card, 'ib:' + (ib.address || 'neu'), {
    title: () => card.querySelector('.name').value.trim() || 'Neues Postfach',
    sub: () => [card.querySelector('.address').value.trim(), `${card.querySelectorAll('.members input:checked').length || memberCount} Person(en)`].filter(Boolean).join(' · '),
    watch: '.name, .address, .members input',
    open: isNew,
  });
  return card;
}

document.getElementById('addInbox').onclick = () => {
  if (!admin) return;
  const card = inboxCard({ name: '', address: '', members: [], skipInbox: true }, true);
  inboxesEl.prepend(card);
  card.querySelector('.name').focus();
};
document.getElementById('reload').onclick = loadAdmin;

// ------------------------------------------------------------ Tags (Admin)

function tagStyle(tag) {
  let h = 0;
  for (const c of String(tag).toLowerCase()) h = (h * 37 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  return `background:hsl(${hue} 70% 92%);color:hsl(${hue} 55% 28%);border-color:hsl(${hue} 50% 78%)`;
}

function renderTags(tags) {
  const el = document.getElementById('tagList');
  document.getElementById('tagsAdmin').hidden = false;
  el.innerHTML = tags.length
    ? tags.map((t) => `<span class="tag" style="${tagStyle(t)}">${esc(t)}<button data-tag="${esc(t)}" title="Tag löschen">×</button></span>`).join('')
    : '<p>Noch keine Tags angelegt.</p>';
  el.querySelectorAll('button').forEach((b) => {
    b.onclick = async () => {
      if (!confirm(`Tag „${b.dataset.tag}“ löschen? Er wird auch von allen Mails entfernt.`)) return;
      try {
        renderTags((await api('adminDeleteTag', { tag: b.dataset.tag })).tags);
        msg(document.getElementById('tagMsg'), 'ok', `Tag „${b.dataset.tag}“ gelöscht.`);
      } catch (e) {
        msg(document.getElementById('tagMsg'), 'err', e.message);
      }
    };
  });
}

async function loadTags() {
  try {
    renderTags((await api('whoami')).tags || []);
  } catch (e) { /* Anzeige bleibt leer */ }
}
document.getElementById('saveCfg').onclick = async () => {
  try {
    await api('adminSetConfig', { extensionUrl: document.getElementById('extUrl').value.trim() });
    msg(document.getElementById('deployMsg'), 'ok', 'Link gespeichert.');
  } catch (e) {
    msg(document.getElementById('deployMsg'), 'err', e.message);
  }
};


// ------------------------------------------------------------ Regeln & Vorlagen

let meta = null;   // { me, team, inboxes, tags }
let rules = [];
let tpls = [];

const STATUS_OPTS = [['', 'unverändert'], ['neu', 'Neu'], ['ausstehend', 'Ausstehend'], ['geschlossen', 'Geschlossen']];
const opt = (value, label, sel) => `<option value="${esc(value)}"${value === sel ? ' selected' : ''}>${esc(label)}</option>`;
const inboxOptions = (sel, allLabel) => opt('', allLabel, sel) + (meta.inboxes || []).map((i) => opt(i.address, `${i.name} (${i.address})`, sel)).join('');

async function loadRules() {
  document.getElementById('rulesSec').hidden = false;
  try {
    rules = (await api('rulesGet')).rules;
    renderRules();
  } catch (e) {
    msg(document.getElementById('rulesMsg'), 'err', e.message);
  }
}

function renderRules() {
  const list = document.getElementById('rulesList');
  if (!rules.length) {
    list.innerHTML = '<p>Noch keine Regeln. Klicke auf „+ Regel hinzufügen“.</p>';
    return;
  }
  list.innerHTML = '';
  rules.forEach((r, i) => {
    const card = document.createElement('div');
    card.className = 'card' + (r.active ? '' : ' off');
    const personOpts = opt('', 'niemand (nicht ändern)', r.assignee) +
      (meta.team || []).map((t) => opt(t.email, t.name || t.email, r.assignee)).join('');
    const incomplete = !(r.subject || r.from || r.inbox) || !(r.assignee || r.tag || r.status);
    card.innerHTML = `
      <div class="card-head">
        <input type="text" data-k="label" placeholder="Name der Regel, z. B. Rechnungen an Nicole" value="${esc(r.label)}">
        <label class="switch"><input type="checkbox" data-k="active" ${r.active ? 'checked' : ''}> aktiv</label>
        <button class="del" title="Regel löschen">Löschen</button>
      </div>
      <div class="sentence">
        <span class="lbl">Wenn Betreff enthält</span><input type="text" data-k="subject" placeholder="z. B. Rechnung" value="${esc(r.subject)}">
        <span class="lbl">und Absender enthält</span><input type="text" data-k="from" placeholder="z. B. @dhl.de" value="${esc(r.from)}">
        <span class="lbl">im Postfach</span><select data-k="inbox">${inboxOptions(r.inbox, 'alle Postfächer')}</select>
        <span class="lbl then">dann zuweisen an</span><select data-k="assignee">${personOpts}</select>
        <span class="lbl then">Tag</span><input type="text" data-k="tag" list="tagList" placeholder="z. B. Rechnung" value="${esc(r.tag)}">
        <span class="lbl then">Status</span><select data-k="status">${STATUS_OPTS.map(([v, l]) => opt(v, l, r.status)).join('')}</select>
      </div>
      ${incomplete ? '<div class="warnline">Bitte mindestens eine Bedingung (Betreff, Absender oder Postfach) und eine Aktion (zuweisen, Tag oder Status) angeben – sonst greift die Regel nicht.</div>' : ''}`;
    card.querySelectorAll('[data-k]').forEach((el) => {
      const k = el.dataset.k;
      const update = () => { rules[i][k] = el.type === 'checkbox' ? el.checked : el.value; };
      el.addEventListener('input', update);
      el.addEventListener('change', () => { update(); if (k === 'active' || el.tagName === 'SELECT') renderRules(); });
    });
    card.querySelector('.del').onclick = () => {
      if (!confirm(`Regel „${r.label || r.subject || 'ohne Namen'}“ löschen?`)) return;
      rules.splice(i, 1);
      [...openCards].filter((k) => k.startsWith('rule:')).forEach((k) => openCards.delete(k));
      renderRules();
    };
    collapsible(card, 'rule:' + i, {
      title: () => card.querySelector('[data-k=label]').value.trim() || 'Regel ohne Namen',
      sub: () => ruleSummary(rules[i]),
      watch: '[data-k]',
    });
    list.appendChild(card);
  });
  let dl = document.getElementById('tagList');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'tagList'; document.body.appendChild(dl); }
  dl.innerHTML = (meta.tags || []).map((t) => `<option value="${esc(t)}">`).join('');
}

document.getElementById('addRule').onclick = () => {
  rules.push({ active: true, label: '', subject: '', from: '', inbox: '', assignee: '', tag: '', status: '' });
  openCards.add('rule:' + (rules.length - 1));
  renderRules();
  const inputs = document.querySelectorAll('#rulesList .card:last-child input[data-k="label"]');
  if (inputs[0]) inputs[0].focus();
};

document.getElementById('saveRules').onclick = async () => {
  const out = document.getElementById('rulesMsg');
  msg(out, 'ok', 'Speichere …');
  try {
    rules = (await api('rulesSave', { rules })).rules;
    renderRules();
    const active = rules.filter((r) => r.active).length;
    msg(out, 'ok', `Gespeichert – ${active} aktive Regel(n). Sie greifen ab sofort bei neuen Mails.`);
  } catch (e) {
    msg(out, 'err', e.message);
  }
};

async function loadTemplates() {
  document.getElementById('tplSec').hidden = false;
  try {
    tpls = (await api('templatesGet')).templates;
    renderTemplates();
  } catch (e) {
    msg(document.getElementById('tplMsg'), 'err', e.message);
  }
}

const PLACEHOLDERS = [['{{KundeVorname}}', 'Vorname Kunde'], ['{{KundeName}}', 'Name Kunde'], ['{{MeinVorname}}', 'mein Vorname'], ['{{MeinName}}', 'mein Name']];

function renderTemplates() {
  const list = document.getElementById('tplList');
  if (!tpls.length) {
    list.innerHTML = '<p>Noch keine Vorlagen. Klicke auf „+ Vorlage hinzufügen“.</p>';
    return;
  }
  list.innerHTML = '';
  tpls.forEach((t, i) => {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="card-head">
        <input type="text" data-k="name" placeholder="Name der Vorlage, z. B. Retoure-Anleitung" value="${esc(t.name)}">
        <button class="del" title="Vorlage löschen">Löschen</button>
      </div>
      <div class="sentence">
        <span class="lbl">Postfach</span><select data-k="inbox">${inboxOptions(t.inbox, 'alle Postfächer')}</select>
        <span class="lbl">An</span><input type="text" data-k="to" placeholder="optional, z. B. versand@dhl.de (mehrere mit Komma)" value="${esc(t.to || '')}">
        <span class="lbl">Betreff</span><input type="text" data-k="subject" placeholder="z. B. Ihre Anfrage zu PRE-FBA (wird bei neuen Mails eingesetzt)" value="${esc(t.subject || '')}">
      </div>
      <div class="rte-bar">
        <button data-cmd="bold" title="Fett"><b>F</b></button>
        <button data-cmd="italic" title="Kursiv"><i>K</i></button>
        <button data-cmd="insertUnorderedList" title="Aufzählung mit Punkten">• Aufzählung</button>
        <button data-cmd="insertOrderedList" title="Nummerierte Liste">1. Nummerierung</button>
        <button data-cmd="link" title="Markierten Text verlinken">🔗 Link</button>
        <button data-cmd="unlink" title="Link entfernen">Link entfernen</button>
        <span class="sep"></span>
        <span class="sub">Einfügen:</span>${PLACEHOLDERS.map(([p, l]) => `<button data-ph="${p}">${l}</button>`).join('')}
      </div>
      <div class="rte" contenteditable="true" data-placeholder="Hallo {{KundeVorname}}, … (Text mit Links einfach hier hineinkopieren)">${TIRichText.toHtml(t.text)}</div>`;
    const rte = card.querySelector('.rte');
    const sync = () => { tpls[i].text = rte.innerHTML; };
    card.querySelectorAll('[data-k]').forEach((el) => {
      el.addEventListener('input', () => { tpls[i][el.dataset.k] = el.value; });
      el.addEventListener('change', () => { tpls[i][el.dataset.k] = el.value; });
    });
    rte.addEventListener('input', sync);
    // Einfügen aus Mails, Webseiten, Dokumenten: Links und Grundformatierung behalten, Rest entfernen
    rte.addEventListener('paste', (e) => {
      const html = e.clipboardData.getData('text/html');
      const text = e.clipboardData.getData('text/plain');
      e.preventDefault();
      if (html) document.execCommand('insertHTML', false, TIRichText.clean(html));
      else document.execCommand('insertHTML', false, linkify(TIRichText.textToHtml(text)));
      sync();
    });
    // Knöpfe dürfen die Markierung im Text nicht aufheben
    card.querySelectorAll('.rte-bar button').forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
    card.querySelectorAll('[data-cmd]').forEach((b) => {
      b.onclick = () => {
        rte.focus();
        const cmd = b.dataset.cmd;
        if (cmd === 'link') {
          const selText = String(window.getSelection() || '');
          const url = TIRichText.normalizeUrl(prompt('Link-Adresse eingeben (z. B. https://www.emoose.de/retoure):', 'https://'));
          if (!url) return;
          if (selText.trim()) document.execCommand('createLink', false, url);
          else document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(url.replace(/^mailto:/, ''))}</a>`);
          // Markierung aufheben, damit der nächste Klick den verlinkten Text nicht ersetzt
          const sel = window.getSelection();
          if (sel && sel.rangeCount) sel.collapseToEnd();
        } else {
          document.execCommand(cmd, false, null);
        }
        sync();
      };
    });
    card.querySelectorAll('[data-ph]').forEach((b) => {
      b.onclick = () => {
        rte.focus();
        document.execCommand('insertText', false, b.dataset.ph);
        sync();
      };
    });
    card.querySelector('.del').onclick = () => {
      if (!confirm(`Vorlage „${t.name || 'ohne Namen'}“ löschen?`)) return;
      tpls.splice(i, 1);
      [...openCards].filter((k) => k.startsWith('tpl:')).forEach((k) => openCards.delete(k));
      renderTemplates();
    };
    collapsible(card, 'tpl:' + i, {
      title: () => card.querySelector('[data-k=name]').value.trim() || 'Neue Vorlage',
      sub: () => {
        const ib = (meta.inboxes || []).find((x) => x.address === tpls[i].inbox);
        return [ib ? ib.name : 'alle Postfächer', tpls[i].to ? `An: ${tpls[i].to}` : '', tpls[i].subject ? `Betreff: ${tpls[i].subject}` : ''].filter(Boolean).join(' · ');
      },
      watch: '[data-k]',
    });
    list.appendChild(card);
  });
}

document.getElementById('addTpl').onclick = () => {
  tpls.push({ name: '', text: '', inbox: '', subject: '', to: '' });
  openCards.add('tpl:' + (tpls.length - 1));
  renderTemplates();
  const inputs = document.querySelectorAll('#tplList .card:last-child input[data-k="name"]');
  if (inputs[0]) inputs[0].focus();
};

document.getElementById('saveTpl').onclick = async () => {
  const out = document.getElementById('tplMsg');
  const toSave = tpls.map((t) => ({ ...t, text: TIRichText.isEmpty(TIRichText.toHtml(t.text)) ? '' : TIRichText.toHtml(t.text) }));
  const incomplete = toSave.filter((t) => !String(t.name).trim() || !t.text).length;
  msg(out, 'ok', 'Speichere …');
  try {
    tpls = (await api('templatesSave', { templates: toSave })).templates;
    renderTemplates();
    msg(out, incomplete ? 'warn' : 'ok', `Gespeichert – ${tpls.length} Vorlage(n).` + (incomplete ? ` ${incomplete} Vorlage(n) ohne Name oder Text wurden weggelassen.` : ''));
  } catch (e) {
    msg(out, 'err', e.message);
  }
};

/** Nackte Adressen in reinem Text klickbar machen (z. B. beim Einfügen aus einem Texteditor). */
function linkify(html) {
  return html.replace(/(^|[\s>])((https?:\/\/|www\.)[^\s<]+[^\s<.,;:!?)])/g, (m, pre, url) =>
    `${pre}<a href="${esc(TIRichText.normalizeUrl(url))}">${url}</a>`);
}


// ------------------------------------------------------------ Zuklappbare Einträge

const openCards = new Set(); // welche Einträge gerade aufgeklappt sind (bleibt beim Neuzeichnen erhalten)

/**
 * Macht einen Eintrag (Postfach, Regel, Vorlage) zuklappbar: zugeklappt nur eine Zeile mit
 * Name und Zusammenfassung, ein Klick klappt auf.
 */
function collapsible(card, key, { title, sub, watch, open }) {
  const body = document.createElement('div');
  body.className = 'card-body';
  while (card.firstChild) body.appendChild(card.firstChild);
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'card-toggle';
  head.innerHTML = '<span class="chev" aria-hidden="true">▸</span><span class="t"></span><span class="s"></span>';
  card.append(head, body);
  card.classList.add('collapsible');
  const refresh = () => {
    head.querySelector('.t').textContent = title();
    head.querySelector('.s').textContent = sub ? sub() : '';
  };
  const set = (o) => {
    card.classList.toggle('open', o);
    body.hidden = !o;
    head.setAttribute('aria-expanded', String(o));
    if (o) openCards.add(key); else openCards.delete(key);
  };
  head.onclick = () => set(!card.classList.contains('open'));
  if (watch) body.querySelectorAll(watch).forEach((el) => { el.addEventListener('input', refresh); el.addEventListener('change', refresh); });
  if (open) openCards.add(key);
  refresh();
  set(openCards.has(key));
}

function ruleSummary(r) {
  if (!r) return '';
  const cond = [];
  if (r.subject) cond.push(`Betreff „${r.subject}“`);
  if (r.from) cond.push(`Absender „${r.from}“`);
  if (r.inbox) { const ib = (meta.inboxes || []).find((x) => x.address === r.inbox); cond.push(ib ? ib.name : r.inbox); }
  const act = [];
  if (r.assignee) { const t = (meta.team || []).find((x) => x.email === r.assignee); act.push(t ? (t.name || t.email).split(' ')[0] : r.assignee); }
  if (r.tag) act.push(`Tag ${r.tag}`);
  if (r.status) act.push({ neu: 'Neu', ausstehend: 'Ausstehend', geschlossen: 'Geschlossen' }[r.status] || r.status);
  return [r.active ? 'aktiv' : 'aus', (cond.join(', ') || '…') + ' → ' + (act.join(', ') || '…')].join(' · ');
}

// Versionsnummer oben neben dem Titel (hilft beim Vergleichen, ob alle die neueste Version haben)
try { document.getElementById('version').textContent = 'Version ' + chrome.runtime.getManifest().version; } catch (e) { /* egal */ }

// Änderungsprotokoll: die neuesten 5, auf Wunsch alle
(function renderChangelog() {
  const box = document.getElementById('changelog');
  const all = self.TI_CHANGELOG || [];
  if (!box || !all.length) return;
  const draw = (n) => {
    box.innerHTML = '<div class="cl">' + all.slice(0, n).map(([v, d, t]) =>
      `<span class="v">${esc(v)}</span><span class="d">${esc(d)}</span><span>${esc(t)}</span>`).join('') + '</div>' +
      (n < all.length ? '<div class="row"><button id="clMore">Alle Änderungen anzeigen</button></div>' : '');
    const more = document.getElementById('clMore');
    if (more) more.onclick = () => draw(all.length);
  };
  draw(5);
})();
