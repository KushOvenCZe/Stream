// Klient pro Cloudflare Realtime SFU (přes náš Worker, který drží tajný klíč).
// Vysílač pošle video a zvuk jednou do Cloudflare (publish), diváci si je odtud
// stáhnou (pull). Upload z vysílacího telefonu tak nezávisí na počtu diváků.
(function () {
  const C = window.STREAM_CONFIG;
  const ICE = [{ urls: "stun:stun.cloudflare.com:3478" }];

  function base() {
    let u = "";
    try { u = localStorage.getItem("sfuUrl") || ""; } catch (_) {}
    return (u || C.SFU_URL || "").replace(/\/+$/, "");
  }

  function enabled() { return !!base(); }

  async function api(method, path, body) {
    // Když Cloudflare/Worker neodpoví do 8 s, vzdej to (stream pak jede napřímo).
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let res;
    try {
      res = await fetch(base() + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal
      });
    } catch (e) {
      throw new Error(e && e.name === "AbortError" ? "SFU neodpovídá" : "SFU nedostupné");
    } finally {
      clearTimeout(timer);
    }
    let json = {};
    try { json = await res.json(); } catch (_) {}
    if (!res.ok || json.errorCode) throw new Error("SFU: " + (json.errorDescription || json.errorCode || "HTTP " + res.status));
    for (const t of json.tracks || []) {
      if (t.errorCode) throw new Error("SFU stopa " + (t.trackName || t.mid || "") + ": " + (t.errorDescription || t.errorCode));
    }
    return json;
  }

  // Počká, až se spojení s Cloudflare naváže.
  function waitConnected(pc, ms) {
    return new Promise((resolve, reject) => {
      const ok = () => pc.connectionState === "connected" || pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed";
      if (ok()) { resolve(); return; }
      const timer = setTimeout(() => { cleanup(); reject(new Error("SFU: spojení se nenavázalo")); }, ms);
      const check = () => {
        if (ok()) { cleanup(); resolve(); }
        else if (pc.connectionState === "failed" || pc.iceConnectionState === "failed") { cleanup(); reject(new Error("SFU: spojení selhalo")); }
      };
      const cleanup = () => {
        clearTimeout(timer);
        pc.removeEventListener("connectionstatechange", check);
        pc.removeEventListener("iceconnectionstatechange", check);
      };
      pc.addEventListener("connectionstatechange", check);
      pc.addEventListener("iceconnectionstatechange", check);
    });
  }

  // Odešle stopy do SFU. items: [{ track, name }]
  async function publish(items, opts) {
    opts = opts || {};
    const pc = new RTCPeerConnection({ iceServers: ICE, bundlePolicy: "max-bundle" });
    try {
      const { sessionId } = await api("POST", "/sessions/new");
      const list = items.map((it) => ({ it, tr: pc.addTransceiver(it.track, { direction: "sendonly" }) }));
      let offer = await pc.createOffer();
      if (opts.transformOffer) offer = { type: "offer", sdp: opts.transformOffer(offer.sdp) };
      await pc.setLocalDescription(offer);
      const res = await api("POST", "/sessions/" + sessionId + "/tracks/new", {
        sessionDescription: { type: "offer", sdp: pc.localDescription.sdp },
        tracks: list.map(({ it, tr }) => ({ location: "local", mid: tr.mid, trackName: it.name }))
      });
      let sdp = res.sessionDescription.sdp;
      if (opts.transformAnswer) sdp = opts.transformAnswer(sdp);
      await pc.setRemoteDescription({ type: "answer", sdp });
      await waitConnected(pc, opts.timeout || 15000);
      return { pc, sessionId, senders: list.map((x) => x.tr.sender) };
    } catch (e) {
      try { pc.close(); } catch (_) {}
      throw e;
    }
  }

  // Stáhne stopy z SFU. remotes: [{ sessionId, trackName }], onTrack(track)
  async function pull(remotes, onTrack, opts) {
    opts = opts || {};
    const pc = new RTCPeerConnection({ iceServers: ICE, bundlePolicy: "max-bundle" });
    pc.addEventListener("track", (e) => onTrack && onTrack(e.track, e));
    try {
      const { sessionId } = await api("POST", "/sessions/new");
      const res = await api("POST", "/sessions/" + sessionId + "/tracks/new", {
        tracks: remotes.map((r) => ({ location: "remote", sessionId: r.sessionId, trackName: r.trackName }))
      });
      if (res.requiresImmediateRenegotiation || (res.sessionDescription && res.sessionDescription.type === "offer")) {
        await pc.setRemoteDescription(res.sessionDescription);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await api("PUT", "/sessions/" + sessionId + "/renegotiate", {
          sessionDescription: { type: "answer", sdp: pc.localDescription.sdp }
        });
      }
      await waitConnected(pc, opts.timeout || 15000);
      return { pc, sessionId };
    } catch (e) {
      try { pc.close(); } catch (_) {}
      throw e;
    }
  }

  window.SFU = { enabled, publish, pull };
})();
