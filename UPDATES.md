# Updates

## Script (Backend): automatisch
Dein Team-Inbox-Script enthält nur einen kleinen **Lader** (`apps-script/Code.gs`). Er holt den eigentlichen Code
(`apps-script/app.js`) alle 5 Minuten selbst von GitHub. Jede Änderung hier im Repository ist damit nach spätestens
5 Minuten bei allen live, ohne dass jemand etwas tun muss.

- **Sofort statt nach 5 Minuten:** Im Team-Inbox-Script oben `jetztAktualisieren` auswählen und auf **Ausführen** klicken.
- **GitHub nicht erreichbar:** Die zuletzt geladene Version läuft bis zu 6 Stunden weiter.
- **Neue Berechtigungen** (selten): Dann muss `appsscript.json` einmal von Hand ersetzt und unter
  *Bereitstellen → Bereitstellungen verwalten → Bearbeiten → Neue Version* bereitgestellt werden. Ich sage dann Bescheid.

## Erweiterung
- **Nach der Veröffentlichung im Chrome Web Store:** Neue Versionen lädst du dort hoch (Developer Dashboard → Paket →
  „Neues Paket hochladen“ → „Zur Überprüfung einreichen“), und Chrome verteilt sie automatisch an alle.
  Das fertige Paket baut GitHub bei jeder Änderung selbst: **Actions → „Team-Paket bauen“ → neuester Lauf → Artifacts**.
  Wenn das Hochladen auch automatisch passieren soll, lässt sich das später einrichten (Chrome-Web-Store-Zugangsdaten als GitHub-Secrets).
- **In der Testphase (Entwicklermodus):** Ordner `extension` ersetzen und in `chrome://extensions` auf „Neu laden“ klicken.
