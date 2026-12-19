// دریافت و ترجمه زیرنویس.
// داخل اپ اندروید (Capacitor + CapacitorHttp) مستقیم از یوتیوب و گوگل می‌گیرد، بدون سرور.
// در مرورگر معمولی (برای توسعه) از /api/subs روی server.js استفاده می‌کند.

(function () {
  const isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";

  async function fetchPlayer(videoId) {
    const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA },
      body: JSON.stringify({
        context: { client: { clientName: "ANDROID", clientVersion: "19.09.37", androidSdkVersion: 34, hl: "en" } },
        videoId,
      }),
    });
    if (!res.ok) throw new Error("دریافت اطلاعات ویدیو از یوتیوب ناموفق بود (" + res.status + ")");
    return res.json();
  }

  function pickTrack(tracks) {
    if (!tracks || !tracks.length) return null;
    const manual = tracks.filter((t) => t.kind !== "asr");
    const en = (l) => l.find((t) => (t.languageCode || "").startsWith("en"));
    return en(manual) || manual[0] || en(tracks) || tracks[0];
  }

  async function fetchCues(track) {
    const url = new URL(track.baseUrl);
    url.searchParams.set("fmt", "json3");
    const res = await fetch(url.toString(), { headers: { "User-Agent": UA } });
    if (!res.ok) throw new Error("دانلود زیرنویس ناموفق بود (" + res.status + ")");
    const raw = await res.text();
    if (!raw) throw new Error("زیرنویس خالی بود.");
    const data = JSON.parse(raw);
    const cues = [];
    for (const ev of data.events || []) {
      if (!ev.segs) continue;
      const t = ev.segs.map((s) => s.utf8 || "").join("").replace(/\s*\n\s*/g, " ").trim();
      if (!t) continue;
      cues.push({ start: (ev.tStartMs || 0) / 1000, dur: (ev.dDurationMs || 2000) / 1000, text: t });
    }
    for (let i = 0; i < cues.length - 1; i++) {
      const end = cues[i].start + cues[i].dur;
      if (end > cues[i + 1].start) cues[i].dur = Math.max(0.3, cues[i + 1].start - cues[i].start);
    }
    return cues;
  }

  async function translateChunk(lines) {
    const res = await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=fa&dt=t", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA },
      body: "q=" + encodeURIComponent(lines.join("\n")),
    });
    if (!res.ok) throw new Error("ترجمه ناموفق بود (" + res.status + ")");
    const data = await res.json();
    return (data[0] || []).map((p) => p[0] || "").join("").split(/\r?\n/);
  }

  async function translateAll(cues, onProgress) {
    const MAX = 3500;
    const batches = [];
    let cur = [], len = 0;
    cues.forEach((c, i) => {
      if (len + c.text.length > MAX && cur.length) { batches.push(cur); cur = []; len = 0; }
      cur.push(i); len += c.text.length + 1;
    });
    if (cur.length) batches.push(cur);

    let next = 0, done = 0;
    async function worker() {
      while (next < batches.length) {
        const idxs = batches[next++];
        const lines = idxs.map((i) => cues[i].text);
        let out = null;
        try { out = await translateChunk(lines); } catch (_) {}
        if (out && out.length === lines.length) {
          idxs.forEach((i, k) => (cues[i].fa = out[k].trim()));
        } else {
          for (const i of idxs) {
            try { cues[i].fa = (await translateChunk([cues[i].text])).join(" ").trim(); } catch (_) { cues[i].fa = ""; }
          }
        }
        done++;
        if (onProgress) onProgress(done / batches.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, batches.length) }, worker));
  }

  async function loadNative(videoId, onProgress) {
    const player = await fetchPlayer(videoId);
    const st = player.playabilityStatus && player.playabilityStatus.status;
    if (st && st !== "OK") throw new Error("ویدیو در دسترس نیست: " + ((player.playabilityStatus && player.playabilityStatus.reason) || st));
    const tracks = player.captions && player.captions.playerCaptionsTracklistRenderer && player.captions.playerCaptionsTracklistRenderer.captionTracks;
    const track = pickTrack(tracks);
    if (!track) throw new Error("این ویدیو زیرنویس ندارد.");
    const cues = await fetchCues(track);
    if (!cues.length) throw new Error("زیرنویس خالی بود.");
    await translateAll(cues, onProgress);
    return { videoId, title: (player.videoDetails && player.videoDetails.title) || "", lang: track.languageCode, auto: track.kind === "asr", cues };
  }

  async function loadViaServer(videoId) {
    const res = await fetch("/api/subs?v=" + videoId);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "خطا");
    return data;
  }

  // ---------- خواندن فایل زیرنویس SRT / VTT ----------
  function parseTime(s) {
    // 00:01:02,500 | 00:01:02.500 | 01:02.500
    const m = s.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/);
    if (!m) return null;
    return (+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0") / 1000;
  }

  function parseSubtitles(text) {
    text = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const blocks = text.split(/\n{2,}/);
    const cues = [];
    for (const block of blocks) {
      const lines = block.split("\n");
      const ti = lines.findIndex((l) => l.includes("-->"));
      if (ti < 0) continue;
      const [a, b] = lines[ti].split("-->");
      const start = parseTime(a);
      const end = parseTime((b || "").trim().split(/\s+/)[0] || "");
      if (start == null || end == null) continue;
      const t = lines
        .slice(ti + 1)
        .join(" ")
        .replace(/<[^>]*>/g, "")
        .replace(/\{\\[^}]*\}/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\s+/g, " ")
        .trim();
      if (!t) continue;
      const last = cues[cues.length - 1];
      if (last && last.text === t && start - (last.start + last.dur) < 0.5) {
        last.dur = Math.max(last.dur, end - last.start); // خط تکراری (زیرنویس خودکار)
        continue;
      }
      cues.push({ start, dur: Math.max(0.3, end - start), text: t });
    }
    cues.sort((x, y) => x.start - y.start);
    for (let i = 0; i < cues.length - 1; i++) {
      const e = cues[i].start + cues[i].dur;
      if (e > cues[i + 1].start) cues[i].dur = Math.max(0.3, cues[i + 1].start - cues[i].start);
    }
    return cues;
  }

  async function translateCues(cues, onProgress) {
    if (isNative) return translateAll(cues, onProgress);
    // حالت مرورگر (توسعه): ترجمه از طریق server.js
    const res = await fetch("/api/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cues: cues.map((c) => ({ text: c.text })) }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "خطا در ترجمه");
    data.cues.forEach((c, i) => (cues[i].fa = c.fa));
  }

  window.parseSubtitles = parseSubtitles;
  window.translateCues = translateCues;
  window.loadSubs = (videoId, onProgress) => (isNative ? loadNative(videoId, onProgress) : loadViaServer(videoId));
  window.IS_NATIVE = isNative;
})();
