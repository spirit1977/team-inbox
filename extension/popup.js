const listEl = document.getElementById('list');
let data = null;
let tab = 'mine';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function nameOf(email) {
  if (!email) return '';
  const m = data.team.find((t) => t.email === String(email).toLowerCase());
  return (m && m.name) || String(email).split('@')[0];
}
function initials(email) {
  const p = nameOf(email).split(/[\s._-]+/).filter(Boolean);
  return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
}
function colorOf(email) {
  let h = 0;
  for (const c of String(email)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 55% 40%)`;
}
function fmt(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function tagStyle(tag) {
  let h = 0;
  for (const c of String(tag).toLowerCase()) h = (h * 37 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  return `background:hsl(${hue} 70% 92%);color:hsl(${hue} 55% 28%);border-color:hsl(${hue} 50% 78%)`;
}
function inboxName(address) {
  const ib = (data.inboxes || []).find((i) => i.address === address);
  return ib ? ib.name : '';
}
function linkFor(r) {
  if (r.key.startsWith('thread:')) return 'https://mail.google.com/mail/u/0/#all/' + r.key.slice(7);
  return 'https://mail.google.com/mail/u/0/#search/rfc822msgid%3A' + encodeURIComponent(r.key);
}

async function openInGmail(url) {
  const tabs = await chrome.tabs.query({ url: 'https://mail.google.com/*' });
  if (tabs.length) {
    await chrome.tabs.update(tabs[0].id, { url, active: true });
    await chrome.windows.update(tabs[0].windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
  window.close();
}

function render() {
  if (!data) return;
  const me = String(data.me).toLowerCase();
  const inboxFilter = document.getElementById('inbox').value;
  const recs = data.records.filter((r) => {
    if (!r.assignee && !r.noteCount && !(r.tags || []).length) return false;
    const tagFilter = document.getElementById('tag').value;
    if (tagFilter && !(r.tags || []).includes(tagFilter)) return false;
    if (inboxFilter === '-' && r.inbox) return false;
    if (inboxFilter && inboxFilter !== '-' && r.inbox !== inboxFilter) return false;
    const st = ['neu', 'ausstehend', 'geschlossen'].includes(r.status) ? r.status : 'neu';
    if (tab === 'mine') return st !== 'geschlossen' && r.assignee.toLowerCase() === me;
    return st === tab;
  });
  if (!recs.length) {
    listEl.innerHTML = `<div class="empty">${tab === 'mine' ? 'Dir ist gerade nichts zugewiesen. 🎉' : 'Keine Mails mit diesem Status.'}</div>`;
    return;
  }
  listEl.innerHTML = recs.map((r, i) => `
    <div class="item ${r.status === 'geschlossen' ? 'done' : ''}" data-i="${i}">
      ${r.assignee
        ? `<div class="avatar" style="background:${colorOf(r.assignee)}" title="${esc(nameOf(r.assignee))}">${esc(initials(r.assignee))}</div>`
        : '<div class="avatar none" title="Nicht zugewiesen">–</div>'}
      <div class="main">
        <div class="subject"><span class="st st-${esc(r.status || 'neu')}">${{ neu: 'Neu', ausstehend: 'Ausstehend', geschlossen: 'Geschlossen' }[r.status] || 'Neu'}</span>${inboxName(r.inbox) ? `<span class="chip">${esc(inboxName(r.inbox))}</span>` : ''}${esc(r.subject || '(kein Betreff)')}</div>
        <div class="meta">${esc(r.from)}</div>
        ${(r.tags || []).length ? `<div>${r.tags.map((t) => `<span class="tag" style="${tagStyle(t)}">${esc(t)}</span>`).join('')}</div>` : ''}
        <div class="meta">${r.assignee ? esc(nameOf(r.assignee)) : 'nicht zugewiesen'} · ${esc(fmt(r.updatedAt))}${r.noteCount ? ` · ✎ ${r.noteCount}` : ''}</div>
      </div>
    </div>`).join('');
  listEl.querySelectorAll('.item').forEach((el) => {
    el.onclick = () => openInGmail(linkFor(recs[Number(el.dataset.i)]));
  });
}

document.querySelectorAll('.tabs button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    tab = b.dataset.tab;
    render();
  };
});
document.getElementById('opts').onclick = () => chrome.runtime.openOptionsPage();

chrome.runtime.sendMessage({ type: 'api', payload: { action: 'list' } }, (r) => {
  if (r && r.error === 'AUTH') {
    listEl.innerHTML = `<div class="empty"><p>Die Team-Inbox ist noch nicht aktiviert.</p>
      <button id="act" class="act">Team-Inbox aktivieren</button>
      <p class="hint" id="actHint"></p></div>`;
    document.getElementById('act').onclick = () => {
      document.getElementById('actHint').textContent = 'Ein Google-Fenster öffnet sich – bitte dort auf „Zulassen“ klicken.';
      chrome.runtime.sendMessage({ type: 'activate' });
    };
    return;
  }
  if (!r || !r.ok) {
    listEl.innerHTML = `<div class="error">${esc((r && (r.message || r.error)) || 'Fehler')}</div>`;
    return;
  }
  data = r.data;
  const sel = document.getElementById('inbox');
  sel.innerHTML = '<option value="">Alle Postfächer</option>' +
    (data.inboxes || []).map((i) => `<option value="${esc(i.address)}">${esc(i.name)} (${esc(i.address)})</option>`).join('') +
    '<option value="-">Persönliche Mails</option>';
  sel.onchange = render;
  const tagSel = document.getElementById('tag');
  tagSel.innerHTML = '<option value="">Alle Tags</option>' + (data.tags || []).map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
  tagSel.onchange = render;
  render();
});
