// Záznamy chatu – ukládají se jen v telefonu streamera (nikam se neposílají).
// Zprávy se dělí na "záznamy": každé spuštění streamu začne nový; zprávy mimo
// stream patří k předchozímu záznamu, pokud od něj neuplynula víc než hodina.
(function () {
  const KEY = "chatLogV1";
  const MAX_MSGS = 20000;     // pojistka proti zaplnění paměti
  const GAP_MS = 60 * 60 * 1000;
  const S = window.StreamCommon;
  const $ = (id) => document.getElementById(id);

  let data = load();
  let saveTimer = null;

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || "null");
      if (d && Array.isArray(d.sessions)) return d;
    } catch (_) {}
    return { sessions: [] };
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      // Když je záznamů moc, smaž nejstarší.
      let total = data.sessions.reduce((n, s) => n + s.msgs.length, 0);
      while (total > MAX_MSGS && data.sessions.length > 1) total -= data.sessions.shift().msgs.length;
      try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { console.warn("log save", e); }
    }, 300);
  }

  function current(now) {
    const last = data.sessions[data.sessions.length - 1];
    if (last && !last.closed && now - last.end < GAP_MS) return last;
    const s = { id: String(now), start: now, end: now, live: false, msgs: [] };
    data.sessions.push(s);
    return s;
  }

  // Začátek streamu = nový záznam.
  function streamStarted() {
    const last = data.sessions[data.sessions.length - 1];
    if (last && !last.msgs.length) data.sessions.pop(); // prázdný předchozí nechceme
    else if (last) last.closed = true;
    const now = Date.now();
    data.sessions.push({ id: String(now), start: now, end: now, live: true, msgs: [] });
    save();
  }

  function streamStopped() {
    const last = data.sessions[data.sessions.length - 1];
    if (last && last.live) last.closed = true; // další zprávy už patří do nového záznamu
    save();
  }

  function add(msg) {
    if (!msg || (!msg.text && !msg.sticker)) return;
    const now = msg.ts || Date.now();
    const s = current(now);
    s.msgs.push({
      ts: now,
      name: msg.name || "",
      text: msg.sticker ? "" : String(msg.text || ""),
      sticker: msg.sticker || undefined,
      host: msg.host || undefined,
      system: msg.system || undefined
    });
    s.end = now;
    save();
  }

  // ---------- zobrazení ----------
  const fmtDate = (ts) => new Date(ts).toLocaleDateString("cs-CZ", { weekday: "short", day: "numeric", month: "numeric", year: "numeric" });
  const fmtTime = (ts) => new Date(ts).toLocaleTimeString("cs-CZ", { hour: "2-digit", minute: "2-digit" });
  const countLabel = (n) => n + (n === 1 ? " zpráva" : n >= 2 && n <= 4 ? " zprávy" : " zpráv");

  let openId = null;

  function open() {
    $("logsSheet").hidden = false;
    showList();
    $("logsClose").focus();
  }
  function close() {
    $("logsSheet").hidden = true;
    $("logsBtn").focus();
  }

  function showList() {
    openId = null;
    $("logsTitle").textContent = "Záznamy chatu";
    $("logsBack").hidden = true;
    $("logsDetailTools").hidden = true;
    const list = $("logsList");
    list.hidden = false;
    $("logsMessages").hidden = true;
    list.innerHTML = "";
    const sessions = data.sessions.filter((s) => s.msgs.some((m) => !m.system)).slice().reverse();
    if (!sessions.length) {
      const li = document.createElement("li");
      li.className = "logs-empty";
      li.textContent = "Zatím tu nic není. Zprávy z chatu se sem začnou ukládat od příštího streamu.";
      list.append(li);
      return;
    }
    for (const s of sessions) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "logs-item";
      const real = s.msgs.filter((m) => !m.system);
      const names = [...new Set(real.filter((m) => !m.host).map((m) => m.name))].join(", ");
      const title = document.createElement("strong");
      title.textContent = fmtDate(s.start) + " · " + fmtTime(s.start) + "–" + fmtTime(s.end);
      const sub = document.createElement("span");
      sub.textContent = countLabel(real.length) + (names ? " · " + names : "") + (s.live ? "" : " · mimo stream");
      b.append(title, sub);
      b.addEventListener("click", () => showDetail(s.id));
      li.append(b);
      list.append(li);
    }
  }

  function showDetail(id) {
    const s = data.sessions.find((x) => x.id === id);
    if (!s) { showList(); return; }
    openId = id;
    $("logsTitle").textContent = fmtDate(s.start) + " " + fmtTime(s.start);
    $("logsBack").hidden = false;
    $("logsDetailTools").hidden = false;
    $("logsList").hidden = true;
    const ul = $("logsMessages");
    ul.hidden = false;
    ul.innerHTML = "";
    for (const m of s.msgs) S.renderMessage(ul, m, null, true);
    ul.scrollTop = 0;
    $("logsBack").focus();
  }

  function asText(s) {
    const lines = [fmtDate(s.start) + " " + fmtTime(s.start) + "–" + fmtTime(s.end), ""];
    for (const m of s.msgs) {
      if (m.system) lines.push("[" + fmtTime(m.ts) + "] " + m.text);
      else lines.push("[" + fmtTime(m.ts) + "] " + m.name + ": " + (m.sticker ? "(samolepka)" : m.text));
    }
    return lines.join("\n");
  }

  function setup(native) {
    $("logsBtn").addEventListener("click", open);
    $("logsClose").addEventListener("click", close);
    $("logsBack").addEventListener("click", () => { showList(); });
    $("logsShare").addEventListener("click", async () => {
      const s = data.sessions.find((x) => x.id === openId);
      if (!s) return;
      const text = asText(s);
      if (native && native.share) { native.share(text); return; }
      try { await navigator.clipboard.writeText(text); $("logsShare").textContent = "Zkopírováno"; setTimeout(() => ($("logsShare").textContent = "Sdílet jako text"), 1500); } catch (_) {}
    });
    // Smazání – s potvrzením, které říká co přesně zmizí.
    $("logsDelete").addEventListener("click", () => {
      const s = data.sessions.find((x) => x.id === openId);
      if (!s) return;
      $("logsDeleteText").textContent = "Smaže se záznam z " + fmtDate(s.start) + " " + fmtTime(s.start) + " (" + countLabel(s.msgs.filter((m) => !m.system).length) + "). Nejde to vrátit.";
      $("logsDeleteDialog").showModal();
      $("logsDeleteCancel").focus();
    });
    $("logsDeleteCancel").addEventListener("click", () => $("logsDeleteDialog").close());
    $("logsDeleteConfirm").addEventListener("click", () => {
      $("logsDeleteDialog").close();
      data.sessions = data.sessions.filter((x) => x.id !== openId);
      save();
      showList();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("logsSheet").hidden && !$("logsDeleteDialog").open) close();
    });
  }

  window.ChatLogs = { add, streamStarted, streamStopped, setup, _data: () => data };
})();
