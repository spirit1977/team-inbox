# Team-Inbox für Gmail

Team-Postfächer (info@, fulfillment@ …) direkt in Gmail: zuweisen und weitergeben, Status (Neu / Ausstehend / Geschlossen),
Tags, interne Notizen und Kollisionsschutz („Ben antwortet gerade“).

| Ordner | Inhalt |
|---|---|
| `extension/` | Chrome-Erweiterung |
| `apps-script/` | Backend: `app.js` (der eigentliche Code) und `Code.gs` (Lader, holt `app.js` automatisch von GitHub) |
| `chrome-web-store/` | Texte, Datenschutzerklärung und Screenshot für den Store |
| `.github/workflows/live.yml` | Baut bei jeder Änderung das Team-Paket für den Chrome Web Store |

- **Einrichtung:** [ANLEITUNG.md](ANLEITUNG.md)
- **Updates:** [UPDATES.md](UPDATES.md)
