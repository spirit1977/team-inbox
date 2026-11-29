# Texte für den Chrome Web Store (zum Kopieren)

Alles, was das Developer Dashboard beim Hochladen abfragt. Die Texte einfach in die passenden Felder kopieren.

---

## Tab „Store-Eintrag“

**Beschreibung**

> Team-Inbox für unser Unternehmen: Gemeinsame Postfächer wie info@ und fulfillment@ direkt in Gmail.
> E-Mails im Team zuweisen und weitergeben, Tags setzen, interne Notizen schreiben und sehen, wer was gerade bearbeitet.
> Nur für Mitarbeiter unseres Unternehmens.

**Kategorie:** Arbeitsablauf & Planung (bzw. „Produktivität“)
**Sprache:** Deutsch
**Symbol (128×128):** `extension/icons/icon128.png`
**Screenshot (1280×800):** `chrome-web-store/screenshot-1280x800.png`

---

## Tab „Datenschutz“

**Einziger Zweck (Single purpose)**

> Die Erweiterung ergänzt Gmail um Funktionen für die Teamarbeit: E-Mails zuweisen, Tags und interne Notizen. Außerdem verwaltet sie gemeinsame Team-Postfächer.

**Begründung der Berechtigungen**

| Berechtigung | Begründung (kopieren) |
|---|---|
| `storage` | Speichert Einstellungen der Erweiterung lokal, z. B. den Zeitpunkt des letzten Abgleichs und ausgeblendete Hinweise. |
| Host `mail.google.com` | Zeigt in Gmail die Leiste für Zuweisung, Tags und Notizen an und markiert E-Mails in der Liste. |
| Host `script.google.com`, `script.googleusercontent.com` | Kommuniziert mit dem unternehmenseigenen Google Apps Script, in dem Zuweisungen, Tags und Notizen gespeichert werden. |

**Remote-Code:** Nein, die Erweiterung verwendet keinen Remote-Code.

**Datennutzung:** Ankreuzen:
- „Personenbezogene Kommunikation“ (E-Mail-Betreff und Absender werden zur Zuordnung gespeichert)
- „Websiteinhalte“

Dann alle drei Bestätigungen anhaken (kein Verkauf, keine Nutzung für andere Zwecke, keine Kreditwürdigkeit).

**URL der Datenschutzerklärung:** Siehe `DATENSCHUTZ.md`. Diese Datei als Google Doc anlegen,
„Datei → Freigeben → Im Web veröffentlichen“ wählen und den Link hier eintragen. Alternativ auf GitHub veröffentlichen.

---

## Tab „Vertrieb“ (Distribution)

- **Sichtbarkeit:** **Privat**
- Darunter: **„Alle Nutzer in *eure-firma.de*“** (nicht „Vertrauenswürdige Tester“)
- **Regionen:** alle

Dann **„Zur Überprüfung einreichen“**. Die Prüfung dauert meist 1–3 Werktage.
