(() => {
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement, body = document.body;
  const form = $("form"), urlInput = $("url"), statusEl = $("status");
  const live = $("live"), curEn = $("cur-en"), curFa = $("cur-fa"), prog = $("prog");
  const list = $("list"), chips = $("chips"), ratio = document.querySelector(".ratio");

  // ---------- تنظیمات ماندگار ----------
  const DEFAULTS = {
    showEn: true, showFa: true, faFirst: false, showList: true, autoScroll: true, offset: 0,
    en: { size: 18, color: "#ffffff", weight: 400, shadow: 0, bg: 0 },
    fa: { size: 20, color: "#ffd28a", weight: 700, shadow: 0, bg: 0 },
  };
  let S = load();
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem("settings") || "null");
      if (s) return { ...DEFAULTS, ...s, en: { ...DEFAULTS.en, ...s.en }, fa: { ...DEFAULTS.fa, ...s.fa } };
    } catch (_) {}
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
  function save() { try { localStorage.setItem("settings", JSON.stringify(S)); } catch (_) {} }

  function applySettings() {
    for (const k of ["en", "fa"]) {
      const o = S[k];
      root.style.setProperty(`--${k}-size`, o.size + "px");
      root.style.setProperty(`--${k}-color`, o.color);
      root.style.setProperty(`--${k}-weight`, o.weight);
      root.style.setProperty(`--${k}-shadow`, o.shadow ? "0 2px 10px rgba(0,0,0,.85)" : "none");
      root.style.setProperty(`--${k}-bg`, `rgba(0,0,0,${o.bg / 100})`);
    }
    body.classList.toggle("hide-en", !S.showEn);
    body.classList.toggle("hide-fa", !S.showFa);
    body.classList.toggle("fa-first", S.faFirst);
    body.classList.toggle("list-hidden", !S.showList);
    $("t-en").classList.toggle("on", S.showEn);
    $("t-fa").classList.toggle("on", S.showFa);
    $("t-list").classList.toggle("on", S.showList);
    $("swap").classList.toggle("on", S.faFirst);
    syncSheet();
  }

  // ---------- پخش‌کننده یوتیوب ----------
  let player = null, apiReady = !!(window.YT && window.YT.Player), pendingId = null;
  window.onYouTubeIframeAPIReady = () => { apiReady = true; if (pendingId) createPlayer(pendingId); };

  function createPlayer(id) {
    if (player && player.loadVideoById) { player.loadVideoById(id); return; }
    player = new YT.Player("player", {
      videoId: id,
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1, cc_load_policy: 0, origin: location.origin },
      events: { onReady: () => ratio.classList.add("ready") },
    });
  }
  function loadPlayer(id) { if (apiReady) createPlayer(id); else pendingId = id; }

  function parseVideoId(input) {
    input = (input || "").trim();
    if (/^[\w-]{11}$/.test(input)) return input;
    try {
      const u = new URL(input);
      if (u.hostname === "youtu.be") return u.pathname.slice(1, 12);
      if (u.hostname.endsWith("youtube.com")) {
        if (u.searchParams.get("v")) return u.searchParams.get("v");
        const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/);
        if (m) return m[1];
      }
    } catch (_) {}
    return null;
  }

  function setStatus(msg, isError) {
    statusEl.hidden = !msg;
    statusEl.textContent = msg || "";
    statusEl.classList.toggle("error", !!isError);
  }

  // ---------- شروع ----------
  let cues = [], activeIdx = -2, timer = null;

  // فقط ویدیو را بارگذاری می‌کند؛ زیرنویس از فایل می‌آید
  function start(input) {
    const id = parseVideoId(input);
    if (!id) return setStatus("لینک یوتیوب معتبر نیست.", true);
    loadPlayer(id);
    if (!cues.length) setStatus("حالا فایل زیرنویس ویدیو را انتخاب کنید.");
    else setStatus("");
  }

  // ---------- خواندن و ترجمه فایل زیرنویس ----------
  $("pick-sub").onclick = () => $("file").click();
  $("file").onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try {
      const text = await f.text();
      const parsed = window.parseSubtitles(text);
      if (!parsed.length) throw new Error("در این فایل زیرنویسی پیدا نشد. فایل باید SRT یا VTT باشد.");
      stopSync();
      live.hidden = chips.hidden = list.hidden = true;
      cues = parsed; activeIdx = -2;
      $("file-name").textContent = f.name + " — " + parsed.length + " جمله";
      setStatus("در حال ترجمه به فارسی… ۰٪");
      await window.translateCues(cues, (p) => setStatus(`در حال ترجمه به فارسی… ${Math.round(p * 100)}٪`));
      renderList();
      setStatus("");
      live.hidden = chips.hidden = list.hidden = false;
      curEn.textContent = curFa.textContent = "";
      startSync();
    } catch (err) {
      setStatus((err && err.message) || "خطا در خواندن یا ترجمه‌ی زیرنویس", true);
      if (cues.length) { renderList(); live.hidden = chips.hidden = list.hidden = false; startSync(); }
    }
  };

  const fmt = (t) => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");

  function renderList() {
    list.innerHTML = "";
    const frag = document.createDocumentFragment();
    cues.forEach((c, i) => {
      const li = document.createElement("li");
      li.dataset.i = i;
      li.innerHTML = '<div class="t"></div><div class="pair"><div class="ln en" dir="ltr"></div><div class="ln fa" dir="rtl"></div></div>';
      li.querySelector(".t").textContent = fmt(c.start);
      li.querySelector(".en").textContent = c.text;
      li.querySelector(".fa").textContent = c.fa || "";
      frag.appendChild(li);
    });
    list.appendChild(frag);
  }

  list.addEventListener("click", (e) => {
    const li = e.target.closest("li");
    if (!li || !player || !player.seekTo) return;
    player.seekTo(cues[+li.dataset.i].start + (S.offset || 0), true);
    player.playVideo();
  });

  // ---------- همگام‌سازی ----------
  function findCue(t) {
    let lo = 0, hi = cues.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (ans >= 0 && t > cues[ans].start + cues[ans].dur + 0.4) return -1; // فاصله بین دو جمله
    return ans;
  }

  function tick() {
    if (!player || !player.getCurrentTime || !cues.length) return;
    const t = player.getCurrentTime() - (S.offset || 0);
    const idx = findCue(t);

    if (idx >= 0) {
      const c = cues[idx];
      prog.style.width = Math.min(100, Math.max(0, ((t - c.start) / c.dur) * 100)) + "%";
    } else prog.style.width = "0";

    if (idx === activeIdx) return;
    activeIdx = idx;

    const prev = list.querySelector("li.active");
    if (prev) prev.classList.remove("active");

    if (idx < 0) { live.classList.add("silent"); return; } // آخرین متن کم‌رنگ می‌ماند
    live.classList.remove("silent");
    curEn.textContent = cues[idx].text;
    curFa.textContent = cues[idx].fa || "";
    const li = list.children[idx];
    if (li) {
      li.classList.add("active");
      if (S.autoScroll && S.showList) li.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }
  function startSync() { stopSync(); timer = setInterval(tick, 100); }
  function stopSync() { if (timer) clearInterval(timer); timer = null; }

  // ---------- دکمه‌های سریع ----------
  $("t-en").onclick = () => { S.showEn = !S.showEn; save(); applySettings(); };
  $("t-fa").onclick = () => { S.showFa = !S.showFa; save(); applySettings(); };
  $("t-list").onclick = () => { S.showList = !S.showList; save(); applySettings(); };
  $("swap").onclick = () => { S.faFirst = !S.faFirst; save(); applySettings(); };

  // ---------- پنل استایل ----------
  const sheet = $("sheet"), sheetBg = $("sheet-bg");
  let tabKey = "en";
  const COLORS = ["#ffffff", "#ffd28a", "#ffe066", "#8be9fd", "#7cffb2", "#ff8ad8", "#ff8a80", "#b9c2ff"];
  $("swatches").innerHTML = COLORS.map((c) => `<button class="sw" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`).join("");

  function openSheet() { sheet.hidden = sheetBg.hidden = false; }
  function closeSheet() { sheet.hidden = sheetBg.hidden = true; }
  $("open-style").onclick = openSheet;
  $("close-style").onclick = closeSheet;
  sheetBg.onclick = closeSheet;

  function setSeg(id, v) {
    document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle("on", String(b.dataset.v) === String(v)));
  }
  function syncSheet() {
    const o = S[tabKey];
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("on", b.dataset.k === tabKey));
    $("s-size").value = o.size; $("s-size-o").textContent = o.size;
    $("s-bg").value = o.bg; $("s-bg-o").textContent = o.bg + "%";
    $("s-color").value = o.color;
    document.querySelectorAll(".sw").forEach((b) => b.classList.toggle("sel", b.dataset.c.toLowerCase() === o.color.toLowerCase()));
    setSeg("s-weight", o.weight);
    setSeg("s-shadow", o.shadow);
    setSeg("s-auto", S.autoScroll ? 1 : 0);
    $("s-off").value = S.offset || 0; $("s-off-o").textContent = (S.offset || 0) + "s";
  }
  $("s-off").oninput = (e) => { S.offset = +e.target.value; save(); applySettings(); activeIdx = -2; };
  document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => { tabKey = b.dataset.k; syncSheet(); }));
  $("s-size").oninput = (e) => { S[tabKey].size = +e.target.value; save(); applySettings(); };
  $("s-bg").oninput = (e) => { S[tabKey].bg = +e.target.value; save(); applySettings(); };
  $("s-color").oninput = (e) => { S[tabKey].color = e.target.value; save(); applySettings(); };
  $("swatches").onclick = (e) => {
    const b = e.target.closest(".sw");
    if (b) { S[tabKey].color = b.dataset.c; save(); applySettings(); }
  };
  $("s-weight").onclick = (e) => { const b = e.target.closest("button"); if (b) { S[tabKey].weight = +b.dataset.v; save(); applySettings(); } };
  $("s-shadow").onclick = (e) => { const b = e.target.closest("button"); if (b) { S[tabKey].shadow = +b.dataset.v; save(); applySettings(); } };
  $("s-auto").onclick = (e) => { const b = e.target.closest("button"); if (b) { S.autoScroll = b.dataset.v === "1"; save(); applySettings(); } };
  $("reset").onclick = () => { S = JSON.parse(JSON.stringify(DEFAULTS)); save(); applySettings(); };

  // ---------- فرم ----------
  form.addEventListener("submit", (e) => { e.preventDefault(); urlInput.blur(); start(urlInput.value); });
  $("paste").onclick = async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) { urlInput.value = txt.trim(); start(txt); }
    } catch (_) { urlInput.focus(); setStatus("اجازه‌ی دسترسی به کلیپ‌بورد نیست؛ لینک را دستی بچسبانید.", true); }
  };

  // پارامتر آدرس (برای اجرا در مرورگر)
  const q = new URLSearchParams(location.search).get("v");
  if (q) { urlInput.value = "https://youtu.be/" + q; start(q); }

  applySettings();
})();
