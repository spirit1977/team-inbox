/**
 * Team-Inbox – Lader
 *
 * Dieses kleine Script holt den eigentlichen Team-Inbox-Code automatisch von GitHub
 * (apps-script/app.js). Dadurch sind Updates nach spätestens 5 Minuten bei allen live –
 * hier im Script muss dafür nie wieder etwas geändert werden.
 *
 * Fällt GitHub einmal aus, läuft die zuletzt geladene Version (bis zu 6 Stunden) weiter.
 */

const APP_URL = 'https://raw.githubusercontent.com/spirit1977/team-inbox/main/apps-script/app.js';
const FRESH_SECONDS = 300;      // so oft wird nach Updates geschaut
const BACKUP_SECONDS = 21600;   // so lange läuft die letzte Version weiter, falls GitHub nicht erreichbar ist

function doGet(e) {
  try { return app_().doGet(e); } catch (err) { return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">Team-Inbox: ' + String(err.message || err).replace(/</g, '&lt;') + '</p>'); }
}

function doPost(e) {
  try {
    return app_().doPost(e);
  } catch (err) {
    // Immer als JSON antworten – sonst hält die Erweiterung das für „nicht angemeldet“
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err.message || err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

/** Einmal im Editor ausführen (wie bisher): richtet die Tabelle ein. */
function setup() { return app_().setup(); }

/** Im Editor ausführen, um ein Update sofort statt nach 5 Minuten zu holen. */
function jetztAktualisieren() {
  CacheService.getScriptCache().remove('app:fresh:n');
  app_();
  console.log('✅ Neueste Version geladen.');
}

let loadedApp_ = null;

function app_() {
  if (loadedApp_) return loadedApp_;
  const cache = CacheService.getScriptCache();
  let code = getChunked_(cache, 'app:fresh');
  if (!code) {
    try {
      const res = UrlFetchApp.fetch(APP_URL + '?v=' + Math.floor(Date.now() / 60000), { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) throw new Error('GitHub antwortet mit Status ' + res.getResponseCode());
      code = res.getContentText();
      if (code.indexOf('TEAM_INBOX_APP') < 0) throw new Error('Unerwarteter Inhalt');
      putChunked_(cache, 'app:fresh', code, FRESH_SECONDS);
      putChunked_(cache, 'app:backup', code, BACKUP_SECONDS);
    } catch (err) {
      code = getChunked_(cache, 'app:backup');
      if (!code) throw new Error('Der Team-Inbox-Code konnte nicht von GitHub geladen werden (' + err.message + ').');
    }
  }
  loadedApp_ = new Function(code + '\n;return { doGet: doGet, doPost: doPost, setup: setup };')();
  return loadedApp_;
}

// Der Cache fasst max. 100 KB pro Eintrag – größere Texte in Stücke teilen.
function putChunked_(cache, key, text, seconds) {
  const size = 90000;
  const parts = {};
  let n = 0;
  for (let i = 0; i < text.length; i += size) parts[key + ':' + (n++)] = text.slice(i, i + size);
  parts[key + ':n'] = String(n);
  cache.putAll(parts, seconds);
}

function getChunked_(cache, key) {
  const n = Number(cache.get(key + ':n'));
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(key + ':' + i);
  const parts = cache.getAll(keys);
  let text = '';
  for (let i = 0; i < n; i++) {
    if (parts[key + ':' + i] == null) return null;
    text += parts[key + ':' + i];
  }
  return text;
}
