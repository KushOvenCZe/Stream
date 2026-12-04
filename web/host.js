// Stránka streamera (vysílač). Funguje v PC prohlížeči i v aplikaci pro Android.
(async function () {
  const C = window.STREAM_CONFIG;
  const S = window.StreamCommon;
  const $ = (id) => document.getElementById(id);
  const native = window.AndroidCapture || null; // most do aplikace v mobilu

  const preview = $("preview");
  const messages = $("messages");
  const goLive = $("goLive");
  const status = (t) => ($("status").textContent = t);

  $("streamerName").textContent = C.STREAMER_NAME;

  // ---------- kód místnosti a odkaz ----------
  let room = localStorage.getItem("hostRoom");
  if (!room) {
    room = S.randomRoom();
    localStorage.setItem("hostRoom", room);
  }
  const base = native || location.protocol === "file:" || location.hostname === "appassets.androidplatform.net"
    ? C.VIEWER_URL
    : new URL("./", location.href).href;
  const viewerLink = base + "?r=" + room;
  $("shareLink").value = viewerLink;

  $("copyLink").addEventListener("click", async () => {
    if (native && native.share) { native.share(viewerLink); return; }
    if (navigator.share) { navigator.share({ title: C.STREAMER_NAME, url: viewerLink }).catch(() => {}); return; }
    try {
      await navigator.clipboard.writeText(viewerLink);
      $("copyLink").textContent = "Zkopírováno";
      setTimeout(() => ($("copyLink").textContent = "Poslat odkaz"), 1800);
    } catch (_) {
      $("shareLink").select();
    }
  });

  // ---------- zdroje obrazu ----------
  const sources = [];
  if (native) sources.push(["app", "Obrazovka mobilu"]);
  const isAndroid = /Android/i.test(navigator.userAgent);
  if (navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia && !isAndroid) sources.push(["screen", "Obrazovka"]);
  sources.push(["camera-back", "Zadní kamera"], ["camera-front", "Přední kamera"]);
  for (const [value, label] of sources) {
    const o = document.createElement("option");
    o.value = value; o.textContent = label;
    $("source").appendChild(o);
  }
  const audioLabelVisible = () => ($("source").value === "app" && !!native) || $("source").value === "screen";
  $("phoneAudioLabel").hidden = !audioLabelVisible();
  $("source").addEventListener("change", () => { $("phoneAudioLabel").hidden = !audioLabelVisible(); });
  if (isAndroid && !native) {
    $("emptyText").textContent = "Prohlížeč v mobilu neumí snímat obrazovku. Pro obrazovku mobilu použij aplikaci Štístkař Stream.";
  }

  // ---------- stav ----------
  // Diváci podle stálého ID (vid), které si prohlížeč diváka pamatuje.
  // Když se stejný divák připojí znovu (obnoví stránku), staré spojení se nahradí.
  const viewers = new Map(); // vid -> { vid, peerId, conn, call, name, lastSeen, stats }
  const history = [];
  const blocked = new Set(); // vid a jména vyhozených diváků (do konce vysílání)
  let stream = null;
  let nativeStop = null;
  let fpsTimer = null;
  function stopTicker(t) {
    if (!t) return;
    try { if (t.terminate) t.terminate(); else clearInterval(t); } catch (_) {}
  }
  const HEARTBEAT_MS = 2000;
  const DEAD_AFTER_MS = 20000; // tolerantní – telefon na pozadí může chvíli zaváhat

  function broadcast(msg) {
    for (const v of viewers.values()) safeSend(v.conn, msg);
  }

  function safeSend(conn, msg) {
    try { if (conn && conn.open) conn.send(msg); } catch (_) {}
  }

  function updateSeats() {
    const list = [...viewers.values()];
    S.renderSeats($("seats"), list.map((v) => v.name), (i) => askKick(list[i].vid));
    broadcast({ t: "viewers", names: list.map((v) => v.name) });
    renderViewerStats();
  }

  // Řádek se stavem diváků pod tlačítky (fps, jak se jim to přehrává).
  function renderViewerStats() {
    const LIMIT = { cpu: "brzdí procesor", bandwidth: "brzdí internet", other: "brzdí něco jiného" };
    const parts = [...viewers.values()].map((v) => {
      if (!stream) return v.name + ": čeká na stream";
      let t = v.name + ": " + (v.stats ? v.stats.fps + " fps u diváka" : "načítá…");
      if (v.stats) {
        const d = [];
        if (v.stats.recvFps) d.push("dorazí " + v.stats.recvFps + " fps");
        d.push("ztráta " + v.stats.loss + " %");
        if (v.stats.dropped) d.push("nestíhá dekódovat " + v.stats.dropped + "/s");
        if (v.stats.rtt) d.push("ping " + v.stats.rtt + " ms");
        if (v.stats.kbps) d.push((v.stats.kbps / 1000).toFixed(1) + " Mb/s");
        t += " (" + d.join(", ") + ")";
      }
      if (v.out) {
        t += " | odesílám " + v.out.fps + " fps " + (v.out.w ? v.out.w + "×" + v.out.h : "") + " " + v.out.codec + (v.out.hw ? " " + v.out.hw : "");
        if (v.out.kbps) t += ", linka " + (v.out.kbps / 1000).toFixed(1) + " Mb/s";
        if (LIMIT[v.out.limit]) t += " – " + LIMIT[v.out.limit];
      }
      return t;
    });
    if (stream && sfuPub) {
      let t = "Do Cloudflare: ";
      if (sfuOut) {
        t += "odesílám " + sfuOut.fps + " fps " + (sfuOut.w ? sfuOut.w + "×" + sfuOut.h : "") + " " + sfuOut.codec;
        if (sfuOut.kbps) t += ", linka " + (sfuOut.kbps / 1000).toFixed(1) + " Mb/s";
        if (LIMIT[sfuOut.limit]) t += " – " + LIMIT[sfuOut.limit];
      } else t += "připojuji…";
      parts.unshift(t);
    }
    $("viewerStats").textContent = parts.length
      ? parts.join("\n")
      : stream ? "Zatím se nikdo nedívá – pošli odkaz." : "";
  }

  // Odebere diváka (odešel, spadlo mu spojení, nebo byl vyhozen).
  function dropViewer(vid, announce) {
    const v = viewers.get(vid);
    if (!v) return;
    viewers.delete(vid);
    try { if (v.call) v.call.close(); } catch (_) {}
    try { v.conn.close(); } catch (_) {}
    releaseViewerAudio(v);
    detachRemoteMic(vid);
    if (sfuMics.delete(vid)) broadcastSfu();
    updateSeats();
    if (announce) {
      // Ohlas odchod až za chvíli – když se divák hned vrátí (obnovil stránku), nic se nepíše.
      clearTimeout(pendingLeave.get(vid));
      // Krátké výpadky (obnovení stránky, telefon na pozadí) se do chatu nepíšou.
      pendingLeave.set(vid, setTimeout(() => {
        pendingLeave.delete(vid);
        if (!viewers.has(vid)) { system(v.name + " odešel/odešla"); joinedOnce.delete(vid); }
      }, 90000));
    }
  }
  const pendingLeave = new Map(); // vid -> časovač ohlášení odchodu
  const joinedOnce = new Set();   // komu už se příchod ohlásil

  // Kontrola, že diváci pořád žijí (zavřená stránka se nemusí vždycky ohlásit).
  let statTick = 0;
  S.ticker(HEARTBEAT_MS, async () => {
    const now = Date.now();
    for (const v of [...viewers.values()]) {
      const st = v.conn.peerConnection ? v.conn.peerConnection.connectionState : "";
      if (now - v.lastSeen > DEAD_AFTER_MS || st === "failed" || st === "closed") dropViewer(v.vid, true);
      else safeSend(v.conn, { t: "ping", live: !!stream, overlay: layoutOverlay, sfu: sfuInfo() });
    }
    // Statistiky odesílání každé 2 s
    if (stream && sfuPub) {
      sfuOut = await S.outboundStats(sfuPub.pc);
      if (statTick % 5 === 0) limitBitrate({ peerConnection: sfuPub.pc }, true);
    }
    if (stream) {
      for (const v of viewers.values()) if (v.call) {
        v.out = await S.outboundStats(v.call.peerConnection);
        if (statTick % 5 === 0) limitBitrate(v.call); // pojistka pevné kvality
      }
      renderViewerStats();
    }
    for (const v of viewers.values()) if (adminVids.has(v.vid)) sendAdminInfo(v);
    statTick++;
  });

  function addMessage(msg, notify) {
    if (window.ChatLogs) ChatLogs.add(msg);
    history.push(msg);
    if (history.length > 40) history.shift();
    S.renderMessage(messages, msg, null, !!msg.host);
    broadcast(msg);
    if (notify && native && native.notifyChat && !msg.host) native.notifyChat(msg.name || "", msg.sticker ? "🍀 poslal(a) samolepku" : msg.text);
  }

  // Poznámka jen pro streamera (diváci ji nevidí), volitelně s tlačítkem.
  function hostNote(text, actionLabel, action) {
    const li = document.createElement("li");
    li.className = "msg msg-system";
    li.textContent = text;
    if (actionLabel) {
      const b = document.createElement("button");
      b.className = "msg-action";
      b.textContent = actionLabel;
      b.addEventListener("click", () => { action(); b.remove(); });
      li.append(b);
    }
    messages.append(li);
    messages.scrollTop = messages.scrollHeight;
  }

  // ---------- vyhození diváka ----------
  let kickTarget = null;
  function askKick(vid) {
    const v = viewers.get(vid);
    if (!v) return;
    kickTarget = vid;
    $("kickTitle").textContent = "Vyhodit ze streamu?";
    $("kickText").textContent = v.name + " se odpojí a do konce vysílání se nebude moct vrátit.";
    $("kickConfirm").textContent = "Vyhodit";
    $("kickDialog").showModal();
    $("kickCancel").focus();
  }
  $("kickCancel").addEventListener("click", () => $("kickDialog").close());
  $("kickConfirm").addEventListener("click", () => {
    $("kickDialog").close();
    kickViewer(kickTarget, null);
    goLive.focus();
  });

  // Vyhodí diváka. byName = kdo to udělal (správce), null = streamer.
  function kickViewer(id, byName) {
    const v = viewers.get(id);
    if (!v) return;
    const name = v.name;
    blocked.add("vid:" + id);
    blocked.add("name:" + name.toLowerCase());
    adminVids.delete(id);
    safeSend(v.conn, { t: "kicked" });
    viewers.delete(id);
    updateSeats();
    setTimeout(() => {
      try { if (v.call) v.call.close(); } catch (_) {}
      try { v.conn.close(); } catch (_) {}
    }, 500);
    system(name + " byl(a) ze streamu vyhozen(a)" + (byName ? " (vyhodil(a) " + byName + ")" : "") + ".");
    hostNote("Může se vrátit, až mu/jí to povolíš.", "Povolit návrat", () => {
      blocked.delete("vid:" + id);
      blocked.delete("name:" + name.toLowerCase());
      hostNote(name + " se teď může znovu připojit stejným odkazem.");
    });
  }

  // ---------- PIN pro diváky ----------
  // Divák se připojí jen se správným PINem. Výchozí 0000, mění se ve vysílači
  // nebo u správce. Po 5 špatných pokusech za minutu se zadávání na 30 s zamkne.
  function getPin() {
    const p = localStorage.getItem("streamPin");
    return p && /^\d{4,8}$/.test(p) ? p : (C.DEFAULT_PIN || "0000");
  }
  const validPin = (p) => /^\d{4,8}$/.test(String(p || ""));
  let pinFails = [], pinLockUntil = 0;
  function setPin(p, byName) {
    if (!validPin(p)) return false;
    localStorage.setItem("streamPin", p);
    $("pinInput").value = p;
    // Kdo se zrovna dívá, dostane nový PIN – nikoho to nevyhodí.
    broadcast({ t: "pinChanged", pin: p });
    hostNote("PIN změněn" + (byName ? " (" + byName + ")" : "") + ". Diváci, kteří se teď dívají, ho dostali automaticky.");
    for (const v of viewers.values()) if (adminVids.has(v.vid)) sendAdminInfo(v);
    return true;
  }
  $("pinInput").value = getPin();
  $("pinSave").addEventListener("click", () => {
    const p = $("pinInput").value.trim();
    if (!setPin(p, null)) {
      $("pinInput").setAttribute("aria-invalid", "true");
      hostNote("PIN musí mít 4 až 8 číslic.");
      $("pinInput").focus();
    } else $("pinInput").removeAttribute("aria-invalid");
  });

  // ---------- práva správce ----------
  // Divák napíše do chatu ADMIN_PHRASE → vidí stav vysílače a může vyhazovat.
  const adminVids = new Set();
  let layoutOverlay = localStorage.getItem("layoutOverlay") !== "0"; // chat přes video (u videa na výšku)
  function normalize(t) {
    return String(t || "").toLowerCase().replace(/[!?.,"'„“]/g, "").replace(/\s+/g, " ").trim();
  }
  function setAdmin(vid, on, announce) {
    const v = viewers.get(vid);
    if (on) adminVids.add(vid); else { adminVids.delete(vid); detachRemoteMic(vid); if (sfuMics.delete(vid)) broadcastSfu(); }
    if (!v) return;
    safeSend(v.conn, { t: "admin", on });
    if (on) sendAdminInfo(v);
    if (announce && on) {
      hostNote(v.name + " má práva správce (vidí stav vysílače a může vyhazovat).", "Odebrat práva", () => {
        setAdmin(vid, false);
        hostNote(v.name + " už práva správce nemá.");
      });
    }
  }
  function sendAdminInfo(v) {
    safeSend(v.conn, {
      t: "adminInfo",
      status: $("status").textContent,
      stats: $("viewerStats").textContent,
      sync: syncMs(),
      audio: { media: audioOn.media, mic: audioOn.mic },
      viewers: [...viewers.values()].map((x) => ({ vid: x.vid, name: x.name, me: x.vid === v.vid })),
      pin: getPin()
    });
  }

  function system(text) {
    addMessage({ t: "chat", system: true, text, ts: Date.now() });
  }

  function setLiveUI(live) {
    $("livePill").textContent = live ? "Živě" : "Offline";
    $("livePill").classList.toggle("is-live", live);
    goLive.textContent = live ? "Ukončit stream" : "Spustit stream";
    goLive.classList.toggle("btn-live", !live);
    $("source").disabled = live;

    $("empty").hidden = live;
  }

  // ---------- volání diváků ----------
  function limitBitrate(call, sfu) {
    const pc = call.peerConnection;
    if (!pc) return;
    for (const sender of pc.getSenders()) {
      if (!sender.track || sender.track.kind !== "video") continue;
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      if (sfu) {
        // Jeden proud pro všechny diváky – musí ho zvládnout i ten slabší.
        p.encodings[0].maxBitrate = (C.SFU_MAX_BITRATE_KBPS || 4000) * 1000;
        p.encodings[0].maxFramerate = C.SFU_MAX_FPS || 30;
      } else {
        p.encodings[0].maxBitrate = C.MAX_BITRATE_KBPS * 1000;
        delete p.encodings[0].maxFramerate; // bez limitu fps
      }
      p.encodings[0].scaleResolutionDownBy = 1; // pevné rozlišení, nikdy nezmenšovat
      p.degradationPreference = "maintain-resolution"; // nikdy nezmenšovat obraz
      sender.setParameters(p).catch(() => {});
    }
  }

  // ---------- Cloudflare SFU: video a zvuk se posílají jen jednou ----------
  let sfuPub = null;        // { pc, sessionId, senders }
  let sfuOut = null;        // statistiky odesílání do Cloudflare
  let sfuStarting = false;
  const sfuMics = new Map(); // vid správce -> { s, name } (jeho mikrofon v SFU)

  function sfuInfo() {
    return {
      t: "sfu",
      s: sfuPub ? sfuPub.sessionId : null,
      mics: [...sfuMics.entries()].map(([vid, m]) => ({ vid, s: m.s, name: m.name }))
    };
  }
  function broadcastSfu() { broadcast(sfuInfo()); }

  async function startSfu() {
    if (!window.SFU || !SFU.enabled() || !stream || sfuStarting) return false;
    sfuStarting = true;
    try {
      const items = [];
      const v = stream.getVideoTracks()[0];
      const a = stream.getAudioTracks()[0];
      if (v) items.push({ track: v, name: "video" });
      if (a) items.push({ track: a, name: "audio" });
      const pub = await SFU.publish(items, {
        transformOffer: S.preferH264,
        transformAnswer: (sdp) => S.tuneBitrate(sdp, C.SFU_MAX_BITRATE_KBPS || 4000)
      });
      if (!stream) { try { pub.pc.close(); } catch (_) {} return false; }
      if (sfuPub) { try { sfuPub.pc.close(); } catch (_) {} }
      sfuPub = pub;
      // Pevné rozlišení a strop datového toku i pro odesílání do Cloudflare.
      limitBitrate({ peerConnection: pub.pc }, true);
      // Když spojení s Cloudflare spadne, naváže se znovu.
      pub.pc.addEventListener("connectionstatechange", () => {
        if (sfuPub !== pub) return;
        const st = pub.pc.connectionState;
        if (st === "failed" || st === "closed") restartSfu("spojení s Cloudflare spadlo");
        if (st === "disconnected") setTimeout(() => {
          if (sfuPub === pub && pub.pc.connectionState === "disconnected") restartSfu("spojení s Cloudflare se přerušilo");
        }, 5000);
      });
      // Přímá videa divákům už nejsou potřeba.
      for (const x of viewers.values()) if (x.call) { try { x.call.close(); } catch (_) {} x.call = null; }
      broadcastSfu();
      hostNote("Video jde přes Cloudflare – posílá se jen jednou pro všechny diváky.");
      return true;
    } catch (e) {
      console.warn("SFU", e);
      hostNote("Cloudflare SFU teď nejde (" + (e.message || e) + "). Video jde divákům napřímo.");
      return false;
    } finally {
      sfuStarting = false;
    }
  }

  let sfuRestartTimer = null;
  function restartSfu(why) {
    if (!stream || sfuRestartTimer) return;
    hostNote("Obnovuji Cloudflare (" + why + ")…");
    const old = sfuPub;
    sfuPub = null;
    try { if (old) old.pc.close(); } catch (_) {}
    sfuRestartTimer = setTimeout(async () => {
      sfuRestartTimer = null;
      const ok = await startSfu();
      if (!ok && stream) {
        // Záloha: přímé spojení s každým divákem.
        broadcastSfu();
        for (const v of viewers.values()) { v.lastCallAt = 0; callViewer(v.vid); }
      }
    }, 1000);
  }

  function stopSfu() {
    clearTimeout(sfuRestartTimer); sfuRestartTimer = null;
    if (sfuPub) { try { sfuPub.pc.close(); } catch (_) {} }
    sfuPub = null; sfuOut = null;
    sfuMics.clear();
  }

  // ---------- vlastní mix zvuku pro každého diváka ----------
  // Každý divák dostane zvuk streamu + hlasy ostatních správců, ale ne svůj vlastní
  // (aby se neslyšel zpožděně).
  const remoteMics = new Map(); // vid správce -> { call, src, gain, el }

  function viewerStream(v) {
    if (!mixCtx || !delayNode) return stream;
    if (!v.dest) {
      v.dest = mixCtx.createMediaStreamDestination();
      delayNode.connect(v.dest);
      for (const [spk, rm] of remoteMics) if (spk !== v.vid) rm.gain.connect(v.dest);
    }
    return new MediaStream([...stream.getVideoTracks(), ...v.dest.stream.getAudioTracks()]);
  }

  function releaseViewerAudio(v) {
    if (!v.dest) return;
    try { delayNode && delayNode.disconnect(v.dest); } catch (_) {}
    for (const rm of remoteMics.values()) { try { rm.gain.disconnect(v.dest); } catch (_) {} }
    v.dest = null;
  }

  function attachRemoteMic(vid, call, remote) {
    detachRemoteMic(vid);
    if (!mixCtx) { call.close(); return; }
    // Chrome pustí zvuk z WebRTC do Web Audio jen když je stopa i v přehrávači.
    const el = new Audio();
    el.srcObject = remote; el.muted = true; el.play().catch(() => {});
    const src = mixCtx.createMediaStreamSource(remote);
    const gain = mixCtx.createGain();
    src.connect(gain);
    for (const v of viewers.values()) if (v.dest && v.vid !== vid) gain.connect(v.dest);
    remoteMics.set(vid, { call, src, gain, el });
    const who = viewers.get(vid);
    hostNote((who ? who.name : "Správce") + " mluví do streamu.");
  }

  function detachRemoteMic(vid, onlyCall) {
    const rm = remoteMics.get(vid);
    if (!rm || (onlyCall && rm.call !== onlyCall)) return;
    remoteMics.delete(vid);
    try { rm.src.disconnect(); rm.gain.disconnect(); } catch (_) {}
    try { rm.el.srcObject = null; } catch (_) {}
    try { rm.call.close(); } catch (_) {}
  }

  function callViewer(vid) {
    const v = viewers.get(vid);
    if (!v || !stream || sfuPub) return; // přes Cloudflare si divák video stáhne sám
    const now = Date.now();
    if (v.lastCallAt && now - v.lastCallAt < 3000) return; // ne moc často
    v.lastCallAt = now;
    if (v.call) { try { v.call.close(); } catch (_) {} }
    const call = peer.call(v.peerId, viewerStream(v), { sdpTransform: (sdp) => S.tuneBitrate(S.preferH264(sdp)) });
    v.call = call;
    v.stats = null;
    setTimeout(() => limitBitrate(call), 800);
    call.on("close", () => { if (v.call === call) v.call = null; });
    call.on("error", (e) => console.warn("call error", e));
  }

  // ---------- PeerJS ----------
  status("Připojuji se k serveru…");
  // Chrome skrývá místní IP adresu, dokud stránka nemá povolený mikrofon/kameru.
  // Bez ní se telefony ve stejné síti (třeba na hotspotu) nenajdou a video jde
  // zbytečně přes internet a TURN. Krátké povolení mikrofonu přímé spojení odemkne
  // (nic se nenahrává – stopa se hned zastaví).
  try {
    const unlock = await navigator.mediaDevices.getUserMedia({ audio: true });
    unlock.getTracks().forEach((t) => t.stop());
  } catch (_) { /* bez povolení to pojede přes TURN jako dřív */ }
  const iceServers = await S.loadIceServers();
  let peer;

  function startPeer() {
    peer = new Peer(S.hostPeerId(room), S.peerOptions(iceServers));

    peer.on("open", () => {
      status("Připraveno (TURN serverů: " + S.turnCount(iceServers) + "). Pošli divákům odkaz a spusť stream.");
      goLive.disabled = false;
    });

    peer.on("disconnected", () => {
      status("Spojení se serverem spadlo, připojuji znovu…");
      setTimeout(() => !peer.destroyed && peer.reconnect(), 2000);
    });

    peer.on("error", (err) => {
      if (err.type === "unavailable-id") {
        status("Tenhle stream už je otevřený jinde (jiné okno nebo zařízení). Zavři ho a za chvíli to zkus znovu.");
        setTimeout(() => { peer.destroy(); startPeer(); }, 4000);
      } else if (err.type === "peer-unavailable") {
        // divák zmizel – nevadí
      } else if (["network", "server-error", "socket-error", "socket-closed"].includes(err.type)) {
        status("Nejde se spojit se serverem. Zkontroluj internet, zkouším znovu…");
        setTimeout(() => { if (peer.disconnected && !peer.destroyed) peer.reconnect(); }, 4000);
      } else {
        console.warn(err);
      }
    });

    // Správce posílá svůj mikrofon (hlas do streamu).
    peer.on("call", (call) => {
      const meta = call.metadata || {};
      const vid = S.clean(meta.vid, 40);
      if (meta.type !== "mic" || !adminVids.has(vid) || !viewers.has(vid) || !mixCtx) { call.close(); return; }
      call.answer();
      call.on("stream", (remote) => attachRemoteMic(vid, call, remote));
      call.on("close", () => detachRemoteMic(vid, call));
      call.on("error", () => detachRemoteMic(vid, call));
    });

    peer.on("connection", (conn) => {
      const meta = conn.metadata || {};
      const name = S.clean(meta.name, 24) || "Divák";
      const vid = S.clean(meta.vid, 40) || conn.peer;
      let accepted = false;

      setTimeout(() => {
        if (!conn.open) {
          const st = conn.peerConnection ? conn.peerConnection.iceConnectionState : "?";
          hostNote(name + " se nemohl(a) připojit (stav sítě: " + st + "). Zkusí to znovu sám.");
          try { conn.close(); } catch (_) {}
        }
      }, 20000);

      conn.on("open", () => {
        if (blocked.has("vid:" + vid) || blocked.has("name:" + name.toLowerCase())) {
          safeSend(conn, { t: "kicked" });
          setTimeout(() => conn.close(), 800);
          return;
        }
        // PIN
        const now = Date.now();
        if (now < pinLockUntil) {
          safeSend(conn, { t: "pin", locked: true, wait: Math.ceil((pinLockUntil - now) / 1000) });
          setTimeout(() => conn.close(), 800);
          return;
        }
        if (String(meta.pin || "") !== getPin()) {
          if (meta.pin) {
            pinFails = pinFails.filter((t) => now - t < 60000).concat(now);
            if (pinFails.length >= 5) { pinLockUntil = now + 30000; pinFails = []; hostNote("Někdo několikrát zadal špatný PIN – zadávání je na 30 s zamčené."); }
          }
          safeSend(conn, { t: "pin", wrong: !!meta.pin });
          setTimeout(() => conn.close(), 800);
          return;
        }
        const old = viewers.get(vid);
        if (!old) {
          // Než řekneme "plno", vyhoď mrtvá spojení.
          const now = Date.now();
          for (const v of [...viewers.values()]) if (now - v.lastSeen > 8000) dropViewer(v.vid, true);
          if (viewers.size >= C.MAX_VIEWERS) {
            safeSend(conn, { t: "full" });
            setTimeout(() => conn.close(), 800);
            return;
          }
        } else {
          // Stejný divák znovu (obnovil stránku) – staré spojení zahodit, místo zůstává.
          viewers.delete(vid);
          try { if (old.call) old.call.close(); } catch (_) {}
          try { old.conn.close(); } catch (_) {}
        }
        accepted = true;
        const v = { vid, peerId: conn.peer, conn, call: null, name, lastSeen: Date.now(), stats: null };
        viewers.set(vid, v);
        safeSend(conn, { t: "hello", live: !!stream, history, overlay: layoutOverlay, sfu: sfuInfo() });
        updateSeats();
        if (adminVids.has(vid)) setAdmin(vid, true, false);
        const returning = old || pendingLeave.has(vid) || joinedOnce.has(vid);
        if (pendingLeave.has(vid)) { clearTimeout(pendingLeave.get(vid)); pendingLeave.delete(vid); }
        if (!returning) {
          joinedOnce.add(vid);
          system(name + " se připojil(a)");
        }
        // Technické info o spojení jen pro streamera (diváci ho nevidí).
        setTimeout(async () => {
          const route = await S.routeOf(conn.peerConnection);
          if (route) hostNote(name + (returning ? " – znovu připojeno, " : " – ") + "spojení " + route);
        }, 1500);
        if (stream) callViewer(vid);
      });

      conn.on("data", (msg) => {
        const v = viewers.get(vid);
        if (!v || v.conn !== conn || !msg) return;
        v.lastSeen = Date.now();
        if (msg.t === "pong") return;
        if (msg.t === "bye") { dropViewer(vid, true); return; }
        if (msg.t === "needVideo") {
          if (sfuPub) safeSend(conn, sfuInfo()); else if (stream) callViewer(vid);
          return;
        }
        if (msg.t === "sfuMic") {
          if (msg.s && adminVids.has(vid)) {
            sfuMics.set(vid, { s: S.clean(msg.s, 80), name: S.clean(msg.name, 60) });
            hostNote(v.name + " mluví do streamu.");
          } else sfuMics.delete(vid);
          broadcastSfu();
          return;
        }
        if (msg.t === "stats") {
          const n = (x) => Math.round(Number(x) || 0);
          v.stats = { fps: n(msg.fps), h: n(msg.h), recvFps: n(msg.recvFps), loss: Number(msg.loss) || 0, dropped: n(msg.dropped), rtt: n(msg.rtt), kbps: n(msg.kbps), dec: String(msg.dec || "").slice(0, 3), freezes: n(msg.freezes) };
          renderViewerStats();
          return;
        }
        if (msg.t === "kick" && adminVids.has(vid)) {
          const target = S.clean(msg.vid, 40);
          if (target && target !== vid && viewers.has(target)) kickViewer(target, v.name);
          return;
        }
        if (msg.t === "audio" && adminVids.has(vid)) {
          if (typeof msg.media === "boolean") setMediaAudio(msg.media);
          if (typeof msg.mic === "boolean") setMic(msg.mic);
          for (const x of viewers.values()) if (adminVids.has(x.vid)) sendAdminInfo(x);
          return;
        }
        if (msg.t === "setPin" && adminVids.has(vid)) {
          const ok = setPin(String(msg.pin || "").trim(), v.name);
          safeSend(conn, { t: "pinResult", ok });
          return;
        }
        if (msg.t === "layout" && adminVids.has(vid)) {
          layoutOverlay = msg.overlay !== false;
          localStorage.setItem("layoutOverlay", layoutOverlay ? "1" : "0");
          broadcast({ t: "layout", overlay: layoutOverlay });
          hostNote("Chat přes video: " + (layoutOverlay ? "zapnuto" : "vypnuto") + " (" + v.name + ").");
          return;
        }
        if (msg.t === "sync" && adminVids.has(vid)) {
          setSync(Number(msg.ms));
          return;
        }
        if (msg.t !== "chat") return;
        if (!msg.sticker && normalize(msg.text) === normalize(C.ADMIN_PHRASE)) {
          if (!adminVids.has(vid)) setAdmin(vid, true, true);
          else setAdmin(vid, true, false);
          return; // příkaz se do chatu nepíše
        }
        if (msg.sticker) {
          if (C.STICKERS.includes(msg.sticker)) addMessage({ t: "chat", name: v.name, sticker: msg.sticker, text: "poslal(a) samolepku", ts: Date.now() }, true);
          return;
        }
        const text = S.clean(msg.text, 300);
        if (text) addMessage({ t: "chat", name: v.name, text, ts: Date.now() }, true);
      });

      conn.on("close", () => {
        const v = viewers.get(vid);
        if (accepted && v && v.conn === conn) dropViewer(vid, true);
      });
    });
  }
  startPeer();
  S.renderSeats($("seats"), []);

  // ---------- získání obrazu ----------
  async function getNativeTracks() {
    // Obraz (JPEG snímky) a zvuk (PCM) z aplikace chodí rychlým místním kanálem.
    const useGenerator = typeof MediaStreamTrackGenerator === "function" && typeof VideoFrame === "function";
    let track, write, canvas, ctx;
    if (useGenerator) {
      const gen = new MediaStreamTrackGenerator({ kind: "video" });
      const writer = gen.writable.getWriter();
      track = gen;
      write = (bmp) => {
        const frame = new VideoFrame(bmp, { timestamp: Math.round(performance.now() * 1000) });
        writer.write(frame).catch(() => {}).finally(() => { try { frame.close(); } catch (_) {} });
      };
      write.raw = (frame) => {
        writer.write(frame).catch(() => {}).finally(() => { try { frame.close(); } catch (_) {} });
      };
    } else {
      canvas = document.createElement("canvas");
      canvas.width = 1280; canvas.height = 720;
      ctx = canvas.getContext("2d");
      track = canvas.captureStream(C.APP_FPS).getVideoTracks()[0];
      write = (bmp) => {
        const bw = bmp.displayWidth || bmp.width, bh = bmp.displayHeight || bmp.height;
        if (canvas.width !== bw || canvas.height !== bh) {
          canvas.width = bw; canvas.height = bh;
        }
        ctx.drawImage(bmp, 0, 0);
      };
    }

    let videoMode = "jpeg", vp8Ok = false, vp8Software = false;

    // Zvuk z telefonu: 48 kHz, stereo, 16 bit.
    const wantAudio = native.canCaptureAudio && native.canCaptureAudio(); // vypnutí řeší zesílení
    let audioTrack = null, writeAudio = null;
    if (wantAudio && typeof MediaStreamTrackGenerator === "function" && typeof AudioData === "function") {
      const agen = new MediaStreamTrackGenerator({ kind: "audio" });
      const awriter = agen.writable.getWriter();
      audioTrack = agen;
      let samples = 0;
      writeAudio = (buf) => {
        const frames = buf.byteLength / 4;
        const data = new AudioData({
          format: "s16", sampleRate: 48000, numberOfChannels: 2, numberOfFrames: frames,
          timestamp: Math.round((samples / 48000) * 1e6), data: buf
        });
        samples += frames;
        audioChunks++;
        awriter.write(data).catch(() => {});
      };
    }

    // Počítadlo skutečných snímků za sekundu (zobrazuje se pod tlačítky).
    let frames = 0, audioChunks = 0;
    stopTicker(fpsTimer);
    fpsTimer = S.ticker(1000, () => {
      if (!stream) return;
      const snd = !audioTrack ? "zvuk z mobilu vypnutý" : audioChunks > 0 ? "zvuk z mobilu jede" : "zvuk z mobilu: ticho";
      status("Vysíláš obrazovku mobilu – " + frames + " snímků/s (" + (videoMode === "jpeg" ? "JPEG" : levelName()) + "), " + snd + ".");
      frames = 0; audioChunks = 0;
    });

    const ws = new WebSocket("ws://127.0.0.1:" + native.port() + "/" + native.token());
    ws.binaryType = "arraybuffer";
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error("Nepodařilo se otevřít kanál k aplikaci."));
    });
    // H.264 z hardwarového enkodéru telefonu → hardwarový dekodér tady.
    let decoder = null, waitKey = true;
    const output = useGenerator
      ? (frame) => { write.raw(frame); frames++; }
      : (frame) => { write(frame); frame.close(); frames++; };
    // Fronta pro zdržení obrazu (záporná synchronizace). Bez časovačů – snímky
    // se pouštějí při příchodu dalších, takže to funguje i na pozadí.
    const queue = [];
    const writeFrame = (frame) => {
      const now = performance.now();
      if (videoDelayMs <= 0 && !queue.length) { output(frame); return; }
      queue.push({ frame, due: now + videoDelayMs });
      while (queue.length && (queue[0].due <= now || queue.length > 120)) output(queue.shift().frame);
    };
    // ---- Samoopravný dekodér ----
    // Telefon posílá VP8 (nebo H.264, když VP8 neumí). VP8 se tu dekóduje softwarově,
    // takže to funguje i na pozadí – Android stránce na pozadí bere jen hardwarový dekodér.
    // Při potížích se jen obnoví dekodér od dalšího klíčového snímku (chvíli kostičky).
    let codecKind = "h264", lastChunkAt = 0, lastOutAt = 0, failures = [];
    let configChanged = true;
    const levelName = () => (codecKind === "vp8" ? "VP8" : "H.264");

    function resetDecoder() {
      if (decoder && decoder.state !== "closed") { try { decoder.close(); } catch (_) {} }
      decoder = null; waitKey = true;
      if (ws.readyState === 1) ws.send("k");
    }

    function newDecoder(codec) {
      if (decoder && decoder.state !== "closed") { try { decoder.close(); } catch (_) {} }
      const d = new VideoDecoder({
        output: (f) => { lastOutAt = performance.now(); writeFrame(f); },
        error: (e) => { console.warn("decoder", e); if (decoder === d) failure(); }
      });
      const cfg = { codec, optimizeForLatency: true };
      if (codec === "vp8" && vp8Software) cfg.hardwareAcceleration = "prefer-software";
      d.configure(cfg);
      d.__codec = codec;
      decoder = d;
      lastOutAt = performance.now();
    }

    function failure() {
      const now = performance.now();
      failures = failures.filter((t) => now - t < 10000);
      failures.push(now);
      resetDecoder();
      // H.264 opakovaně selhává (typicky na pozadí) → požádej telefon o VP8.
      if (codecKind === "h264" && vp8Ok && failures.length >= 2 && ws.readyState === 1) {
        failures = [];
        vp8Fallback = true;
        ws.send("v");
      }
    }

    // Hlídač: data chodí, ale dekodér nic nevydává → oprava.
    const decoderWatch = S.ticker(500, () => {
      if (!stream) return;
      const now = performance.now();
      if (now - lastChunkAt < 1000 && decoder && now - lastOutAt > 1500) failure();
    });
    // Zpátky v aplikaci a jede nouzový softwarový VP8 → přepni zpátky na rychlý H.264.
    let vp8Fallback = false;
    const onVisible = () => {
      if (document.visibilityState === "visible" && vp8Fallback && codecKind === "vp8" && ws.readyState === 1) {
        vp8Fallback = false;
        ws.send("h");
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    function handleConfig(buf) {
      // Nový enkodér (start, otočení, změna kodeku) → nový dekodér od klíčového snímku.
      const view = new DataView(buf);
      if (buf.byteLength >= 6) codecKind = view.getUint8(5) === 2 ? "vp8" : "h264";
      configChanged = true;
      resetDecoder();
    }

    function handleH264(buf) {
      lastChunkAt = performance.now();
      const view = new DataView(buf);
      const key = view.getUint8(1) === 1;
      const ts = Number(view.getBigInt64(2));
      const data = new Uint8Array(buf, 10);
      if (key) {
        const codec = codecKind === "vp8" ? "vp8" : S.avcCodecString(data);
        if (configChanged || !decoder || decoder.state === "closed" || decoder.__codec !== codec) {
          newDecoder(codec);
          configChanged = false;
        }
        waitKey = false;
      }
      if (!decoder || waitKey) return;
      // Když dekodér nestíhá, raději počkej na další klíčový snímek, než aby rostlo zpoždění.
      if (decoder.decodeQueueSize > 10) { waitKey = true; ws.send("k"); return; }
      decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: ts, data }));
    }

    ws.onmessage = async (ev) => {
      if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength < 2) return;
      const type = new Uint8Array(ev.data, 0, 1)[0];
      if (type === 2) {
        if (writeAudio) writeAudio(ev.data.slice(1));
        return;
      }
      if (type === 3) {
        try { handleH264(ev.data); } catch (e) { console.warn("h264", e); failure(); }
        return;
      }
      if (type === 4) { handleConfig(ev.data); return; }
      try {
        const bmp = await createImageBitmap(new Blob([new Uint8Array(ev.data, 1)], { type: "image/jpeg" }));
        if (typeof VideoFrame === "function") {
          writeFrame(new VideoFrame(bmp, { timestamp: Math.round(performance.now() * 1000) }));
        } else {
          write(bmp);
          frames++;
        }
        bmp.close();
      } catch (e) {
        console.warn("frame", e);
      } finally {
        if (ws.readyState === 1) ws.send("f");
      }
    };

    const started = new Promise((resolve, reject) => {
      window.onNativeCaptureStarted = () => resolve();
      window.onNativeCaptureDenied = () => reject(new Error("denied"));
    });
    window.onNativeCaptureStopped = () => { if (stream) stopLive(); };
    let mode = "jpeg";
    if (typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function") {
      try {
        const sw = await VideoDecoder.isConfigSupported({ codec: "vp8", hardwareAcceleration: "prefer-software" });
        vp8Software = !!sw.supported;
        vp8Ok = vp8Software || !!(await VideoDecoder.isConfigSupported({ codec: "vp8" })).supported;
      } catch (_) {}
      try {
        const sup = await VideoDecoder.isConfigSupported({ codec: "avc1.42e01f" });
        if (vp8Ok) mode = "auto"; else if (sup.supported) mode = "h264";
      } catch (_) { if (vp8Ok) mode = "auto"; }
    }
    videoMode = mode;
    if (native.setLongSide) native.setLongSide(C.CAPTURE_LONG_SIDE || 1280);
    native.start(C.APP_FPS, !!audioTrack, mode);
    try {
      await started;
    } catch (e) {
      ws.close();
      throw e;
    }
    nativeStop = () => {
      native.stop(); ws.close();
      try { decoderWatch.terminate ? decoderWatch.terminate() : clearInterval(decoderWatch); } catch (_) {}
      document.removeEventListener("visibilitychange", onVisible);
      if (decoder && decoder.state !== "closed") decoder.close();
      while (queue.length) { try { queue.shift().frame.close(); } catch (_) {} }
    };
    return audioTrack ? [track, audioTrack] : [track];
  }

  // Smíchá víc zvukových stop (zvuk z mobilu + mikrofon) do jedné.
  let mixCtx = null;
  // Zvuk: zdroj videa (zvuk z mobilu / obrazovky) a mikrofon mají vlastní zesílení,
  // takže je jde zapínat a vypínat za běhu (i správcem). Všechno jde přes zpožďovač
  // kvůli synchronizaci s obrazem. Výstupní stopa existuje vždy, i když je ticho.
  let delayNode = null, gainMedia = null, gainMic = null, micTrack = null, micSource = null;
  const audioOn = { media: true, mic: false };

  function mixAudio(mediaTracks) {
    mixCtx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    const dest = mixCtx.createMediaStreamDestination();
    delayNode = mixCtx.createDelay(2);
    delayNode.delayTime.value = Math.max(0, syncMs()) / 1000;
    delayNode.connect(dest);
    gainMedia = mixCtx.createGain();
    gainMic = mixCtx.createGain();
    gainMedia.gain.value = audioOn.media ? 1 : 0;
    gainMic.gain.value = 0;
    gainMedia.connect(delayNode);
    gainMic.connect(delayNode);
    for (const t of mediaTracks) mixCtx.createMediaStreamSource(new MediaStream([t])).connect(gainMedia);
    mixCtx.resume().catch(() => {});
    return dest.stream.getAudioTracks();
  }

  function setMediaAudio(on) {
    audioOn.media = !!on;
    $("phoneAudio").checked = audioOn.media;
    if (gainMedia) gainMedia.gain.setTargetAtTime(audioOn.media ? 1 : 0, mixCtx.currentTime, 0.03);
  }

  async function setMic(on) {
    audioOn.mic = !!on;
    $("mic").checked = audioOn.mic;
    if (!mixCtx) return; // projeví se při spuštění streamu
    if (audioOn.mic && !micTrack) {
      try {
        const m = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        micTrack = m.getAudioTracks()[0];
        micSource = mixCtx.createMediaStreamSource(new MediaStream([micTrack]));
        micSource.connect(gainMic);
      } catch (e) {
        audioOn.mic = false;
        $("mic").checked = false;
        hostNote("Mikrofon se nepodařilo zapnout.");
        return;
      }
    }
    gainMic.gain.setTargetAtTime(audioOn.mic ? 1 : 0, mixCtx.currentTime, 0.03);
    if (!audioOn.mic && micTrack) {
      // Mikrofon úplně uvolni (zhasne i indikátor nahrávání v telefonu).
      setTimeout(() => {
        if (audioOn.mic || !micTrack) return;
        try { micSource.disconnect(); } catch (_) {}
        micTrack.stop(); micTrack = null; micSource = null;
      }, 200);
    }
  }

  $("phoneAudio").addEventListener("change", () => setMediaAudio($("phoneAudio").checked));
  $("mic").addEventListener("change", () => setMic($("mic").checked));

  function syncMs() {
    const raw = localStorage.getItem("syncMs");
    const v = Number(raw);
    return raw !== null && Number.isFinite(v) ? v : C.AUDIO_DELAY_MS;
  }
  function syncLabel(v) {
    if (v > 0) return "+" + v + " ms (zvuk později)";
    if (v < 0) return v + " ms (obraz později)";
    return "0 ms";
  }
  function setSync(v) {
    if (!Number.isFinite(v)) return;
    v = Math.max(-800, Math.min(800, Math.round(v / 2) * 2));
    localStorage.setItem("syncMs", String(v));
    $("audioDelay").value = v;
    $("audioDelayVal").textContent = syncLabel(v);
    if (delayNode) delayNode.delayTime.setTargetAtTime(Math.max(0, v) / 1000, mixCtx.currentTime, 0.05);
    videoDelayMs = Math.max(0, -v);
  }
  let videoDelayMs = 0;
  $("audioDelay").addEventListener("input", () => setSync(Number($("audioDelay").value)));
  document.querySelectorAll(".controls .btn-step").forEach((b) =>
    b.addEventListener("click", () => setSync(syncMs() + Number(b.dataset.step))));
  setSync(syncMs());

  async function getVideoTrack(source) {
    if (source === "app") return getNativeTracks();
    if (source === "screen") {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60 }, height: { max: 1080 } }, audio: true });
      return s.getTracks();
    }
    const s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: source === "camera-front" ? "user" : "environment", width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    return s.getVideoTracks()[0];
  }

  // ---------- start / stop ----------
  async function startLive() {
    goLive.disabled = true;
    status("Spouštím…");
    try {
      const source = $("source").value;
      let tracks = await getVideoTrack(source);
      if (!Array.isArray(tracks)) tracks = [tracks];
      const video = tracks.find((t) => t.kind === "video");
      if (video && "contentHint" in video) video.contentHint = source === "app" || source === "screen" ? "detail" : "motion";
      if (video) video.addEventListener("ended", () => stream && stopLive());
      const audio = tracks.filter((t) => t.kind === "audio");
      stream = new MediaStream([...(video ? [video] : []), ...mixAudio(audio)]);
      stream.__sources = audio;
      if (audioOn.mic) await setMic(true);
      preview.srcObject = stream;
      preview.play().catch(() => {});
      setLiveUI(true);
      renderViewerStats();
      broadcast({ t: "live", live: true });
      if (window.ChatLogs) ChatLogs.streamStarted();
      status("Vysíláš.");
      // Nejdřív zkus Cloudflare SFU (jedno odeslání pro všechny), jinak napřímo.
      const viaSfu = await startSfu();
      if (!viaSfu) for (const v of viewers.values()) { v.dest = null; v.lastCallAt = 0; callViewer(v.vid); }
      for (const v of viewers.values()) if (adminVids.has(v.vid)) safeSend(v.conn, { t: "micResend" });
    } catch (e) {
      console.warn(e);
      stream = null;
      stopTicker(fpsTimer);
      status(e && e.message === "denied" ? "Snímání obrazovky bylo zamítnuto." : "Zdroj se nepodařilo spustit: " + (e.message || e));
    } finally {
      goLive.disabled = false;
    }
  }

  function stopLive() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      (stream.__sources || []).forEach((t) => t.stop());
    }
    stream = null;
    stopSfu();
    broadcastSfu();
    if (micTrack) { micTrack.stop(); micTrack = null; micSource = null; }
    for (const vid of [...remoteMics.keys()]) detachRemoteMic(vid);
    for (const v of viewers.values()) v.dest = null;
    if (mixCtx) { mixCtx.close().catch(() => {}); mixCtx = null; delayNode = null; gainMedia = null; gainMic = null; }
    blocked.clear(); // po konci vysílání se vyhození můžou zase vrátit
    if (nativeStop) { nativeStop(); nativeStop = null; }
    stopTicker(fpsTimer);
    for (const v of viewers.values()) { if (v.call) { try { v.call.close(); } catch (_) {} v.call = null; } v.stats = null; }
    renderViewerStats();
    preview.srcObject = null;
    setLiveUI(false);
    broadcast({ t: "live", live: false });
    if (window.ChatLogs) ChatLogs.streamStopped();
    status("Stream ukončen.");
  }

  goLive.addEventListener("click", () => (stream ? stopLive() : startLive()));
  if (window.ChatLogs) ChatLogs.setup(native);

  // ---------- chat ----------
  S.setupStickers($("stickerBtn"), $("stickerPanel"), (file) => {
    addMessage({ t: "chat", host: true, name: C.STREAMER_NAME, sticker: file, text: "poslal samolepku", ts: Date.now() });
  });

  $("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = S.clean($("chatInput").value, 300);
    if (!text) return;
    addMessage({ t: "chat", host: true, name: C.STREAMER_NAME, text, ts: Date.now() });
    $("chatInput").value = "";
  });

  // Testovací háček
  window.__host = { get sfu() { return sfuPub; }, viewers, get stream() { return stream; }, room, get peer() { return peer; } };
})();
