// Team-Inbox – formatierter Text für Vorlagen (Links, fett, kursiv, Listen)
// Wird von den Optionen (Vorlagen bearbeiten) und von der Gmail-Seitenleiste (Vorlage einfügen) genutzt.
// Beim Einfügen aus anderen Programmen bleiben Links, Fett/Kursiv, Absätze und Listen erhalten;
// alles andere (fremde Schriften, Farben, Skripte …) wird entfernt.
(function (root) {
  const KEEP = { A: 1, B: 1, I: 1, U: 1, BR: 1, P: 1, DIV: 1, UL: 1, OL: 1, LI: 1 };
  const RENAME = { STRONG: 'B', EM: 'I' };
  const DROP = { SCRIPT: 1, STYLE: 1, HEAD: 1, META: 1, TITLE: 1, LINK: 1, IFRAME: 1, OBJECT: 1, svg: 1, SVG: 1 };

  const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** Enthält der Text schon HTML (z. B. Links)? Sonst ist es eine ältere, reine Text-Vorlage. */
  function isHtml(s) {
    return /<\/?(a|b|strong|i|em|u|br|p|div|ul|ol|li)\b/i.test(String(s || ''));
  }

  function textToHtml(t) {
    return escape(t).replace(/\r?\n/g, '<br>');
  }

  /** Link-Adresse prüfen und ggf. ergänzen („www.emoose.de“ → „https://www.emoose.de“). */
  function normalizeUrl(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (/^(https?:|mailto:|tel:)/i.test(u)) return u;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u)) return 'mailto:' + u;
    if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(u)) return 'https://' + u;
    return '';
  }

  /** HTML auf erlaubte Formatierungen reduzieren. */
  function clean(html) {
    const doc = new DOMParser().parseFromString('<div id="ti-root">' + String(html || '') + '</div>', 'text/html');
    const src = doc.getElementById('ti-root') || doc.body;
    const out = document.createElement('div');

    const walk = (from, to) => {
      for (const n of Array.from(from.childNodes)) {
        if (n.nodeType === 3) { to.appendChild(document.createTextNode(n.nodeValue)); continue; }
        if (n.nodeType !== 1) continue;
        let tag = n.tagName.toUpperCase();
        if (DROP[tag]) continue;
        if (RENAME[tag]) tag = RENAME[tag];
        // <span style="font-weight:bold"> o. Ä. (z. B. aus Google Docs) → fett/kursiv
        if (tag === 'SPAN' || tag === 'FONT') {
          const st = n.getAttribute('style') || '';
          const bold = /font-weight:\s*(bold|[6-9]00)/i.test(st);
          const italic = /font-style:\s*italic/i.test(st);
          let target = to;
          if (bold) { const b = document.createElement('b'); target.appendChild(b); target = b; }
          if (italic) { const i = document.createElement('i'); target.appendChild(i); target = i; }
          walk(n, target);
          continue;
        }
        if (!KEEP[tag]) { walk(n, to); continue; } // unbekannte Hülle weglassen, Inhalt behalten
        if (tag === 'A') {
          const href = normalizeUrl(n.getAttribute('href'));
          if (!href) { walk(n, to); continue; }
          const a = document.createElement('a');
          a.setAttribute('href', href);
          a.setAttribute('target', '_blank');
          a.setAttribute('rel', 'noopener');
          to.appendChild(a);
          walk(n, a);
          continue;
        }
        const el = document.createElement(tag.toLowerCase());
        to.appendChild(el);
        walk(n, el);
      }
    };
    walk(src, out);
    return out.innerHTML;
  }

  /** Beliebige Vorlage (alt: reiner Text, neu: HTML) als sauberes HTML. */
  function toHtml(s) {
    return isHtml(s) ? clean(s) : textToHtml(s);
  }

  /** Ist nach dem Entfernen aller Formatierungen noch Text übrig? */
  function isEmpty(html) {
    const d = document.createElement('div');
    d.innerHTML = clean(html);
    return !d.textContent.trim();
  }

  root.TIRichText = { isHtml, textToHtml, clean, toHtml, isEmpty, normalizeUrl, escape };
})(typeof self !== 'undefined' ? self : this);
