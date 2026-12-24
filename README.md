# open-games

Partyspiele im Browser: jeder spielt am eigenen Handy und tritt per Raumcode bei.

Spiele: Imposter, Circa Imposter, Wer ist der Lügner?, Der Dümmste fliegt.

## Starten

    npm ci
    npm run build
    npm start          # http://127.0.0.1:8796, anders: HOST=… PORT=…

Alleine testen: `TEST_BOTS=1 npm start`, dann in der Lobby Testspieler hinzufügen (nicht öffentlich einschalten).

Entwickeln: `npm start` und in einem zweiten Terminal `npm run dev`. Prüfen: `npm test && npm run build`.

## Eigene Wörter

`server/words.json` (Imposter: je Wort ein Hilfswort für den Imposter) und `server/questions.json` (übrige Spiele; bei `quiz` steht die richtige Antwort zuerst) bearbeiten, dann Server neu starten.

## Grenzen

Räume liegen nur im Speicher, ein Neustart beendet alle.

## Öffentlich betreiben

Hinter einem Reverse Proxy mit HTTPS (Caddy im Container `proxy`). `PROXY_IP` auf dessen Adresse setzen, sonst zählen alle Besucher als einer. `TEST_BOTS` weglassen. Starten und aktualisieren: `docker compose up -d --build` (beendet laufende Räume).
