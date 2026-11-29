# Automatische Updates einrichten (einmalig, ca. 15 Minuten)

Danach gilt: **Jede Änderung auf GitHub (`main`) geht automatisch live.**
- **Script:** neue Version ist nach ca. 1 Minute aktiv, die URL bleibt gleich.
- **Erweiterung:** Das fertige Team-Paket wird automatisch gebaut. Sobald der Chrome-Web-Store-Zugang eingerichtet ist (Teil F),
  wird es dort auch automatisch hochgeladen, und Chrome verteilt es an alle.

---

## A) Apps Script API einschalten (30 Sekunden)
**script.google.com/home/usersettings** öffnen → **Google Apps Script API** auf **An** stellen.

## B) Nur falls nötig: Google-Cloud-Projekt für den Updater (5 Min.)
**Überspringen und erst bei C weitermachen.** Diesen Schritt brauchst du nur, wenn `setup` in C4 meldet, dass die
„Apps Script API“ im Cloud-Projekt nicht aktiviert ist. Dann dieses kleine, kostenlose Cloud-Projekt anlegen und in C2 verknüpfen.
1. **console.cloud.google.com** öffnen und oben auf die Projektauswahl → **Neues Projekt** klicken.
   Name: `team-inbox-updater` → **Erstellen**. Danach dieses Projekt oben auswählen.
2. Links **APIs & Dienste → Bibliothek** wählen, nach **„Apps Script API“** suchen und auf **Aktivieren** klicken.
3. Links **APIs & Dienste → OAuth-Zustimmungsbildschirm** (bzw. „Google Auth Platform“) → **Jetzt starten** wählen:
   - App-Name: `Team-Inbox Updater`, Support-E-Mail: deine Adresse
   - Zielgruppe: **Intern**
   - Kontakt-E-Mail: deine Adresse → **Erstellen**
4. Oben links auf **☰ → Cloud-Übersicht → Dashboard** gehen und die **Projektnummer** kopieren (nur Ziffern).

## C) Updater-Script anlegen (5 Min.)
1. **script.new** öffnen und das Projekt **„Team-Inbox Updater“** nennen.
2. Unter **Zahnrad (Projekteinstellungen)**:
   - Haken bei **„Manifestdatei ‚appsscript.json‘ im Editor anzeigen“** setzen.
   - Nur falls du B gemacht hast: unter **Google Cloud-Projekt** auf **Projekt ändern** klicken, die Projektnummer aus B4 einfügen und **Projekt festlegen** wählen.
   - Unter **Skripteigenschaften** zwei Einträge hinzufügen:
     | Eigenschaft | Wert |
     |---|---|
     | `MAIN_SCRIPT_ID` | Die **Skript-ID** deines Team-Inbox-Scripts. Im Team-Inbox-Script unter Projekteinstellungen → „IDs“ → Skript-ID kopieren. |
     | `WEB_APP_URL` | Die Web-App-URL deines Team-Inbox-Scripts (endet auf `/exec`) |
3. Im Editor (`< >`):
   - `appsscript.json` durch den Inhalt von `updater/appsscript.json` ersetzen
   - `Code.gs` durch den Inhalt von `updater/Updater.gs` ersetzen
   - Mit Strg+S speichern.
4. Oben **`setup`** auswählen, auf **Ausführen** klicken und dann **Zulassen**.
   Im Protokoll steht danach **„✅ Alles bereit“** und eine lange Zeichenkette hinter `UPDATER_SECRET =`. Diese kopieren.
5. **Bereitstellen → Neue Bereitstellung → Web-App** wählen:
   - Ausführen als: **Ich**
   - Zugriff: **Jeder**

   Dann **Bereitstellen** klicken und die URL kopieren.
   > Falls „Jeder“ nicht angeboten wird: In der Admin-Konsole unter Apps → Google Workspace → Drive und Docs →
   > Freigabeeinstellungen muss die Freigabe nach außen erlaubt sein. Der Updater ist trotzdem geschützt,
   > denn ohne das Geheimnis aus C4 macht er nichts.

## D) GitHub einrichten (2 Min.)
Im Repository **team-inbox** auf **Settings → Secrets and variables → Actions** gehen:
- Reiter **Secrets** → **New repository secret**, zweimal:
  - `UPDATER_URL` = URL aus C5
  - `UPDATER_SECRET` = Zeichenkette aus C4
- Reiter **Variables** → **New repository variable**:
  - `WEB_APP_URL` = Web-App-URL deines Team-Inbox-Scripts (dieselbe wie in C2)

## E) Testen
Im Repository auf **Actions → „Live schalten“ → Run workflow** klicken.
Nach ca. 1 Minute sollte bei „script“ **„✅ Script ist live“** stehen. Unter „Artifacts“ liegt das fertige Team-Paket zum Herunterladen.

---

## F) Später: Chrome Web Store automatisch (nach der ersten Veröffentlichung)
Die allererste Veröffentlichung im Chrome Web Store machst du von Hand (siehe ANLEITUNG.md, Schritt 3).
Danach kann GitHub jedes Update selbst hochladen. Dafür sind vier weitere Secrets nötig
(`CWS_EXTENSION_ID`, `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`). Sag Bescheid, wenn es so weit ist,
dann führe ich dich durch.

Bis dahin gilt für die Erweiterung: Das Team-Paket aus „Artifacts“ herunterladen, entpacken, den Ordner ersetzen und in
`chrome://extensions` auf „Neu laden“ klicken. Das betrifft nur die Testphase.

---

## Gut zu wissen
- **Was „live“ heißt:** Script-Änderungen wirken sofort für alle. Erweiterungs-Updates verteilt Chrome nach Googles Prüfung
  automatisch, meist innerhalb von Stunden bis 1–2 Tagen.
- **Neue Berechtigungen:** Braucht ein Update neue Berechtigungen, zeigt die Team-Inbox in Gmail einmal
  „Team-Inbox aktivieren“, dann einmal „Zulassen“ klicken.
- **Zurückrollen:** Im Team-Inbox-Script unter Bereitstellen → Bereitstellungen verwalten → Bearbeiten eine ältere Version wählen.
- **Grenze:** Google erlaubt bis zu 200 Script-Versionen pro Projekt. Das reicht für sehr lange Zeit, weil nur Änderungen am Script
  eine neue Version erzeugen.
