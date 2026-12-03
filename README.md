# Štístkař Stream

Soukromý stream pro jednoho streamera a dva diváky, s chatem. Obraz jde přímo
z tvého zařízení k divákům (WebRTC), takže nepotřebuješ placený server.

## Co je v repozitáři

| Složka | Co to je |
|---|---|
| `web/index.html` | Stránka pro diváky (video + chat) |
| `web/vysilac.html` | Vysílač pro PC prohlížeč (obrazovka nebo kamera) |
| `web/config.js` | **Všechna nastavení** – jméno, počet diváků, kvalita, TURN |
| `android/` | Aplikace pro Android, která umí streamovat obrazovku mobilu |
| `.github/workflows/` | Automatické sestavení aplikace a zveřejnění webu |

## Jednorázové nastavení

1. **Zapni GitHub Pages:** v repozitáři *Settings → Pages → Source* vyber **GitHub Actions**.
   Pak v záložce *Actions* spusť znovu workflow „Web pro diváky“.
   Stránka pro diváky pak poběží na `https://kushovencze.github.io/Stream/`.
2. **TURN server (důležité na mobilních datech):** zaregistruj se zdarma na
   [metered.ca](https://www.metered.ca/stun-turn), vytvoř aplikaci a zkopíruj
   adresu *API URL* (obsahuje `apiKey`). Vlož ji do `web/config.js` do
   `TURN_CREDENTIALS_URL`. Bez toho se diváci na některých sítích nepřipojí.
3. **Aplikace:** po každé změně se sama sestaví. Stáhneš ji v *Releases →
   „Aplikace Štístkař Stream (nejnovější)“ → StistkarStream.apk*. V mobilu
   povol instalaci z neznámých zdrojů.

## Jak streamovat z mobilu

1. Otevři aplikaci **Štístkař Stream**, povol mikrofon a oznámení.
2. Klepni na **Poslat odkaz** a pošli ho divákům.
3. Zdroj nech na **Obrazovka mobilu** a klepni na **Spustit stream**.
   Android se zeptá na nahrávání obrazovky – potvrď.
4. Teď můžeš přepnout do jiné aplikace. Zprávy z chatu ti chodí jako oznámení.
5. Stream ukončíš v aplikaci nebo tlačítkem **Ukončit** v oznámení.

**Xiaomi / HyperOS:** v nastavení aplikace dej *Spořič baterie → Bez omezení*
a zapni *Automatické spuštění*, jinak ji systém může na pozadí uspat.

## Z počítače

Otevři `https://kushovencze.github.io/Stream/vysilac.html`, vyber
**Obrazovka** a spusť stream.

## Poznámky

- Zvuk: posílá se mikrofon. Zvuk her/aplikací z mobilu zatím ne.
- Na mobilních datech dává 1 divák zhruba 0,5 GB za hodinu (při 1200 kb/s).
  Šetřit můžeš snížením `MAX_BITRATE_KBPS` v `config.js`.
- Odkaz pro diváky je pořád stejný (kód se uloží v aplikaci).
