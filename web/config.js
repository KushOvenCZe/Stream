// ===== Nastavení streamu =====
// Tady měníš všechno, co potřebuješ. Zbytek kódu neřeš.

window.STREAM_CONFIG = {
  // Jméno, které uvidí diváci nahoře.
  STREAMER_NAME: "Štístkař",

  // Kolik diváků se může připojit najednou.
  MAX_VIEWERS: 2,

  // Adresa stránky pro diváky (GitHub Pages). Aplikace v mobilu ji používá
  // pro odkaz, který pošleš divákům.
  VIEWER_URL: "https://kushovencze.github.io/Stream/",

  // Maximální datový tok videa na jednoho diváka (kb/s).
  // Vysoký strop = plná kvalita, když to linka dovolí. Obraz se nikdy
  // nezmenšuje – na slabé lince radši klesnou snímky než ostrost.
  MAX_BITRATE_KBPS: 8000,
  // Minimum na jednoho diváka. Vysoké minimum drží ostrost, ale u dvou diváků
  // na slabší lince ucpe upload (vysoký ping, sekání). 1000 = rozumný kompromis.
  MIN_BITRATE_KBPS: 1000,
  START_BITRATE_KBPS: 3000,

  // Velikost obrazu z mobilu = délka delší strany v px.
  // 1280 ≈ 720p (lehčí pro telefon i síť), 1920 ≈ 1080p (ostřejší, náročnější).
  CAPTURE_LONG_SIDE: 1280,

  // Kolik snímků za sekundu posílá aplikace z obrazovky mobilu (strop 60 –
  // displej umí 120 Hz, ale tolik by enkodér telefonu nezvládl).
  APP_FPS: 60,

  // Synchronizace zvuku a obrazu (ms). Kladné = zvuk se zdrží,
  // záporné = zdrží se obraz. Jde měnit ve vysílači i u diváka se správcovskými právy.
  AUDIO_DELAY_MS: 200,

  // Výchozí PIN pro diváky (změnit jde ve vysílači nebo u správce).
  DEFAULT_PIN: "0000",

  // Co musí divák napsat do chatu, aby dostal práva správce.
  ADMIN_PHRASE: "dej mi práva",

  // Samolepky do chatu (soubory ve složce stickers/). Novou přidáš tak,
  // že nahraješ obrázek do stickers/ a připíšeš ho sem.
  STICKERS: ["s1.webp", "s2.webp", "s3.webp", "s4.webp", "s5.webp", "s6.webp", "s7.webp", "s8.webp", "s9.webp"],

  // Cloudflare Realtime SFU (přes náš Worker). Video se pak posílá jen jednou
  // a Cloudflare ho rozešle všem divákům. Prázdné = posílat každému zvlášť.
  SFU_URL: "https://stistkar-sfu.kushoven-6671.workers.dev",

  // Přes Cloudflare dostávají všichni diváci stejný proud, proto musí stačit
  // i slabšímu telefonu/lince diváka. 30 fps a 4 Mb/s je plynulé a ostré.
  SFU_MAX_FPS: 30,
  SFU_MAX_BITRATE_KBPS: 4000,

  // STUN servery (zdarma, pomáhají najít cestu přes router).
  ICE_SERVERS: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" }
  ],

  // TURN server – potřeba hlavně na mobilních datech.
  // Soubor turn.json vytváří GitHub Actions automaticky z tajného klíče
  // (Settings → Secrets). Tady nic neměň.
  TURN_CREDENTIALS_URL: "turn.json",

  // Nebo sem můžeš ručně vložit TURN servery, např.:
  // { urls: "turn:server:443", username: "...", credential: "..." }
  EXTRA_ICE_SERVERS: []
};
