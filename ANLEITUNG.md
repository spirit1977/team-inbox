# Team-Inbox für Gmail

Team-Postfächer wie info@ und fulfillment@ direkt in Gmail: E-Mails zuweisen und weitergeben, Tags setzen,
interne Notizen schreiben und sehen, wer was bearbeitet. Alles läuft in eurem eigenen Google Workspace.
Es gibt keinen externen Server und keine laufenden Kosten.

---

# Für Mitarbeiter

**Nichts installieren, nichts einstellen.** Die Erweiterung kommt automatisch in Chrome.

1. Gmail in Chrome öffnen.
2. Unten rechts erscheint **„Team-Inbox aktivieren“**. Darauf klicken, im Google-Fenster auf **„Zulassen“** klicken.
3. Fertig. Das Fenster schließt sich von selbst, und links erscheinen die Team-Ordner.

Danach zeigt die Team-Inbox einmalig einen kurzen Hinweis, wie man **als info@ antwortet**: zwei Felder ausfüllen
(mit Kopier-Buttons) und am Ende auf „Jetzt bestätigen“ klicken. Den Bestätigungslink sucht die Team-Inbox selbst heraus.

### So arbeitet ihr damit
- **Team-Inbox-Leiste rechts neben jeder Mail** (auf- und zuklappbar wie Gmails Seitenleiste).
  Zugeklappt zeigt ein kleiner Chip neben dem Betreff, wer zuständig ist, z. B. „Ben Müller · 2 Tags · ✎ 1“.
  Ein Klick darauf klappt die Leiste wieder auf. In der Leiste:
  - **Zuweisen oder weitergeben:** einfach den Namen auswählen, fertig. Oder „Niemand“ wählen, dann liegt die Mail wieder nur im Team-Postfach.
  - **Tags:** vorhandene auswählen oder neue anlegen
  - **Interne Notizen** schreiben, die nur das Team sieht
  - **Status** setzen:
    - **Neu**: noch nicht bearbeitet. Die Mail gilt bei allen im Postfach als ungelesen.
    - **Ausstehend**: wir warten auf eine Info, z. B. vom Kunden oder vom Lieferanten.
    - **Geschlossen**: fertig. Die Mail verschwindet bei allen aus dem Posteingang und aus dem Team-Ordner.
      Über die Gmail-Suche und den Reiter „Geschlossen“ in der Übersicht findet man sie weiterhin.
- **Ordner links in Gmail:**
  - **Team/Meine**: alles, was dir zugewiesen ist (aus allen Postfächern). Diese Mails liegen außerdem in deinem Posteingang.
  - **Team/Kollegen/<Name>**: was die Kollegen offen haben – zum Übernehmen, z. B. bei Urlaub.
  - **Team/Postfächer/Info**, **Team/Postfächer/Fulfillment** …: Mails an das Postfach, die noch niemand übernommen hat.
  - **Geschlossen** (pro Postfach) ist links ausgeblendet und über die Suche erreichbar.
- **Senden & schließen:** Im Antwortfenster steht neben „Senden“ der Knopf **„Senden & schließen“**. Er schickt die Antwort und
  setzt die Mail danach auf „Geschlossen“. Über den kleinen Pfeil ▾ gibt es zusätzlich **„Senden, schließen & Zuweisung aufheben“**.
- **Kunde antwortet auf eine ausstehende oder geschlossene Mail:** Der Status springt automatisch auf **Neu**, und die Mail
  landet als ungelesen wieder im Team-Ordner und bei der zuständigen Person im Posteingang. Im Verlauf steht dann
  „Kunde hat geantwortet“. Antworten aus dem Team lösen das nicht aus.
- **Gleichzeitig in derselben Mail:** Oben in der Leiste und am Chip steht, wer die Mail gerade ansieht (👀)
  und wer gerade antwortet (✏️). Fängst du an zu antworten, während jemand anderes schon schreibt, erscheint eine Warnung.
- **Automatisierungen (Regeln):** In den **Optionen der Erweiterung** (Rechtsklick auf das Symbol, dann „Optionen“) unter
  „Automatisierungen“, nur für Admins. Beispiel: „Wenn Betreff enthält *Rechnung* → zuweisen an *Nicole*, Tag *Rechnung*“.
  Regeln greifen bei neu eingehenden Mails, die noch niemand bearbeitet hat, innerhalb weniger Minuten.
- **E-Mail-Vorlagen:** Ebenfalls in den **Optionen** unter „E-Mail-Vorlagen“, für alle im Team. In Gmail dann in der Seitenleiste
  **„Vorlage einfügen“** wählen, und der Text landet in der Antwort. Platzhalter wie *Vorname Kunde* oder *mein Name*
  fügt man per Knopfdruck ein.
- **Symbol der Erweiterung** (oben rechts in Chrome): Übersicht mit den Reitern „Mir / Neu / Ausstehend / Geschlossen“, filterbar nach Postfach und Tag

---

# Für dich als Admin (einmalig, ca. 30 Minuten)

## Schritt 1: Script anlegen (5 Min.)
1. **script.new** im Browser öffnen. Das legt ein neues Apps-Script-Projekt an. Oben links einen Namen vergeben, z. B. „Team-Inbox“.
2. Zahnrad links (**Projekteinstellungen**) öffnen und **„Manifestdatei ‚appsscript.json‘ im Editor anzeigen“** anhaken.
3. Zurück im Editor (`< >`):
   - den Inhalt von `apps-script/appsscript.json` in `appsscript.json` einfügen
   - den Inhalt von `apps-script/Code.gs` in `Code.gs` einfügen
   - speichern (Strg+S)
4. Oben die Funktion **`setup`** auswählen, auf **Ausführen** klicken und die Berechtigungen erlauben.
   Das Script legt die Tabelle **„Team-Inbox Daten“** in deinem Drive selbst an.
5. **Bereitstellen → Neue Bereitstellung → Web-App** wählen und einstellen:
   - Ausführen als: **„Nutzer, der auf die Web-App zugreift“**
   - Zugriff: **„Jeder in *eure-firma.de*“**

   Dann **Bereitstellen** klicken und die **Web-App-URL** kopieren (endet auf `/exec`).

## Schritt 2: Erweiterung bei dir einrichten (5 Min.)
Du brauchst die Erweiterung einmal selbst, um alles einzustellen und das Team-Paket zu erzeugen.
1. Den Ordner `extension` auf deinen Rechner kopieren.
2. In Chrome `chrome://extensions` öffnen, oben rechts den **Entwicklermodus** einschalten und
   **„Entpackte Erweiterung laden“** klicken. Dann den Ordner `extension` auswählen.
3. Die Einstellungen der Erweiterung öffnen: Rechtsklick auf das Symbol, dann **„Optionen“**.
   Dort die Web-App-URL einfügen und **„Speichern & verbinden“** klicken.
   Falls „Team-Inbox aktivieren“ erscheint: klicken und im Google-Fenster **„Zulassen“** wählen.
4. Auf derselben Seite unter **„Team-Postfächer“** auf **„+ Postfach hinzufügen“** klicken:
   - z. B. `Info` / `info@eure-firma.de`
   - die Personen mit Zugriff anhaken
   - **Speichern** klicken

   Dasselbe für Fulfillment. Die Tabelle wird dabei automatisch für das Team freigegeben.
   Mit dem Haken „Willkommens-Mail“ bekommen neue Mitglieder automatisch eine kurze Info.

## Schritt 3: Für das Team bereitstellen (15 Min. + 1–3 Tage Prüfung durch Google)
1. Auf der Einstellungsseite unter **„Für das Team bereitstellen“** auf **„Team-Paket erstellen“** klicken.
   Es wird `team-inbox-fuer-chrome-web-store.zip` heruntergeladen, mit eurer URL schon eingebaut.
2. Das **Chrome Web Store Developer Dashboard** öffnen (chrome.google.com/webstore/devconsole) und dich mit deinem
   Firmenkonto anmelden. Beim ersten Mal kostet die Registrierung einmalig 5 US-Dollar.
3. **„Neuer Artikel“** wählen und die ZIP-Datei hochladen. Die Felder füllst du mit den Texten aus
   `chrome-web-store/STORE-TEXTE.md` aus. Wichtig:
   - Sichtbarkeit **„Privat“ → „Alle Nutzer in eure-firma.de“**
   - Datenschutzerklärung: die Vorlage `chrome-web-store/DATENSCHUTZ.md` als Google Doc veröffentlichen
4. **Zur Überprüfung einreichen.** Google prüft meist innerhalb von 1–3 Werktagen.
5. Danach in der **Admin-Konsole** (admin.google.com) unter **Geräte → Chrome → Apps & Erweiterungen → Nutzer & Browser**
   rechts unten auf **+** und dann **„Aus Chrome Web Store hinzufügen“** klicken. „Team-Inbox“ suchen und die
   Installationsrichtlinie auf **„Installation erzwingen“** setzen, am besten mit „An Symbolleiste anheften“.
6. Optional: den Link zur Erweiterung im Web Store auf der Einstellungsseite eintragen.
   Er wird dann in der Willkommens-Mail mitgeschickt, für den Fall, dass die automatische Installation bei jemandem nicht greift.

Danach kannst du deine eigene Entwicklermodus-Version entfernen. Die Store-Version kommt dann automatisch auch zu dir.

> **Voraussetzung für die automatische Installation:** Die Mitarbeiter sind in **Chrome** mit ihrem Firmenkonto angemeldet,
> also im Chrome-Profil oben rechts, nicht nur in Gmail. Wer das nicht ist, klickt einmal auf den Link aus der Willkommens-Mail
> und dann auf „Zu Chrome hinzufügen“.

---

## Umstieg von Hiver: Was steckt hinter info@ und fulfillment@?
Die Einstellungsseite zeigt es unter jedem Postfach an:

- **✓ Google-Gruppe:** Das ist bei Hiver der häufigste Fall. Du musst nichts weiter tun.
  Mitglieder, die nicht zum Team gehören, lässt die Erweiterung in Ruhe.
- **✗ Eigenes Benutzerkonto:**
  1. In der Admin-Konsole den Nutzer umbenennen, z. B. `info@` in `info-archiv@`. Die alten Mails bleiben dort.
  2. Den dabei automatisch angelegten Alias `info@` beim Nutzer unter „Alternative E-Mail-Adressen“ löschen.
  3. In der Erweiterung erneut speichern.
- **✗ Alias eines Nutzers:** Den Alias in der Admin-Konsole beim Nutzer löschen und in der Erweiterung erneut speichern.

Erst alles einrichten, **dann** Hiver abschalten.

---

## Gut zu wissen
- **Updates:** Neue Version der Erweiterung: in deiner Entwicklerversion die Dateien ersetzen, „Team-Paket erstellen“ klicken
  und die ZIP im Developer Dashboard als neue Version hochladen. Vorher die Versionsnummer in `manifest.json` erhöhen.
  Chrome aktualisiert dann bei allen automatisch. Neue Script-Version: Code einfügen, dann **Bereitstellungen verwalten → Bearbeiten → Neue Version**.
  Die URL bleibt dabei gleich.
- **Alternative zur eingebauten URL:** In der Admin-Konsole kann man bei der Erweiterung unter „Richtlinie für Erweiterungen“ auch
  `{"webAppUrl": {"Value": "https://script.google.com/…/exec"}}` eintragen. Das hat Vorrang vor der eingebauten URL.
- **Zugriff entziehen:** Haken entfernen und speichern. Die Person bekommt dann keine neuen Mails mehr, und ihre Ordner verschwinden.
  Schon erhaltene Mails bleiben bei ihr unter „Alle Nachrichten“.
- **Zuweisen** kann man nur an Mitglieder des jeweiligen Postfachs. Hake dich also bei jedem Postfach selbst mit an.
- **Mehrere Google-Konten im selben Chrome-Profil:** Die Team-Inbox nutzt das zuerst angemeldete Konto.
  Am besten ist das Firmenkonto das erste oder einzige.
- **Wenn Google Gmail umbaut,** kann die Seitenleiste vorübergehend fehlen. Die Team-Ordner funktionieren trotzdem weiter,
  weil sie echte Gmail-Labels sind.
- **„Antwortet gerade“** erkennt die Team-Inbox am geöffneten Antwortfeld in der Mail. Wer die Antwort in einem eigenen
  Fenster schreibt („In neuem Fenster öffnen“), erscheint dort nur als „sieht sich das an“.
- **Status-Änderungen** (ungelesen machen, aus dem Posteingang nehmen) kommen bei den anderen beim nächsten Abgleich an,
  also nach wenigen Minuten. In der Seitenleiste sieht man den neuen Status sofort.
- **Automatisches Wieder-Öffnen** passiert beim regelmäßigen Abgleich, also innerhalb weniger Minuten, solange bei jemandem
  aus dem Postfach Gmail offen ist. Sonst passiert es, sobald das nächste Mal jemand Gmail öffnet.
- **Alle Daten** liegen in der Tabelle „Team-Inbox Daten“ in deinem Drive. Ein Link dazu steht auf der Einstellungsseite.
