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

  // Kolik snímků za sekundu posílá aplikace z obrazovky mobilu.
  APP_FPS: 30,

  // STUN servery (zdarma, pomáhají najít cestu přes router).
  ICE_SERVERS: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" }
  ],

  // TURN server – potřeba hlavně na mobilních datech.
  // Zaregistruj se zdarma na https://www.metered.ca/stun-turn ,
  // vytvoř aplikaci a sem vlož odkaz "API URL" i s apiKey, např.:
  // "https://tvoje-aplikace.metered.live/api/v1/turn/credentials?apiKey=XXXX"
  TURN_CREDENTIALS_URL: "",

  // Nebo sem můžeš ručně vložit TURN servery, např.:
  // { urls: "turn:server:443", username: "...", credential: "..." }
  EXTRA_ICE_SERVERS: []
};
