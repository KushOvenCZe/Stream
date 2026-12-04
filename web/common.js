// Společné funkce pro vysílač i diváka.
(function () {
  const C = window.STREAM_CONFIG;

  // Pro testování lze přepsat PeerJS server: localStorage.peerServer = '{"host":"localhost","port":9000,"path":"/","secure":false}'
  function peerOptions(iceServers) {
    const opts = { debug: 1, config: { iceServers } };
    try {
      const override = localStorage.getItem("peerServer");
      if (override) Object.assign(opts, JSON.parse(override));
    } catch (_) {}
    return opts;
  }

  async function loadIceServers() {
    let servers = [...C.ICE_SERVERS, ...(C.EXTRA_ICE_SERVERS || [])];
    if (C.TURN_CREDENTIALS_URL) {
      try {
        // V aplikaci se čerstvé údaje berou z webu (GitHub Pages), ne z APK.
        const inApp = location.hostname === "appassets.androidplatform.net";
        const url = /^https?:/.test(C.TURN_CREDENTIALS_URL) || !inApp
          ? C.TURN_CREDENTIALS_URL
          : C.VIEWER_URL + C.TURN_CREDENTIALS_URL;
        const res = await fetch(url, { cache: "no-store" });
        let turn = await res.json();
        if (turn && turn.iceServers) turn = turn.iceServers;
        if (Array.isArray(turn)) servers = servers.concat(turn);
      } catch (e) {
        console.warn("TURN se nepodařilo načíst", e);
      }
    }
    return servers;
  }

  function hostPeerId(room) {
    return "stistkar-stream-" + room;
  }

  function randomRoom() {
    const a = "abcdefghjkmnpqrstuvwxyz23456789";
    let s = "";
    const r = crypto.getRandomValues(new Uint8Array(8));
    for (const n of r) s += a[n % a.length];
    return s;
  }

  function clean(text, max) {
    return String(text || "").replace(/\s+/g, " ").trim().slice(0, max);
  }

  function timeLabel(ts) {
    const d = new Date(ts);
    return d.getHours().toString().padStart(2, "0") + ":" + d.getMinutes().toString().padStart(2, "0");
  }

  // Vykreslí zprávu do seznamu chatu.
  function renderMessage(list, msg, mineName, force) {
    const nearBottom = force || list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    const li = document.createElement("li");
    li.className = "msg" + (msg.host ? " msg-host" : "") + (msg.system ? " msg-system" : "");
    if (msg.system) {
      li.textContent = msg.text;
    } else {
      const head = document.createElement("div");
      head.className = "msg-head";
      const name = document.createElement("span");
      name.className = "msg-name";
      name.textContent = msg.name + (mineName && msg.name === mineName && !msg.host ? " (ty)" : "");
      const time = document.createElement("time");
      time.textContent = timeLabel(msg.ts);
      head.append(name, time);
      li.append(head);
      if (msg.sticker && C.STICKERS.includes(msg.sticker)) {
        const img = document.createElement("img");
        img.className = "msg-sticker";
        img.src = "stickers/" + msg.sticker;
        img.alt = "samolepka";
        img.addEventListener("load", () => { if (nearBottom) list.scrollTop = list.scrollHeight; });
        li.append(img);
      } else {
        const body = document.createElement("p");
        body.textContent = msg.text;
        li.append(body);
      }
    }
    list.appendChild(li);
    while (list.children.length > 200) list.firstChild.remove();
    if (nearBottom) list.scrollTop = list.scrollHeight;
  }

  // Dvě "sedadla" pro diváky v horní liště.
  function renderSeats(el, names, onPick) {
    el.innerHTML = "";
    for (let i = 0; i < C.MAX_VIEWERS; i++) {
      const name = names[i];
      const seat = document.createElement(onPick && name ? "button" : "span");
      if (onPick && name) {
        seat.type = "button";
        seat.addEventListener("click", () => onPick(i, name));
        seat.setAttribute("aria-label", name + " – možnosti");
      }
      seat.className = "seat" + (name ? " seat-taken" : "");
      seat.title = name ? name + " se dívá" : "volné místo";
      seat.textContent = name ? name.charAt(0).toUpperCase() : "";
      el.appendChild(seat);
    }
    el.setAttribute("aria-label", names.length + " z " + C.MAX_VIEWERS + " diváků");
  }

  function turnCount(servers) {
    return servers.filter((s) => [].concat(s.urls || s.url || []).some((u) => /^turns?:/.test(u))).length;
  }

  // Zjistí, jakou cestou spojení vede: přímo, nebo přes TURN server.
  async function routeOf(pc) {
    if (!pc || !pc.getStats) return "";
    try {
      const stats = await pc.getStats();
      let pair = null;
      stats.forEach((r) => {
        if (r.type === "transport" && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId);
      });
      if (!pair) stats.forEach((r) => { if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") pair = r; });
      if (!pair) return "";
      const local = stats.get(pair.localCandidateId);
      const remote = stats.get(pair.remoteCandidateId);
      const relay = (local && local.candidateType === "relay") || (remote && remote.candidateType === "relay");
      if (relay) return "přes TURN";
      const lan = local && local.candidateType === "host" && remote && (remote.candidateType === "host" || remote.candidateType === "prflx");
      return lan ? "přes místní síť" : "přímé";
    } catch (_) { return ""; }
  }

  // Panel se samolepkami pod chatem. onPick(soubor) se zavolá po výběru.
  function setupStickers(toggleBtn, panel, onPick) {
    for (const file of C.STICKERS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sticker-btn";
      b.setAttribute("aria-label", "Poslat samolepku");
      const img = document.createElement("img");
      img.src = "stickers/" + file;
      img.alt = "";
      img.loading = "lazy";
      b.append(img);
      b.addEventListener("click", () => { onPick(file); panel.hidden = true; toggleBtn.setAttribute("aria-expanded", "false"); });
      panel.append(b);
    }
    const close = () => { panel.hidden = true; toggleBtn.setAttribute("aria-expanded", "false"); };
    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      panel.hidden = !panel.hidden;
      toggleBtn.setAttribute("aria-expanded", String(!panel.hidden));
    });
    // Klepnutí jinam nebo Esc panel zavře.
    document.addEventListener("click", (e) => { if (!panel.hidden && !panel.contains(e.target)) close(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  }

  // Z H.264 (Annex B) vytáhne SPS a sestaví řetězec kodeku, např. "avc1.42c01f".
  function avcCodecString(data) {
    for (let i = 0; i + 4 < data.length; i++) {
      if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3] & 0x1f) === 7) {
        const hex = (b) => b.toString(16).padStart(2, "0");
        return "avc1." + hex(data[i + 4]) + hex(data[i + 5]) + hex(data[i + 6]);
      }
    }
    return "avc1.42e01f";
  }

  // Časovač, který Android nezpomalí, když je aplikace/karta na pozadí
  // (časovače ve Web Workeru se neškrtí jako na hlavní stránce).
  function ticker(ms, fn) {
    try {
      const src = "setInterval(() => postMessage(0), " + ms + ");";
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      w.onmessage = fn;
      return w;
    } catch (_) {
      return setInterval(fn, ms);
    }
  }

  // Přeuspořádá kodeky v SDP tak, aby video šlo v H.264 – telefon ho kóduje
  // hardwarově (VP8 by kódoval procesor a nestíhal).
  function preferH264(sdp) {
    const lines = sdp.split("\r\n");
    const mIdx = lines.findIndex((l) => l.startsWith("m=video"));
    if (mIdx < 0) return sdp;
    let end = lines.findIndex((l, i) => i > mIdx && l.startsWith("m="));
    if (end < 0) end = lines.length;
    const h264 = [], h264Best = [];
    for (let i = mIdx; i < end; i++) {
      const m = lines[i].match(/^a=rtpmap:(\d+) H264\/90000/i);
      if (m) h264.push(m[1]);
    }
    if (!h264.length) return sdp;
    for (let i = mIdx; i < end; i++) {
      const m = lines[i].match(/^a=fmtp:(\d+) (.*)$/);
      if (m && h264.includes(m[1]) && /packetization-mode=1/.test(m[2])) h264Best.push(m[1]);
    }
    const first = [...h264Best, ...h264.filter((p) => !h264Best.includes(p))];
    const parts = lines[mIdx].split(" ");
    const pts = parts.slice(3);
    lines[mIdx] = [...parts.slice(0, 3), ...first, ...pts.filter((p) => !first.includes(p))].join(" ");
    return lines.join("\r\n");
  }

  // Pevné meze datového toku pro video (Chrome je bere z SDP): nedovolí
  // enkodéru spadnout pod minimum → obraz se nerozmazává.
  function tuneBitrate(sdp, maxOverride) {
    const max = maxOverride || C.MAX_BITRATE_KBPS;
    const min = Math.min(C.MIN_BITRATE_KBPS, max), start = Math.min(C.START_BITRATE_KBPS, max);
    if (!min) return sdp;
    const lines = sdp.split("\r\n");
    const mIdx = lines.findIndex((l) => l.startsWith("m=video"));
    if (mIdx < 0) return sdp;
    let end = lines.findIndex((l, i) => i > mIdx && l.startsWith("m="));
    if (end < 0) end = lines.length;
    const video = [];
    for (let i = mIdx; i < end; i++) {
      const m = lines[i].match(/^a=rtpmap:(\d+) (H264|VP8|VP9|AV1)\/90000/i);
      if (m) video.push(m[1]);
    }
    const params = "x-google-min-bitrate=" + min + ";x-google-start-bitrate=" + start + ";x-google-max-bitrate=" + max;
    for (let i = mIdx; i < end; i++) {
      const m = lines[i].match(/^a=fmtp:(\d+) (.*)$/);
      if (m && video.includes(m[1]) && !/x-google-min-bitrate/.test(m[2])) lines[i] += ";" + params;
    }
    // Kodeky bez řádku fmtp (VP8) dostanou nový.
    for (const pt of video) {
      if (!lines.some((l, i) => i > mIdx && i < end && l.startsWith("a=fmtp:" + pt + " "))) {
        const at = lines.findIndex((l, i) => i > mIdx && i < end && l.startsWith("a=rtpmap:" + pt + " "));
        if (at > 0) { lines.splice(at + 1, 0, "a=fmtp:" + pt + " " + params); end++; }
      }
    }
    return lines.join("\r\n");
  }

  // Statistiky odesílaného videa (pro streamera): fps, kodek, HW/SW, co brzdí.
  async function outboundStats(pc) {
    if (!pc || !pc.getStats) return null;
    try {
      const stats = await pc.getStats();
      let out = null, codec = null, pair = null;
      stats.forEach((r) => {
        if (r.type === "outbound-rtp" && r.kind === "video") out = r;
        if (r.type === "transport" && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId);
      });
      if (!out) return null;
      if (out.codecId) codec = stats.get(out.codecId);
      return {
        fps: Math.round(out.framesPerSecond || 0),
        w: out.frameWidth || 0,
        h: out.frameHeight || 0,
        codec: codec ? codec.mimeType.replace("video/", "") : "?",
        hw: out.powerEfficientEncoder === true ? "HW" : out.powerEfficientEncoder === false ? "SW" : "",
        limit: out.qualityLimitationReason || "none",
        kbps: pair && pair.availableOutgoingBitrate ? Math.round(pair.availableOutgoingBitrate / 1000) : 0
      };
    } catch (_) { return null; }
  }

  // Statistiky přijímaného videa u diváka (ztráty, zahozené snímky, zamrznutí).
  function makeInboundMeter() {
    let prev = null;
    return async function (pc) {
      if (!pc || !pc.getStats) return null;
      try {
        const stats = await pc.getStats();
        let inb = null, pair = null;
        stats.forEach((r) => {
          if (r.type === "inbound-rtp" && r.kind === "video") inb = r;
          if (r.type === "transport" && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId);
        });
        if (!inb) return null;
        const cur = {
          t: inb.timestamp, recv: inb.packetsReceived || 0, lost: inb.packetsLost || 0,
          dropped: inb.framesDropped || 0, decoded: inb.framesDecoded || 0, received: inb.framesReceived || 0,
          freezes: inb.freezeCount || 0, plis: inb.pliCount || 0
        };
        const codec = inb.codecId && stats.get(inb.codecId);
        let res = {
          codec: codec ? codec.mimeType.replace("video/", "") : "",
          dec: inb.powerEfficientDecoder === true ? "HW" : inb.powerEfficientDecoder === false ? "SW" : "",
          rtt: pair && pair.currentRoundTripTime ? Math.round(pair.currentRoundTripTime * 1000) : 0,
          kbps: 0, loss: 0, droppedPs: 0, recvFps: 0, freezes: cur.freezes
        };
        if (prev && cur.t > prev.t) {
          const dt = (cur.t - prev.t) / 1000;
          const got = cur.recv - prev.recv, lost = cur.lost - prev.lost;
          // Po přepojení se čítače vynulují – záporné rozdíly nepočítat.
          const pos = (x) => Math.max(0, x);
          res.loss = got + lost > 0 ? Math.max(0, Math.round((pos(lost) / (pos(got) + pos(lost) || 1)) * 1000) / 10) : 0;
          res.droppedPs = pos(Math.round((cur.dropped - prev.dropped) / dt));
          res.recvFps = pos(Math.round((cur.received - prev.received) / dt));
          res.kbps = pos(Math.round(((inb.bytesReceived || 0) - (prev.bytes || 0)) * 8 / dt / 1000));
          res.newFreezes = pos(cur.freezes - prev.freezes);
        }
        cur.bytes = inb.bytesReceived || 0;
        prev = cur;
        return res;
      } catch (_) { return null; }
    };
  }

  window.StreamCommon = { tuneBitrate, makeInboundMeter, ticker, preferH264, outboundStats, avcCodecString, setupStickers, turnCount, routeOf, peerOptions, loadIceServers, hostPeerId, randomRoom, clean, renderMessage, renderSeats };
})();
