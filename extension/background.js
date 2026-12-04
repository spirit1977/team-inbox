// Team-Inbox – Hintergrund
// - leitet Anfragen an die Apps-Script-Web-App weiter (mit der Google-Anmeldung des Browsers)
// - kümmert sich um die Ein-Klick-Aktivierung
// - stößt den Abgleich der Gmail-Ordner an

importScripts('config.js');

const URL_PATTERN = /^https:\/\/script\.google\.com\/.+\/exec$/;

/** Web-App-URL: 1. Firmen-Richtlinie (Admin-Konsole), 2. eingebaut (config.js), 3. von Hand eingetragen. */
async function getWebAppUrl() {
  try {
    const managed = await chrome.storage.managed.get('webAppUrl');
    if (managed && URL_PATTERN.test(managed.webAppUrl || '')) return { url: managed.webAppUrl, source: 'managed' };
  } catch (e) { /* keine Richtlinie */ }
  const baked = (self.TEAM_INBOX_CONFIG || {}).webAppUrl || '';
  if (URL_PATTERN.test(baked)) return { url: baked, source: 'built-in' };
  const { webAppUrl } = await chrome.storage.sync.get('webAppUrl');
  if (URL_PATTERN.test(webAppUrl || '')) return { url: webAppUrl, source: 'manual' };
  return { url: '', source: 'none' };
}

async function callApi(payload, timeoutMs) {
  const { url } = await getWebAppUrl();
  if (!url) {
    return { ok: false, error: 'NOT_CONFIGURED', message: 'Die Team-Inbox ist noch nicht eingerichtet. Bitte wende dich an deinen Admin.' };
  }
  // Nie endlos warten: hängt eine Anfrage, blockiert sie sonst alle weiteren Abgleiche
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || (payload && payload.action === 'sync' ? 330000 : 90000));
  let res, text;
  try {
    res = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    text = await res.text();
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, error: 'TIMEOUT', message: 'Die Team-Inbox antwortet gerade nicht (Zeitüberschreitung). Bitte gleich noch einmal versuchen.' };
    return { ok: false, error: 'NETWORK', message: 'Keine Verbindung zur Team-Inbox. Bist du online?' };
  } finally {
    clearTimeout(timer);
  }
  try {
    return JSON.parse(text);
  } catch {
    // Statt JSON kam eine Google-Seite: Anmeldung bzw. Zustimmung fehlt noch.
    return { ok: false, error: 'AUTH', message: 'Die Team-Inbox ist für dich noch nicht aktiviert.' };
  }
}

// ------------------------------------------------------------ Ein-Klick-Aktivierung

let activation = null;

/**
 * Öffnet ein kleines Google-Fenster („Zulassen“), wartet, bis die Verbindung steht,
 * schließt das Fenster wieder und sagt allen Gmail-Tabs Bescheid.
 */
async function activate() {
  if (activation) return activation;
  activation = (async () => {
    const { url } = await getWebAppUrl();
    if (!url) return { ok: false, error: 'NOT_CONFIGURED' };

    const first = await callApi({ action: 'whoami' });
    if (first.ok) { await onConnected(); return first; }

    const win = await chrome.windows.create({ url, type: 'popup', width: 520, height: 680, focused: true });
    let closedByUser = false;
    const onRemoved = (id) => { if (id === win.id) closedByUser = true; };
    chrome.windows.onRemoved.addListener(onRemoved);

    try {
      const deadline = Date.now() + 5 * 60 * 1000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000));
        const r = await callApi({ action: 'whoami' });
        if (r.ok) {
          await new Promise((res) => setTimeout(res, 1200)); // „✅ aktiviert“ kurz zeigen
          if (!closedByUser) chrome.windows.remove(win.id).catch(() => {});
          await onConnected();
          return r;
        }
        if (closedByUser) return { ok: false, error: 'CANCELLED', message: 'Aktivierung abgebrochen.' };
      }
      return { ok: false, error: 'TIMEOUT', message: 'Die Aktivierung hat zu lange gedauert. Bitte nochmal versuchen.' };
    } finally {
      chrome.windows.onRemoved.removeListener(onRemoved);
    }
  })().finally(() => { activation = null; });
  return activation;
}

async function onConnected() {
  await chrome.storage.local.set({ connectedAt: Date.now(), lastSync: 0 });
  syncFolders(true);
  const tabs = await chrome.tabs.query({ url: 'https://mail.google.com/*' });
  for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'connected' }).catch(() => {});
}

// ------------------------------------------------------------ Ordner-Abgleich

// Gmail-Ordner und -Filter der Person abgleichen – höchstens alle 4 Minuten (außer force)
const SYNC_INTERVAL_MS = 4 * 60 * 1000;
let syncRunning = null;
let syncStartedAt = 0;

let syncAgain = false; // während eines laufenden Abgleichs kam eine neue Änderung → danach nochmal

async function syncFolders(force, quick) {
  if (quick) return quickSync();
  const { lastSync = 0 } = await chrome.storage.local.get('lastSync');
  if (!force && Date.now() - lastSync < SYNC_INTERVAL_MS) return { ok: true, skipped: true };
  if (syncRunning && Date.now() - syncStartedAt > 360000) syncRunning = null; // hängt → verwerfen
  if (syncRunning) {
    // Der laufende Abgleich kennt die neue Änderung evtl. noch nicht → direkt danach einen zweiten Durchgang
    if (force) syncAgain = true;
    return syncRunning;
  }
  syncStartedAt = Date.now();
  await chrome.storage.local.set({ lastSync: Date.now() });
  syncRunning = callApi({ action: 'sync' }).then(async (r) => {
    // Läuft gerade schon ein Abgleich (z. B. in einem anderen Tab), das alte Ergebnis behalten
    if (!(r && r.ok && r.data && r.data.busy)) await chrome.storage.local.set({ lastSyncResult: r });
    return r;
  }).finally(() => {
    syncRunning = null;
    if (quickAgain && !quickRunning) { quickAgain = false; quickSync(); }
    if (syncAgain) {
      syncAgain = false;
      syncFolders(true);
    }
  });
  return syncRunning;
}

/** Schneller Abgleich nur der Zuweisungen (nach Zuweisen/Status ändern) – dauert nur wenige Sekunden. */
let quickRunning = null;
let quickAgain = false;
function quickSync() {
  // Läuft gerade ein voller Abgleich, danach nur kurz den schnellen nachschieben (statt eines zweiten vollen)
  if (syncRunning && Date.now() - syncStartedAt > 360000) syncRunning = null; // hängt → verwerfen
  if (syncRunning) { quickAgain = true; return syncRunning; }
  if (quickRunning) { quickAgain = true; return quickRunning; }
  quickRunning = callApi({ action: 'sync', quick: true }).then(async (r) => {
    if (r && r.ok && !(r.data && r.data.busy)) {
      // Ergebnis mit dem letzten vollen Abgleich zusammenführen (z. B. „Senden als“-Status bleibt erhalten)
      const { lastSyncResult } = await chrome.storage.local.get('lastSyncResult');
      const prev = (lastSyncResult && lastSyncResult.ok && lastSyncResult.data) || {};
      await chrome.storage.local.set({ lastSyncResult: { ok: true, data: Object.assign({}, prev, r.data) } });
    }
    return r;
  }).finally(() => {
    quickRunning = null;
    if (quickAgain) { quickAgain = false; quickSync(); }
  });
  return quickRunning;
}

// ------------------------------------------------------------ Nachrichten

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === 'api') {
    callApi(msg.payload).then(sendResponse);
    return true; // asynchrone Antwort
  }
  if (msg.type === 'sync') {
    syncFolders(!!msg.force, !!msg.quick).then(sendResponse);
    return true;
  }
  if (msg.type === 'activate') {
    activate().then(sendResponse);
    return true;
  }
  if (msg.type === 'config') {
    getWebAppUrl().then(sendResponse);
    return true;
  }
  if (msg.type === 'openOptions') {
    chrome.runtime.openOptionsPage();
  }
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== 'install') return;
  const { url } = await getWebAppUrl();
  // Mitarbeiter-Version (URL fest eingebaut): nichts öffnen – die Aktivierung passiert direkt in Gmail.
  // Ohne eingebaute URL (Admin-Version): Einstellungen öffnen.
  if (!url) chrome.runtime.openOptionsPage();
  else {
    const tabs = await chrome.tabs.query({ url: 'https://mail.google.com/*' });
    for (const t of tabs) chrome.tabs.reload(t.id).catch(() => {}); // Gmail neu laden, damit das Panel erscheint
  }
});
