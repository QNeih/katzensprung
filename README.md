# Katzensprung

Live departures and trip planning for Cologne's trams and buses (KVB), with push notifications that tell invited contacts when you set off and arrive.

**[Open the app](https://qneih.github.io/katzensprung/)** (German interface) · [![Deploy](https://github.com/QNeih/katzensprung/actions/workflows/pages.yml/badge.svg)](https://github.com/QNeih/katzensprung/actions/workflows/pages.yml)

<img src="docs/demo.gif" alt="Katzensprung: live departures at a stop, then a planned trip" width="300">

- **What:** an installable web app (PWA): your own stops with live departures (real time, delay, countdown), a trip planner with transfers, and a running trip that sends you a countdown and sends contacts arrival updates.
- **How:** a Cloudflare Worker reads the open but undocumented VRS timetable service, parses its HTML route results into JSON, keeps accounts, contacts and push subscriptions in D1, and runs a cron every minute that sends Web Push.
- **Stack:** React, Vite, Cloudflare Workers and D1, Web Push (VAPID), Google sign-in.

The rest of this README is in German, like the app. The worker is still called `monitor`.

PWA für Live-Abfahrten im KVB-Netz (Köln). React + Vite, deployt über GitHub Pages (jeder Push auf `main`).

## Tabs

- **Haltestelle** (Katze mit Dach): eigene Haltestellen in Köln, anfangs leer, im Gerät gespeichert; Reihenfolge (↑/↓) = Priorität beim Planen. Daneben der Richtungsumschalter (nach Gleis: Alle → Gleis 1 → Gleis 2 …). Abfahrten als Karten: Echtzeit groß, bei Verspätung die Fahrplanzeit durchgestrichen, Countdown in Minuten und Sekunden. Tippen wählt die Fahrt.
- **Sprung** (springende Katze): ohne laufenden Sprung **planen**: Von (Haus-Haltestellen als Chips an/aus, je Ziel gemerkt, sonst die zuletzt gewählte Auswahl, plus „Andere …“, die man ins Haus übernehmen kann) + Ziel (Karte antippen = zurücksetzen) + Wann (Chips „Jetzt“ = Standard, „Bin schon drin“, „Abfahrt ab …“, „Ankunft bis …“; „Bin schon drin“ zeigt blasser die Bahnen, die in den letzten 30 min abgefahren und noch unterwegs sind, die letzte zuerst; die beiden anderen öffnen direkt die Uhrzeit-Auswahl; schafft keine Bahn die Ankunftszeit, die früheste Ankunft) → (dieselbe Bahn ab mehreren Haltestellen nur einmal, ab der oberen im Haus; Karten mit Fahrtdauer; sortiert nach spätester Abfahrt bzw. frühester Ankunft oder wenigsten Umstiegen); Unter „Wohin?“ die 3 häufigsten Ziele als Chips (Häufigkeit mit 14 Tagen Halbwertszeit, ohne Haus-Haltestellen, nur im Gerät). Antippen startet den Sprung. Alternativ im Haus eine Bahn antippen. Laufender Sprung: Haltestellen der Fahrt (die gewählte Verbindung wird mit allen Fahrten und Umstiegen gespeichert und genau so verfolgt, nie durch eine andere ersetzt; findet die Suche sie nicht als Ganzes, wird jede Fahrt einzeln gesucht; fehlt eine Fahrt im Fahrplan, bleibt sie sichtbar mit dem Hinweis „fährt nicht mehr“, eine fehlgeschlagene Suche zählt nicht als fehlend; eine zuletzt mindestens 10 min verspätete Fahrt wird zusätzlich um ihre erwartete Abfahrt gesucht und läuft bis 60 min nach der letzten Sichtung mit dieser Verspätung weiter, eine schon beendete Fahrt vor einem Umstieg auch länger; angemeldet zählt auch, was der Worker zuletzt gesehen hat), Ziel antippen oder frei eingeben (auch mit Umstieg). Kein Rückweg ungefragt: Der Knopf **Rückweg** in der Kopfkarte (vor und nach der Ankunft) öffnet die Bahnen zurück vom Ziel (Schließen ändert nichts). Vorab gewählt wird die Bahn nach der Ankunft der neue Sprung (Ziel = Start), nach der Ankunft startet sie sofort (auch „Von anderer Haltestelle zurück“) und endet still nach der Ankunft. Nach der Ankunft ohne gewählten Rückweg zeigt der Tab nur die Fahrt (Kopfkarte, gefahrene Haltestellen mit Start gestapelt, Ziel).  Kopfkarte bleibt beim Scrollen oben; ↶ darauf beendet den Sprung (6 s „Rückgängig“; danach läuft er weiter, als wäre er nie beendet worden, und schon gesendete Nachrichten kommen nicht noch einmal; solange er beendet ist, gibt es keine Benachrichtigungen und Kontakte sehen ihn nicht; wer eine andere Bahn wählt, beginnt neu). Kontakte einladen als Zeile über den Haltestellen. Setzt sich nach spätestens 48 h selbst zurück.
- **Einstellungen** (Katze mit Zahnrad): Akzentfarbe (Pastell: Rot, Grün, Blau, Lila), dunkles Design (Standard), Google-Login, Benachrichtigungen auf diesem Gerät, Kontakte per E-Mail.

## Benachrichtigungen

Web Push vom Worker (Cron jede Minute), für angemeldete Nutzer mit aktivierten Benachrichtigungen:

- an mich:
  - Countdown bis zur Abfahrt. Android: ab 10 min jede Minute still ersetzt (Zahl auch als App-Badge), einmal mit Ton bei 5 min. iPhone (ersetzt nicht und will zu jedem Push eine Nachricht): bei 5 min, danach nur, wenn sich die Abfahrt um 2+ min verschiebt. Bei höchstens 5 min bis zur Abfahrt gewählt: kein Hinweis bei 5 min.
  - „Nächster Halt“ zum Umsteigen und Aussteigen: sobald die Bahn die Haltestelle davor erreicht hat, spätestens 2 min vor der Ankunft, nie vor der Abfahrt dieser Bahn.
  - Kein „Angekommen“; ein vorab gewählter Rückweg startet still bei der Ankunft und endet ohne Nachricht an mich.
- an eingeladene Kontakte (im Sprung angehakt, müssen die App installiert und sich mit derselben E-Mail angemeldet haben):
  - genau eine Nachricht zum Start: „losgefahren“ bei der Abfahrt oder, wenn erst danach eingeladen, sofort „ist unterwegs“ mit Ankunftszeit; bei einer Bahn, die beim Antippen schon weg war („Bin schon drin“), beim nächsten Cron-Lauf „ist unterwegs“. Eine Einladung vor der Abfahrt sendet nichts.
  - „neue Ankunftszeit“, wenn die Ankunft mindestens 5 min später ist als zuletzt gemeldet; früher sendet nichts.
  - „angekommen“. Auf dem Rückweg nur „ist zurück“.
  - Antippen öffnet „Mitverfolgen“: die Fahrt nur zum Ansehen, aktualisiert sich selbst. Solange ein Kontakt unterwegs ist, zeigt die App eine verschiebbare Blase (Initiale + Ankunft), die am Rand einrastet.

Die Regeln stehen in `src/notifications.js` und `src/arrival.js`; der Worker lädt, sendet und speichert nur.

iPhone: nur als installierte App (Zum Home-Bildschirm, ab iOS 16.4).

Der Schalter „Auf diesem Gerät“ zeigt das echte Push-Abo des Browsers. Beim Abmelden bleibt das Abo erhalten, nur die Zeile beim Worker wird (mit dem noch gültigen Token) entfernt; abgemeldet kommt nichts an. Beim Anmelden und beim Start wird ein vorhandenes Abo automatisch wieder beim Worker eingetragen (auch nach einem Abo-Wechsel durch den Push-Dienst).

## Daten

Alles über den Cloudflare Worker `https://monitor.qneih.workers.dev` (Quelle: `worker/worker.js`), der die offene, aber undokumentierte VRS-Fahrplanauskunft liest und mit CORS weitergibt:

| Endpunkt | Quelle |
| --- | --- |
| `/stops?q=…&koeln=1` | VRS-Haltestellensuche (`ekap-web.vrs.de`, `tx_vrsinfo_ass2_objects`) |
| `/departures?stop=<IFOPT>` | eigener VRS-Abfahrtsmonitor je Haltestelle, beim ersten Abruf angelegt (alle Linien, 50 Abfahrten = VRS-Maximum), ID in D1 |
| `/route?from=&to=&t=` | HTML der VRS-Verbindungsauskunft mit Zwischenhalten und Echtzeit, im Worker zu JSON geparst |
| `/?i=<ID>` | alt: die zwei festen Monitore der Vorversion |
| `/auth/google`, `/me`, `/contacts`, `/push`, `/trip` | Konto (Google-ID-Token → Sitzungstoken), Kontakte, Push-Abos, laufender Sprung; D1-Datenbank `monitor` |
| `/following` | laufende Fahrten von Kontakten, zu denen ich eingeladen bin (Blase; ohne Rückwege) |
| `/follow?owner=` | Fahrt eines Kontakts mitverfolgen (nur bestätigte, eingeladene Kontakte); Ziel der Kontakt-Benachrichtigungen (`?follow=` öffnet die Ansicht in der App) |
| `/contacts/accept`, `/contacts/decline`, `/contacts/act` | Kontaktanfragen beantworten (in der App oder per Knopf in der Benachrichtigung). Kontakte gelten erst, wenn beide Seiten bestätigt haben |
| `POST /tick` | Cron-Schritt sofort ausführen (Test) |

Jede Antwort enthält `now` (Serverzeit), damit die App eine falsch gehende Handyuhr ausgleicht. Der Worker nimmt nur VRS-Haltestellen-IDs an (kein offener Proxy).

Bekannte Eigenheiten: VRS liefert abwechselnd zwei leicht verschiedene Datenstände; die App lässt eine einmal gesehene Echtzeit nicht wieder verschwinden. Ändert VRS sein HTML, bricht `/route` (Parser in `parseRoutes`).

Worker deployen: automatisch bei jedem Push auf `main`, der `worker/` oder `src/` ändert (Workflow „Deploy worker“, Wrangler mit `wrangler.toml`; braucht das Repo-Secret `CLOUDFLARE_API_TOKEN`). Von Hand: `npx wrangler deploy`. Bindings: `DB` (D1 `monitor`), `VAPID_PUBLIC`, `GOOGLE_CLIENT_ID` (Klartext, in `wrangler.toml`), `VAPID_PRIVATE`, `SESSION_SECRET` (Secrets, nur im Dashboard); Cron `* * * * *`.

## Entwicklung

```
npm install
npm run dev      # http://localhost:5173
npm test         # Vitest
npm run build    # nach dist/
npm run demo-gif # docs/demo.gif mit Live-Daten im installierten Chrome aufnehmen
```

Jeder Pull Request führt Tests und Build aus, ohne Deploy (`.github/workflows/test.yml`).

Service Worker (`public/sw.js`): immer zuerst Netz, Cache nur offline; Abfahrten nie.

Update-Hinweis: jeder Build schreibt `version.json` (Commit-Kürzel) und trägt dieselbe Version in den Code ein. Die App prüft beim Start, beim Zurückkehren und alle 15 min; ist online eine andere Version, erscheint „Neue Version verfügbar · Aktualisieren“ (lädt neu).
