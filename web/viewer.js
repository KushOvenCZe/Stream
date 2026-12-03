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
  const iceServers = await S.loadIceServers();
  const hostId = S.hostPeerId(room);
  let peer = null;
  let conn = null;
  let retryTimer = null;
  let full = false;

  function setChatEnabled(on) {
    input.disabled = !on;
    sendBtn.disabled = !on;
  }

  function scheduleRetry() {
    if (full) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connectToHost, 4000);
  }

  function connectToHost() {
    if (!peer || peer.destroyed) return;
    if (peer.disconnected) { peer.reconnect(); return; }
    if (conn && conn.open) return;
    conn = peer.connect(hostId, { reliable: true, metadata: { name: myName } });

    conn.on("open", () => {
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
      } else if (msg.t === "full") {
        full = true;
        showEmpty("Stream je plný", "Sledovat můžou najednou jen " + C.MAX_VIEWERS + " lidé. Zkus to později.");
        setChatEnabled(false);
      }
    });

    conn.on("close", () => {
      setChatEnabled(false);
      if (full) return;
      setLive(false);
      showEmpty("Spojení se ztratilo", "Zkouším se znovu připojit…");
      scheduleRetry();
    });
    conn.on("error", scheduleRetry);
  }

  function startPeer() {
    peer = new Peer(undefined, S.peerOptions(iceServers));
    peer.on("open", connectToHost);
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
  $("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = S.clean(input.value, 300);
    if (!text || !conn || !conn.open) return;
    conn.send({ t: "chat", text });
    input.value = "";
  });
})();
