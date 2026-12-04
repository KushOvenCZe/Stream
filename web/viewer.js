// Stránka diváka.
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

  function showEmpty(title, text) {
    $("emptyTitle").textContent = title;
    $("emptyText").textContent = text;
    $("empty").hidden = false;
  }

  function setLive(live) {
    $("livePill").textContent = live ? "Živě" : "Offline";
    $("livePill").classList.toggle("is-live", live);
    if (!live) {
      video.srcObject = null;
      showEmpty("Stream teď neběží", "Jakmile " + C.STREAMER_NAME + " začne vysílat, obraz se tu objeví sám.");
    }
  }

  const room = new URLSearchParams(location.search).get("r");
  if (!room) {
    showEmpty("V odkazu chybí kód streamu", "Požádej streamera o celý odkaz.");
    return;
  }

  // ---------- jméno ----------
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

  // ---------- připojení ----------
  showEmpty("Připojuji se…", "Načítám nastavení…");
  const iceServers = await S.loadIceServers();
  const diag = { server: "připojuji", chat: "–", video: "–", route: "" };
  setInterval(async () => {
    if (conn && conn.peerConnection) diag.chat = conn.open ? "ok" : conn.peerConnection.iceConnectionState;
    if (videoCall && videoCall.peerConnection) {
      diag.video = videoCall.peerConnection.iceConnectionState;
      diag.route = await S.routeOf(videoCall.peerConnection);
    } else if (conn && conn.open && !diag.route) {
      diag.route = await S.routeOf(conn.peerConnection);
    }
    $("diag").textContent =
      "Server: " + diag.server + " | TURN: " + S.turnCount(iceServers) +
      " | Chat: " + diag.chat + " | Video: " + diag.video + (diag.route ? " | Spojení: " + diag.route : "");
  }, 1000);
  let videoCall = null;
  const hostId = S.hostPeerId(room);
  let peer = null;
  let conn = null;
  let retryTimer = null;
  let full = false;

  function setChatEnabled(on) {
    input.disabled = !on;
    sendBtn.disabled = !on;
    $("stickerBtn").disabled = !on;
    if (!on) $("stickerPanel").hidden = true;
  }
  setChatEnabled(false);

  function scheduleRetry() {
    if (full) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connectToHost, 4000);
  }

  let failReason = "";

  function connectToHost() {
    if (!peer || peer.destroyed) return;
    if (peer.disconnected) { peer.reconnect(); return; }
    if (conn && conn.open) return;
    if (conn) { try { conn.close(); } catch (_) {} }
    showEmpty("Připojuji se…", "Navazuji spojení se streamerem…");
    conn = peer.connect(hostId, { reliable: true, metadata: { name: myName } });
    const thisConn = conn;
    // Když se spojení nenaváže do 20 s, zkusíme to znovu.
    setTimeout(() => {
      if (thisConn === conn && !thisConn.open) {
        failReason = "Spojení se streamerem se nepodařilo navázat. Zkouším znovu…";
        try { thisConn.close(); } catch (_) {}
        showEmpty("Nedaří se spojit", failReason);
        scheduleRetry();
      }
    }, 20000);

    conn.on("open", () => {
      failReason = "";
      setChatEnabled(true);
    });

    conn.on("data", (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.t === "hello") {
        messages.innerHTML = "";
        (msg.history || []).forEach((m) => S.renderMessage(messages, m, myName));
        setLive(!!msg.live);
        if (msg.live && !video.srcObject) showEmpty("Načítám obraz…", "Navazuji spojení se streamerem.");
      } else if (msg.t === "chat") {
        S.renderMessage(messages, msg, myName);
      } else if (msg.t === "live") {
        setLive(!!msg.live);
      } else if (msg.t === "viewers") {
        S.renderSeats($("seats"), msg.names || []);
      } else if (msg.t === "kicked") {
        full = true; // už se znovu nepřipojovat
        clearTimeout(retryTimer);
        video.srcObject = null;
        $("livePill").textContent = "Offline";
        $("livePill").classList.remove("is-live");
        showEmpty("Streamer tě ze streamu odpojil", "Do konce tohoto vysílání se nemůžeš vrátit.");
        setChatEnabled(false);
      } else if (msg.t === "full") {
        full = true;
        showEmpty("Stream je plný", "Sledovat můžou najednou jen " + C.MAX_VIEWERS + " lidé. Zkus to později.");
        setChatEnabled(false);
      }
    });

    conn.on("close", () => {
      setChatEnabled(false);
      if (full || thisConn !== conn || failReason) return;
      setLive(false);
      showEmpty("Spojení se ztratilo", "Zkouším se znovu připojit…");
      scheduleRetry();
    });
    conn.on("error", scheduleRetry);
  }

  function startPeer() {
    peer = new Peer(undefined, S.peerOptions(iceServers));
    showEmpty("Připojuji se…", "Připojuji se k serveru…");
    const serverTimer = setTimeout(() => {
      if (!peer.open) { diag.server = "nedostupný"; showEmpty("Nejde se spojit se serverem", "Signalizační server neodpovídá. Zkus obnovit stránku."); }
    }, 12000);
    peer.on("open", () => { clearTimeout(serverTimer); diag.server = "ok"; connectToHost(); });
    peer.on("disconnected", () => setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 2000));
    peer.on("error", (err) => {
      if (err.type === "peer-unavailable") {
        showEmpty("Streamer není online", "Až zapne vysílání, připojím se sám.");
        setChatEnabled(false);
        scheduleRetry();
      } else if (err.type === "network" || err.type === "server-error" || err.type === "socket-error") {
        showEmpty("Nejde se spojit se serverem", "Zkontroluj internet. Zkouším to znovu…");
        scheduleRetry();
      } else {
        console.warn(err);
      }
    });

    // Streamer nám "zavolá" s videem.
    peer.on("call", (call) => {
      videoCall = call;
      call.answer();
      call.on("stream", (stream) => {
        video.srcObject = stream;
        $("empty").hidden = true;
        $("livePill").textContent = "Živě";
        $("livePill").classList.add("is-live");
        video.play().catch(() => {});
        $("unmute").hidden = !(video.muted && stream.getAudioTracks().length);
      });
    });
  }

  startPeer();

  // ---------- video ----------
  video.addEventListener("resize", () => {
    $("screen").classList.toggle("is-portrait", video.videoHeight > video.videoWidth);
  });

  $("unmute").addEventListener("click", () => {
    video.muted = false;
    video.play().catch(() => {});
    $("unmute").hidden = true;
  });

  $("fullscreen").addEventListener("click", () => {
    const el = $("screen");
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => video.webkitEnterFullscreen && video.webkitEnterFullscreen());
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  });

  // ---------- chat ----------
  S.setupStickers($("stickerBtn"), $("stickerPanel"), (file) => {
    if (conn && conn.open) conn.send({ t: "chat", sticker: file });
  });

  $("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = S.clean(input.value, 300);
    if (!text || !conn || !conn.open) return;
    conn.send({ t: "chat", text });
    input.value = "";
  });
})();
