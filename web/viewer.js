// Stránka diváka.
// Princip: jedno "sezení" = jeden PeerJS peer + jedno datové spojení + jeden hovor s videem.
// Když cokoli z toho přestane fungovat, celé sezení se zahodí a naváže znovu (restart).
(async function () {
  const C = window.STREAM_CONFIG;
  const S = window.StreamCommon;
  const $ = (id) => document.getElementById(id);

  const video = $("video");
  const messages = $("messages");
  const input = $("chatInput");
  const sendBtn = $("sendBtn");

  $("streamerName").textContent = C.STREAMER_NAME;
  S.renderSeats($("seats"), []);

  // ---------- pomocné funkce UI ----------
  function showEmpty(title, text) {
    $("emptyTitle").textContent = title;
    $("emptyText").textContent = text;
    $("empty").hidden = false;
  }

  function setPill(live) {
    $("livePill").textContent = live ? "Živě" : "Offline";
    $("livePill").classList.toggle("is-live", live);
  }

  function setChatEnabled(on) {
    input.disabled = !on;
    sendBtn.disabled = !on;
    $("stickerBtn").disabled = !on;
    if (!on) $("stickerPanel").hidden = true;
  }
  setChatEnabled(false);

  const room = new URLSearchParams(location.search).get("r");
  if (!room) {
    showEmpty("V odkazu chybí kód streamu", "Požádej streamera o celý odkaz.");
    return;
  }

  // ---------- jméno a stálé ID diváka ----------
  let myName = localStorage.getItem("viewerName") || "";
  if (!myName) {
    $("nameGate").hidden = false;
    $("nameInput").focus();
    myName = await new Promise((resolve) => {
      $("nameForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const n = S.clean($("nameInput").value, 24);
        if (!n) return;
        localStorage.setItem("viewerName", n);
        $("nameGate").hidden = true;
        resolve(n);
      });
    });
  }
  // PIN (pamatuje se pro tenhle stream)
  const pinKey = "streamPin:" + room;
  let myPin = localStorage.getItem(pinKey) || "";
  function askPin(text) {
    $("pinText").textContent = text;
    $("pinGate").hidden = false;
    $("pinField").value = "";
    $("pinField").focus();
  }
  $("pinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = $("pinField").value.trim();
    if (!/^\d{4,8}$/.test(p)) { $("pinText").textContent = "PIN má 4 až 8 číslic."; return; }
    myPin = p;
    localStorage.setItem(pinKey, p);
    $("pinGate").hidden = true;
    stopped = false;
    attempts = 0;
    start();
  });

  let vid = localStorage.getItem("viewerId");
  if (!vid) {
    vid = S.randomRoom() + S.randomRoom();
    localStorage.setItem("viewerId", vid);
  }

  showEmpty("Připojuji se…", "Načítám nastavení…");
  const iceServers = await S.loadIceServers();
  const hostId = S.hostPeerId(room);

  // ---------- stav sezení ----------
  let peer = null, conn = null, call = null;
  let session = 0;             // číslo aktuálního sezení (staré události ignorujeme)
  let live = false;            // streamer vysílá
  let stopped = false;         // vyhozen / plno – už se nepřipojovat
  let lastHostMsg = 0;         // kdy přišla poslední zpráva od streamera
  let lastFrameAt = 0;         // kdy přišel poslední snímek videa
  let lastVideoAsk = 0;        // kdy jsme naposledy žádali o video
  let restartTimer = null;
  let attempts = 0;
  const diag = { server: "–", chat: "–", video: "–", route: "", codec: "" };

  function cleanup() {
    session++;
    clearTimeout(restartTimer);
    try { if (call) call.close(); } catch (_) {}
    try { if (conn) conn.close(); } catch (_) {}
    try { if (peer) peer.destroy(); } catch (_) {}
    call = null; conn = null; peer = null;
    if (!sub) video.srcObject = null; // video z Cloudflare běží dál i při výpadku chatu
    setChatEnabled(false);
  }

  // ---------- Cloudflare SFU: video se stahuje z Cloudflare ----------
  let hostSfu = null, sub = null, pullGen = 0, pullRetry = null;
  // Zvuk z Cloudflare hraje samostatně – zaseknutý obraz ho nepřeruší.
  const sfuAudio = new Audio();
  sfuAudio.autoplay = true;
  sfuAudio.hidden = true;
  document.body.appendChild(sfuAudio);
  const otherMics = new Map(); // vid -> { s, name, pc, el }

  function closeSub() {
    if (sub) { try { sub.pc.close(); } catch (_) {} }
    sub = null;
    sfuAudio.srcObject = null;
  }

  async function pullVideo() {
    const gen = ++pullGen;
    clearTimeout(pullRetry);
    closeSub();
    if (!hostSfu || !live || stopped) return;
    const remoteSession = hostSfu;
    try {
      const res = await SFU.pull(
        [{ sessionId: remoteSession, trackName: "video" }, { sessionId: remoteSession, trackName: "audio" }],
        (track) => {
          if (gen !== pullGen) return;
          if (track.kind === "video") {
            video.srcObject = new MediaStream([track]);
            lastFrameAt = Date.now();
          } else {
            sfuAudio.srcObject = new MediaStream([track]);
          }
          playWithSound();
        }
      );
      if (gen !== pullGen) { try { res.pc.close(); } catch (_) {} return; }
      sub = res;
      res.pc.addEventListener("connectionstatechange", () => {
        if (sub !== res) return;
        if (res.pc.connectionState === "failed") pullVideo();
        if (res.pc.connectionState === "disconnected") setTimeout(() => {
          if (sub === res && res.pc.connectionState === "disconnected") pullVideo();
        }, 4000);
      });
    } catch (e) {
      console.warn("SFU pull", e);
      if (gen === pullGen) pullRetry = setTimeout(pullVideo, 3000);
    }
  }

  function applySfu(info) {
    if (!info || !window.SFU) return;
    const s = info.s || null;
    if (s !== hostSfu) {
      hostSfu = s;
      if (s) pullVideo(); else { pullGen++; closeSub(); }
      if (myMicOn) resendMic();
    }
    syncMics(info.mics || []);
  }

  // Mikrofony ostatních správců (přes Cloudflare) – svůj vlastní neposlouchám.
  function syncMics(list) {
    const want = new Map(list.filter((m) => m.vid !== vid && m.s).map((m) => [m.vid, m]));
    for (const [id, m] of otherMics) {
      const w = want.get(id);
      if (!w || w.s !== m.s) {
        try { m.pc && m.pc.close(); } catch (_) {}
        try { m.el.srcObject = null; m.el.remove(); } catch (_) {}
        otherMics.delete(id);
      }
    }
    for (const [id, m] of want) {
      if (otherMics.has(id)) continue;
      const entry = { s: m.s, name: m.name, pc: null, el: new Audio() };
      entry.el.autoplay = true;
      entry.el.hidden = true;
      document.body.appendChild(entry.el);
      otherMics.set(id, entry);
      SFU.pull([{ sessionId: m.s, trackName: m.name }], (track) => {
        entry.el.srcObject = new MediaStream([track]);
        entry.el.play().catch(() => {});
      }).then((r) => {
        if (otherMics.get(id) === entry) entry.pc = r.pc; else r.pc.close();
      }).catch(() => { if (otherMics.get(id) === entry) { otherMics.delete(id); entry.el.remove(); } });
    }
  }

  // Zahodí sezení a za chvilku naváže nové.
  function restart(title, text, delay) {
    if (stopped) return;
    cleanup();
    if (title) showEmpty(title, text);
    attempts++;
    const wait = delay != null ? delay : Math.min(1000 + attempts * 1000, 5000);
    restartTimer = setTimeout(start, wait);
  }

  function stopForGood(title, text) {
    stopped = true;
    cleanup();
    setPill(false);
    showEmpty(title, text);
  }

  function start() {
    if (stopped) return;
    cleanup();
    const my = session;
    diag.server = "připojuji"; diag.chat = "–"; diag.video = "–"; diag.route = "";
    showEmpty("Připojuji se…", "Připojuji se k serveru…");

    peer = new Peer(undefined, S.peerOptions(iceServers));

    const serverTimer = setTimeout(() => {
      if (my === session && !(peer && peer.open)) {
        diag.server = "neodpovídá";
        restart("Nejde se spojit se serverem", "Signalizační server neodpovídá. Zkouším znovu…");
      }
    }, 12000);

    peer.on("open", () => {
      if (my !== session) return;
      clearTimeout(serverTimer);
      diag.server = "ok";
      showEmpty("Připojuji se…", "Navazuji spojení se streamerem…");
      conn = peer.connect(hostId, { reliable: true, metadata: { name: myName, vid, pin: myPin } });

      const connTimer = setTimeout(() => {
        if (my === session && !(conn && conn.open)) restart("Nedaří se spojit", "Spojení se streamerem se nepodařilo navázat. Zkouším znovu…");
      }, 20000);

      conn.on("open", () => {
        if (my !== session) return;
        clearTimeout(connTimer);
        attempts = 0;
        lastHostMsg = Date.now();
        setChatEnabled(true);
        if (myMicOn) setTimeout(resendMic, 1500); // po obnovení spojení znovu poslat hlas
      });
      conn.on("data", (msg) => { if (my === session) onHostMessage(msg); });
      conn.on("close", () => {
        if (my !== session) return;
        restart("Spojení se ztratilo", "Zkouším se znovu připojit…");
      });
      conn.on("error", () => { if (my === session) restart(); });
    });

    peer.on("error", (err) => {
      if (my !== session) return;
      if (err.type === "peer-unavailable") {
        setPill(false);
        restart("Streamer není online", "Až zapne vysílání, připojím se sám.", 4000);
      } else if (["network", "server-error", "socket-error", "socket-closed", "disconnected"].includes(err.type)) {
        restart("Nejde se spojit se serverem", "Zkontroluj internet. Zkouším to znovu…");
      } else {
        console.warn(err);
      }
    });

    // Streamer nám "zavolá" s videem.
    peer.on("call", (c) => {
      if (my !== session) { c.close(); return; }
      if (call && call !== c) { try { call.close(); } catch (_) {} }
      call = c;
      c.answer(undefined, { sdpTransform: (sdp) => S.tuneBitrate(S.preferH264(sdp)) });
      c.on("stream", (stream) => {
        if (my !== session || call !== c) return;
        if (video.srcObject !== stream) video.srcObject = stream;
        lastFrameAt = Date.now(); // dej mu chvilku na první snímek
        playWithSound();
      });
      c.on("close", () => { if (call === c) call = null; });
    });
  }

  function onHostMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    lastHostMsg = Date.now();
    switch (msg.t) {
      case "sfu":
        applySfu(msg);
        break;
      case "ping":
        safeSend({ t: "pong" });
        if (msg.sfu) applySfu(msg.sfu);
        if (typeof msg.overlay === "boolean" && msg.overlay !== overlayOn) setOverlay(msg.overlay);
        if (msg.live !== live) setLive(!!msg.live);
        break;
      case "hello":
        messages.innerHTML = "";
        (msg.history || []).forEach((m) => S.renderMessage(messages, m, myName, true));
        if (typeof msg.overlay === "boolean") setOverlay(msg.overlay);
        setLive(!!msg.live);
        if (msg.sfu) applySfu(msg.sfu);
        break;
      case "chat":
        // Vlastní zprávu vždy ukaž (posuň na konec), cizí jen když jsi dole.
        S.renderMessage(messages, msg, myName, !msg.host && !msg.system && msg.name === myName);
        break;
      case "layout":
        setOverlay(msg.overlay !== false);
        break;
      case "live":
        setLive(!!msg.live);
        break;
      case "viewers":
        S.renderSeats($("seats"), msg.names || []);
        break;
      case "kicked":
        stopForGood("Streamer tě ze streamu odpojil", "Do konce tohoto vysílání se nemůžeš vrátit.");
        break;
      case "micResend":
        resendMic();
        break;
      case "admin":
        $("adminBtn").hidden = !msg.on;
        if (!msg.on) { openAdmin(false); if (myMicOn) setMyMic(false); }
        S.renderMessage(messages, { system: true, text: msg.on ? "Máš práva správce – otevřeš je tlačítkem Správce nahoře." : "Práva správce ti byla odebrána." }, null, true);
        break;
      case "adminInfo":
        renderAdmin(msg);
        break;
      case "pin":
        stopped = true;
        cleanup();
        setPill(false);
        showEmpty("Stream je chráněný PINem", "Zadej PIN, který ti dal streamer.");
        askPin(msg.locked ? "Moc špatných pokusů. Zkus to znovu za " + (msg.wait || 30) + " s."
          : msg.wrong ? "Špatný PIN. Zkus to znovu." : "Stream je chráněný PINem. Dostaneš ho od streamera.");
        break;
      case "pinChanged":
        if (/^\d{4,8}$/.test(String(msg.pin || ""))) { myPin = String(msg.pin); localStorage.setItem(pinKey, myPin); }
        break;
      case "pinResult":
        $("adminPinNote").textContent = msg.ok ? "PIN změněn. Kdo se dívá, dostal ho automaticky." : "PIN musí mít 4 až 8 číslic.";
        break;
      case "full":
        stopped = true;
        cleanup();
        showEmpty("Stream je plný", "Sledovat můžou najednou jen " + C.MAX_VIEWERS + " lidé.");
        $("retryFull").hidden = false;
        break;
    }
  }

  function setLive(on) {
    live = on;
    setPill(on);
    if (!on) {
      pullGen++; closeSub(); hostSfu = null;
      video.srcObject = null;
      sfuAudio.srcObject = null;
      try { if (call) call.close(); } catch (_) {}
      call = null;
      showEmpty("Stream teď neběží", "Jakmile " + C.STREAMER_NAME + " začne vysílat, obraz se tu objeví sám.");
    } else if (!hasVideo()) {
      showEmpty("Načítám obraz…", "Navazuji spojení s videem.");
      lastVideoAsk = Date.now(); // streamer volá sám, chvíli počkej
      if (hostSfu && !sub) pullVideo();
    }
  }

  function safeSend(msg) {
    try { if (conn && conn.open) conn.send(msg); } catch (_) {}
  }

  function hasVideo() {
    return !!(video.srcObject && Date.now() - lastFrameAt < 5000);
  }

  const meter = S.makeInboundMeter();
  let inbound = null;

  async function inboundCodec(pc) {
    try {
      const st = await pc.getStats();
      let c = "";
      st.forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "video" && r.codecId) { const k = st.get(r.codecId); if (k) c = k.mimeType.replace("video/", ""); } });
      return c;
    } catch (_) { return ""; }
  }

  // ---------- počítání snímků ----------
  let frames = 0;
  if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
    const onFrame = () => { frames++; lastFrameAt = Date.now(); video.requestVideoFrameCallback(onFrame); };
    video.requestVideoFrameCallback(onFrame);
  } else {
    let lastTotal = 0;
    setInterval(() => {
      const q = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality().totalVideoFrames : 0;
      if (q > lastTotal) { frames += q - lastTotal; lastFrameAt = Date.now(); }
      lastTotal = q;
    }, 250);
  }

  // ---------- hlídač: každou sekundu zkontroluje, že všechno žije ----------
  let tick = 0;
  S.ticker(1000, async () => {
    tick++;
    const fps = frames; frames = 0;
    if (stopped) return;

    const now = Date.now();
    const connected = conn && conn.open;

    // Streamer se 8 s neozval → spojení je mrtvé, i když to prohlížeč nehlásí.
    if (connected && now - lastHostMsg > 15000) {
      restart("Spojení se ztratilo", "Streamer se přestal ozývat. Připojuji znovu…", 500);
      return;
    }

    // Video: když stream běží a obraz nechodí, požádej o něj znovu.
    if (connected && live) {
      if (hasVideo()) {
        $("empty").hidden = true;
      } else if (hostSfu && sub && inbound && inbound.recvFps > 0) {
        // Data z Cloudflare chodí, jen se čeká na celý snímek – nic nerestartovat.
        showEmpty("Načítám obraz…", "Čekám na celý snímek…");
      } else if (now - lastVideoAsk > (hostSfu ? 9000 : 6000)) {
        lastVideoAsk = now;
        showEmpty("Načítám obraz…", "Obraz nepřichází, žádám o něj znovu…");
        if (hostSfu) pullVideo(); else safeSend({ t: "needVideo" });
      }
    }

    // Ukazatel kvality na videu + hlášení streamerovi
    const vpc = sub ? sub.pc : (call && call.peerConnection);
    if (vpc) {
      diag.video = vpc.iceConnectionState + (sub ? " (Cloudflare)" : "");
      if (tick % 3 === 0) diag.route = sub ? "přes Cloudflare" : await S.routeOf(vpc);
    } else {
      diag.video = "–";
    }
    diag.chat = connected ? "ok" : (conn && conn.peerConnection ? conn.peerConnection.iceConnectionState : "–");
    if (connected && !vpc && !diag.route && tick % 3 === 0) diag.route = await S.routeOf(conn.peerConnection);

    if (vpc && tick % 2 === 0) inbound = await meter(vpc);
    if (hasVideo()) {
      const i = inbound || {};
      $("adminMine").textContent = "U tebe: " + fps + " fps · " + video.videoWidth + "×" + video.videoHeight + (i.codec ? " " + i.codec + (i.dec ? " " + i.dec : "") : "") +
        (i.recvFps ? " · přichází " + i.recvFps + " fps" : "") +
        (i.loss ? " · ztráta " + i.loss + " %" : "") + (diag.route ? " · " + diag.route : "");
      if (tick % 2 === 0) safeSend({ t: "stats", fps, h: video.videoHeight, recvFps: i.recvFps || 0, loss: i.loss || 0, dropped: i.droppedPs || 0, rtt: i.rtt || 0, kbps: i.kbps || 0, dec: i.dec || "", freezes: i.newFreezes || 0 });
    } else {
      $("adminMine").textContent = "";
    }

    $("diag").textContent =
      "Server: " + diag.server + " | TURN: " + S.turnCount(iceServers) +
      " | Chat: " + diag.chat + " | Video: " + diag.video + (diag.route ? " | Spojení: " + diag.route : "");
  });

  // Návrat do prohlížeče (telefon uspal kartu) → hned zkontroluj spojení.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || stopped) return;
    if (!(conn && conn.open) || Date.now() - lastHostMsg > 15000) restart("Připojuji se…", "Obnovuji spojení…", 0);
  });
  window.addEventListener("online", () => { if (!stopped) restart("Připojuji se…", "Internet je zpět, připojuji…", 0); });

  // Zavření / obnovení stránky → rozluč se, ať streamer hned uvolní místo.
  window.addEventListener("pagehide", () => {
    safeSend({ t: "bye" });
    try { if (peer) peer.destroy(); } catch (_) {}
  });

  // ---------- video ovládání ----------
  // ---------- rozložení: chat přes video u videa na výšku ----------
  let overlayOn = true, portrait = false;
  function applyLayout() {
    document.body.classList.toggle("overlay-chat", overlayOn && portrait);
    document.body.classList.toggle("portrait", portrait);
    // Video přes celou plochu bez černých pruhů, když se poměr stran liší jen málo
    // (ořízne se jen kousek okraje, typicky stavová lišta).
    const st = $("stage").getBoundingClientRect();
    let fill = false;
    if (overlayOn && portrait && video.videoWidth && st.height) {
      const diff = Math.abs((video.videoWidth / video.videoHeight) / (st.width / st.height) - 1);
      fill = diff < 0.15;
    }
    document.body.classList.toggle("fill-video", fill);
    messages.scrollTop = messages.scrollHeight;
  }
  function setOverlay(on) {
    overlayOn = !!on;
    $("adminOverlay").checked = overlayOn;
    applyLayout();
  }
  video.addEventListener("resize", () => {
    if (!video.videoWidth) return;
    portrait = video.videoHeight > video.videoWidth;
    $("screen").classList.toggle("is-portrait", portrait);
    $("screen").style.setProperty("--ar", video.videoWidth + " / " + video.videoHeight);
    applyLayout();
  });
  // Klávesnice / otočení → zůstaň na konci chatu.
  window.addEventListener("resize", applyLayout);

  // ---------- panel správce ----------
  function openAdmin(open) {
    $("adminPanel").hidden = !open;
    $("adminBtn").setAttribute("aria-expanded", String(open));
    if (open) $("adminClose").focus(); else if (!$("adminBtn").hidden) $("adminBtn").focus({ preventScroll: true });
  }
  $("adminBtn").addEventListener("click", () => openAdmin($("adminPanel").hidden));
  $("adminClose").addEventListener("click", () => openAdmin(false));
  $("adminOverlay").addEventListener("change", () => {
    setOverlay($("adminOverlay").checked);
    safeSend({ t: "layout", overlay: $("adminOverlay").checked });
  });

  // ---------- zvuk je ve výchozím stavu zapnutý ----------
  // Prohlížeč dovolí zvuk až po prvním klepnutí na stránku. Zkusí se hned se zvukem;
  // když to nejde, video jede potichu a zvuk se zapne při prvním klepnutí kamkoli.
  let soundBlocked = false, playId = 0;
  function playWithSound() {
    const id = ++playId;
    if (sfuAudio.srcObject) {
      sfuAudio.muted = false;
      sfuAudio.play().catch((e) => {
        if (e && e.name === "AbortError") return;
        soundBlocked = true;
        $("unmute").hidden = false;
      });
    }
    video.muted = false;
    video.play().then(() => {
      if (id !== playId) return;
      soundBlocked = false;
      $("unmute").hidden = true;
    }).catch((e) => {
      if (id !== playId || (e && e.name === "AbortError")) return; // přerušeno novějším spuštěním
      // Prohlížeč zvuk zatím nepustí → hraj potichu, zvuk zapne první klepnutí.
      soundBlocked = true;
      video.muted = true;
      video.play().catch(() => {});
      $("unmute").hidden = false;
    });
  }
  function unlockSound() {
    for (const m of otherMics.values()) if (m.el.paused && m.el.srcObject) m.el.play().catch(() => {});
    if (sfuAudio.srcObject && sfuAudio.paused) { sfuAudio.muted = false; sfuAudio.play().catch(() => {}); }
    if (!soundBlocked || !(video.srcObject || sfuAudio.srcObject)) return;
    soundBlocked = false;
    video.muted = false;
    video.play().catch(() => {});
    $("unmute").hidden = true;
  }
  ["pointerdown", "touchstart", "keydown"].forEach((ev) =>
    document.addEventListener(ev, unlockSound, { capture: true, passive: true }));
  $("unmute").addEventListener("click", unlockSound);

  $("fullscreen").addEventListener("click", () => {
    const el = $("screen");
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => video.webkitEnterFullscreen && video.webkitEnterFullscreen());
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  });

  $("retryFull").addEventListener("click", () => {
    $("retryFull").hidden = true;
    stopped = false;
    attempts = 0;
    start();
  });

  // ---------- panel správce ----------
  // ---------- můj mikrofon (správce mluví do streamu) ----------
  let myMicOn = false, micStream = null, micCall = null, micPub = null;
  function micNote(t) { $("myMicNote").hidden = !t; $("myMicNote").textContent = t || ""; }
  function startMicCall() {
    if (!myMicOn || !micStream || !peer || !(conn && conn.open)) return;
    try { if (micCall) micCall.close(); } catch (_) {}
    micCall = peer.call(hostId, micStream, { metadata: { type: "mic", vid } });
    micNote("Mluvíš do streamu – ostatní tě slyší.");
  }
  // Přes Cloudflare: svůj mikrofon pošlu do SFU a streamer to oznámí ostatním.
  async function publishMic() {
    if (!myMicOn || !micStream || !hostSfu) return;
    if (micPub) { try { micPub.pc.close(); } catch (_) {} micPub = null; }
    const name = "mic-" + vid;
    try {
      const pub = await SFU.publish([{ track: micStream.getAudioTracks()[0], name }]);
      if (!myMicOn) { pub.pc.close(); return; }
      micPub = pub;
      safeSend({ t: "sfuMic", s: pub.sessionId, name });
      micNote("Mluvíš do streamu – ostatní tě slyší.");
    } catch (e) {
      micNote("Mikrofon se nepodařilo poslat (" + (e.message || e) + "). Zkouším napřímo…");
      startMicCall();
    }
  }
  function resendMic() {
    if (!myMicOn) return;
    if (hostSfu) {
      if (micPub && micPub.pc.connectionState === "connected") safeSend({ t: "sfuMic", s: micPub.sessionId, name: "mic-" + vid });
      else publishMic();
    } else startMicCall();
  }

  async function setMyMic(on) {
    myMicOn = on;
    $("adminMyMic").checked = on;
    if (on) {
      try {
        if (!micStream || micStream.getAudioTracks().every((t) => t.readyState === "ended")) {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        }
        if (hostSfu) await publishMic(); else startMicCall();
      } catch (e) {
        myMicOn = false;
        $("adminMyMic").checked = false;
        micNote("Mikrofon se nepodařilo zapnout. Povol ho prohlížeči v nastavení stránky.");
      }
    } else {
      try { if (micCall) micCall.close(); } catch (_) {}
      micCall = null;
      if (micPub) { try { micPub.pc.close(); } catch (_) {} micPub = null; safeSend({ t: "sfuMic", s: null }); }
      if (micStream) micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
      micNote("");
    }
  }
  $("adminMyMic").addEventListener("change", () => setMyMic($("adminMyMic").checked));
  $("adminPinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = $("adminPin").value.trim();
    if (!/^\d{4,8}$/.test(p)) { $("adminPinNote").textContent = "PIN musí mít 4 až 8 číslic."; return; }
    safeSend({ t: "setPin", pin: p });
    $("adminPin").blur();
  });

  let kickVid = null, syncTouchedAt = 0, audioTouchedAt = 0;
  $("adminMedia").addEventListener("change", () => { audioTouchedAt = Date.now(); safeSend({ t: "audio", media: $("adminMedia").checked }); });
  $("adminMic").addEventListener("change", () => { audioTouchedAt = Date.now(); safeSend({ t: "audio", mic: $("adminMic").checked }); });
  function syncLabel(v) {
    return v > 0 ? "+" + v + " ms (zvuk později)" : v < 0 ? v + " ms (obraz později)" : "0 ms";
  }
  function renderAdmin(info) {
    $("adminBtn").hidden = false;
    $("adminStatus").textContent = String(info.status || "");
    $("adminStats").textContent = String(info.stats || "");
    const ul = $("adminViewers");
    ul.innerHTML = "";
    for (const v of info.viewers || []) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = v.name + (v.me ? " (ty)" : "");
      li.append(name);
      if (!v.me) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn btn-live";
        b.textContent = "Vyhodit";
        b.addEventListener("click", () => {
          kickVid = v.vid;
          $("kickText").textContent = v.name + " se odpojí a do konce vysílání se nebude moct vrátit.";
          $("kickDialog").showModal();
          $("kickCancel").focus();
        });
        li.append(b);
      }
      ul.append(li);
    }
    if (info.pin && document.activeElement !== $("adminPin")) $("adminPin").value = info.pin;
    if (info.audio && Date.now() - audioTouchedAt > 3000) {
      $("adminMedia").checked = !!info.audio.media;
      $("adminMic").checked = !!info.audio.mic;
    }
    // Posuvník nepřepisuj, když s ním správce zrovna hýbe.
    if (Date.now() - syncTouchedAt > 3000 && Number.isFinite(info.sync)) {
      $("adminSync").value = info.sync;
      $("adminSyncVal").textContent = syncLabel(info.sync);
    }
  }
  $("kickCancel").addEventListener("click", () => $("kickDialog").close());
  $("kickConfirm").addEventListener("click", () => {
    $("kickDialog").close();
    if (kickVid) safeSend({ t: "kick", vid: kickVid });
  });
  let syncTimer = null;
  function adminSetSync(v) {
    v = Math.max(-800, Math.min(800, Math.round(v / 2) * 2));
    syncTouchedAt = Date.now();
    $("adminSync").value = v;
    $("adminSyncVal").textContent = syncLabel(v);
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => safeSend({ t: "sync", ms: v }), 150);
  }
  $("adminSync").addEventListener("input", () => adminSetSync(Number($("adminSync").value)));
  document.querySelectorAll("#adminPanel .btn-step").forEach((b) =>
    b.addEventListener("click", () => adminSetSync(Number($("adminSync").value) + Number(b.dataset.step))));

  // ---------- chat ----------
  S.setupStickers($("stickerBtn"), $("stickerPanel"), (file) => safeSend({ t: "chat", sticker: file }));

  $("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = S.clean(input.value, 300);
    if (!text || !(conn && conn.open)) return;
    safeSend({ t: "chat", text });
    input.value = "";
  });

  // Háček pro automatické testy.
  window.__viewer = { audioEl: sfuAudio, get conn() { return conn; }, get session() { return session; }, get sub() { return sub; }, get hostSfu() { return hostSfu; } };

  start();
})();
