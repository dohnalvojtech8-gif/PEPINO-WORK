# Slabikář

Zápisník na psaní textů do beatu. Podle tempa a žánru ukazuje, kolik slabik patří do každého taktu
a na kterou dobu, a napsaný text barevně rozdělí na slabiky. K beatu jde nahrát hlas, záběry upravit
a hotovou skladbu uložit jako MP3 nebo WAV.

Statická aplikace bez sestavení, vše je v `public/`.

- `npm start` spustí aplikaci na http://localhost:8080
- `npm test` spustí testy dělení slabik, rozložení taktu a zjišťování tempa

| Soubor | Co dělá |
| --- | --- |
| `syllables.js` | dělení češtiny na slabiky |
| `flow.js` | žánry a výpočet počtu slabik na takt a dobu |
| `tempo.js` | tempo z nahraného souboru a z ťukání |
| `sources.js` | vložené přehrávače YouTube a Spotify |
| `engine.js` | přehrávání beatu s hlasem, nahrávání a uložení skladby |
| `recorder-worklet.js` | snímání mikrofonu přesně podle hodin zvuku |
| `drums.js` | hotové sady a vykreslení beatu |
| `sounds.js` | galerie zvuků; původ a licence v `sounds/CREDITS.md` |
| `rhythm.js` | role zvuků a navržený rytmus podle žánru |
| `stretch.js` | přizpůsobení smyček tempu beze změny výšky |
| `mp3.js`, `mp3-worker.js` | zápis do MP3 na pozadí |
| `wav.js` | zápis do WAV |
| `store.js` | ukládání v prohlížeči |
| `app.js` | studio a přepínání stran |
| `live.js` | živý text, který se vybarvuje podle beatu |
| `pages.js` | hlavní strana a seznamy vokálů, beatů, skladeb a textů |
| `ui.js` | společné drobnosti obrazovek |

## Odkud se bere tempo

- **Nahraný soubor:** aplikace tempo spočítá sama.
- **YouTube:** pravidla zakazují stahovat a oddělovat zvuk, takže se tempo vyťuká k přehrávači.
- **Spotify:** tempo a analýza skladeb nejsou pro nové aplikace dostupné od 27. 11. 2024, takže se také vyťuká.

Hlas jde spojit jen s nahraným souborem nebo vestavěným beatem, protože zvuk z YouTube a Spotify aplikace
číst nesmí.

Texty, záběry a nahrané beaty zůstávají jen v prohlížeči daného zařízení.

## Cizí kód

`public/vendor/lamejs` je nezměněný [@breezystack/lamejs 1.2.7](https://www.npmjs.com/package/@breezystack/lamejs) (LGPL-3.0).
