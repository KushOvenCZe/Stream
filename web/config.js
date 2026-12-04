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
  // 3000 = ostrý obraz při 30 snímcích. Míň (např. 1200) šetří data.
  MAX_BITRATE_KBPS: 3000,

  // Kolik snímků za sekundu posílá aplikace z obrazovky mobilu (strop 60 –
  // displej umí 120 Hz, ale tolik by enkodér telefonu nezvládl).
  APP_FPS: 60,

  // O kolik se zvuk zpozdí, aby seděl s obrazem (ms). Jde měnit i ve vysílači.
  AUDIO_DELAY_MS: 200,

  // Samolepky do chatu (soubory ve složce stickers/). Novou přidáš tak,
  // že nahraješ obrázek do stickers/ a připíšeš ho sem.
  STICKERS: ["s1.webp", "s2.webp", "s3.webp", "s4.webp", "s5.webp", "s6.webp", "s7.webp", "s8.webp", "s9.webp"],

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
