# open-games

Partyspiele im Browser: jeder spielt am eigenen Handy und tritt per Raumcode bei.

Spiele: Imposter, Circa Imposter, Wer ist der Lügner?, Der Dümmste fliegt.

## Starten

    npm ci
    npm run build
    npm start          # http://127.0.0.1:8796, anders: HOST=… PORT=…

Entwickeln: `npm start` und in einem zweiten Terminal `npm run dev`. Prüfen: `npm test && npm run build`.

## Eigene Wörter

`server/words.json` (Imposter) und `server/questions.json` (übrige Spiele; bei `quiz` steht die richtige Antwort zuerst) bearbeiten, dann Server neu starten.

## Grenzen

Räume liegen nur im Speicher. Für den öffentlichen Betrieb fehlen noch HTTPS (Reverse Proxy) und eine Begrenzung pro Besucher.
