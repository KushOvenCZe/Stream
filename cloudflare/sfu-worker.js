// Štístkař Stream – prostředník pro Cloudflare Realtime SFU.
//
// Tajný klíč SFU nesmí být ve stránce, proto ho drží tenhle Worker a stránka
// posílá požadavky přes něj. Worker jen přeposílá 4 povolené požadavky na
// Cloudflare a přidá k nim klíč.
//
// Nastavení Workeru (Settings → Variables and Secrets):
//   SFU_APP_ID      – App ID z Realtime → Serverless SFU   (typ: Text)
//   SFU_APP_SECRET  – App Secret / API token               (typ: Secret)
//   ALLOWED_ORIGINS – nepovinné, adresy oddělené čárkou; výchozí níže

const DEFAULT_ORIGINS = [
  "https://kushovencze.github.io",
  "https://appassets.androidplatform.net",
];

const API = "https://rtc.live.cloudflare.com/v1/apps/";

// Povolené cesty: metoda + tvar adresy
const ROUTES = [
  ["POST", /^\/sessions\/new$/],
  ["POST", /^\/sessions\/[A-Za-z0-9_-]+\/tracks\/new$/],
  ["PUT", /^\/sessions\/[A-Za-z0-9_-]+\/renegotiate$/],
  ["PUT", /^\/sessions\/[A-Za-z0-9_-]+\/tracks\/close$/],
];

function corsHeaders(origin, allowed) {
  const ok = allowed.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0],
    "Access-Control-Allow-Methods": "POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(",") : DEFAULT_ORIGINS).map((s) => s.trim());
    const cors = corsHeaders(origin, allowed);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    // Rychlá kontrola, že Worker běží a má nastavené klíče.
    if (url.pathname === "/" && request.method === "GET") {
      const ready = !!(env.SFU_APP_ID && env.SFU_APP_SECRET);
      return new Response(JSON.stringify({ ok: ready, message: ready ? "Worker je připravený." : "Chybí SFU_APP_ID nebo SFU_APP_SECRET." }), {
        status: ready ? 200 : 500,
        headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
      });
    }

    if (!allowed.includes(origin)) {
      return new Response("Nepovolený původ", { status: 403, headers: cors });
    }
    const route = ROUTES.find(([m, re]) => m === request.method && re.test(url.pathname));
    if (!route) return new Response("Nenalezeno", { status: 404, headers: cors });

    const body = request.method === "POST" && url.pathname === "/sessions/new" ? undefined : await request.text();
    const upstream = await fetch(API + env.SFU_APP_ID + url.pathname, {
      method: request.method,
      headers: { Authorization: "Bearer " + env.SFU_APP_SECRET, "Content-Type": "application/json" },
      body,
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};
