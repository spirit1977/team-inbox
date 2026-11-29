/**
 * Team-Inbox – Updater
 *
 * Schaltet neuen Code automatisch live: GitHub schickt bei jeder Änderung den neuen
 * Script-Code hierher, der Updater spielt ihn ins Team-Inbox-Script ein und aktualisiert
 * die bestehende Web-App-Bereitstellung (die URL bleibt gleich).
 *
 * Läuft nur in deinem (Admin-)Konto. Die Mitarbeiter haben damit nichts zu tun.
 *
 * Einrichtung: siehe UPDATES.md im Repository.
 * Skripteigenschaften (Projekteinstellungen → Skripteigenschaften):
 *   MAIN_SCRIPT_ID  – Skript-ID des Team-Inbox-Scripts (dort unter Projekteinstellungen)
 *   WEB_APP_URL     – die Web-App-URL des Team-Inbox-Scripts (endet auf /exec)
 *   DEPLOY_SECRET   – wird von setup() automatisch erzeugt
 */

const API = 'https://script.googleapis.com/v1';

/** Einmal im Editor ausführen: prüft alles und zeigt das Geheimnis für GitHub an. */
function setup() {
  const p = PropertiesService.getScriptProperties();
  const cfg = config_();
  const project = api_('get', '/projects/' + cfg.scriptId);
  api_('get', '/projects/' + cfg.scriptId + '/deployments/' + cfg.deploymentId);
  if (!p.getProperty('DEPLOY_SECRET')) {
    p.setProperty('DEPLOY_SECRET', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  }
  console.log(
    '✅ Alles bereit. Verbunden mit dem Script „' + project.title + '“.\n\n' +
    'Für GitHub (Settings → Secrets and variables → Actions → New repository secret):\n' +
    '  UPDATER_SECRET = ' + p.getProperty('DEPLOY_SECRET') + '\n\n' +
    'Danach diesen Updater als Web-App bereitstellen (Ausführen als: Ich, Zugriff: Jeder) und die URL als UPDATER_URL eintragen.'
  );
}

/** Kurzer Statuscheck im Browser. */
function doGet() {
  return json_({ ok: true, service: 'team-inbox-updater' });
}

/** Wird von GitHub aufgerufen. */
function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const secret = PropertiesService.getScriptProperties().getProperty('DEPLOY_SECRET');
    if (!secret || !safeEqual_(String(body.secret || ''), secret)) {
      return json_({ ok: false, error: 'Nicht berechtigt.' });
    }
    return json_(Object.assign({ ok: true }, deploy_(body.files, String(body.description || 'Update von GitHub').slice(0, 300))));
  } catch (err) {
    return json_({ ok: false, error: (err && err.message) || String(err) });
  }
}

function deploy_(files, description) {
  if (!Array.isArray(files) || !files.length) throw new Error('Keine Dateien übergeben.');
  const allowed = { Code: 'SERVER_JS', appsscript: 'JSON' };
  files.forEach(f => {
    if (allowed[f.name] !== f.type || typeof f.source !== 'string') throw new Error('Unerwartete Datei: ' + f.name);
  });
  const cfg = config_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    api_('put', '/projects/' + cfg.scriptId + '/content', {
      files: files.map(f => ({ name: f.name, type: f.type, source: f.source })),
    });
    const version = api_('post', '/projects/' + cfg.scriptId + '/versions', { description: description });
    api_('put', '/projects/' + cfg.scriptId + '/deployments/' + cfg.deploymentId, {
      deploymentConfig: {
        scriptId: cfg.scriptId,
        versionNumber: version.versionNumber,
        manifestFileName: 'appsscript',
        description: description,
      },
    });
    return { version: version.versionNumber };
  } finally {
    lock.releaseLock();
  }
}

function config_() {
  const p = PropertiesService.getScriptProperties();
  const scriptId = String(p.getProperty('MAIN_SCRIPT_ID') || '').trim();
  const url = String(p.getProperty('WEB_APP_URL') || '').trim();
  if (!scriptId || !url) {
    throw new Error('Bitte unter Projekteinstellungen → Skripteigenschaften MAIN_SCRIPT_ID und WEB_APP_URL eintragen.');
  }
  const m = url.match(/\/s\/([A-Za-z0-9_-]+)\/exec/);
  if (!m) throw new Error('WEB_APP_URL sieht nicht richtig aus – sie muss auf /exec enden.');
  return { scriptId: scriptId, deploymentId: m[1] };
}

function api_(method, path, payload) {
  const res = UrlFetchApp.fetch(API + path, {
    method: method,
    contentType: 'application/json',
    payload: payload ? JSON.stringify(payload) : undefined,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code >= 300) {
    if (/has not been used|is disabled|SERVICE_DISABLED/i.test(text)) {
      throw new Error('Die „Apps Script API“ ist im verknüpften Google-Cloud-Projekt noch nicht aktiviert (siehe UPDATES.md, Schritt B).');
    }
    if (/User has not enabled the Apps Script API/i.test(text)) {
      throw new Error('Bitte unter script.google.com/home/usersettings die „Google Apps Script API“ einschalten.');
    }
    if (code === 404) throw new Error('Nicht gefunden – stimmen MAIN_SCRIPT_ID und WEB_APP_URL? (' + path + ')');
    throw new Error('Apps Script API meldet ' + code + ': ' + text.slice(0, 300));
  }
  return text ? JSON.parse(text) : {};
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
