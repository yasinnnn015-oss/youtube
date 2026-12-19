// بک‌اند ساده بدون وابستگی خارجی (فقط Node 18+)
// GET /api/subs?v=VIDEO_ID  ->  { videoId, title, lang, cues: [{start, dur, text, fa}] }

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, "www");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";

// ---------- دریافت زیرنویس از یوتیوب ----------

async function fetchPlayer(videoId) {
  const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA },
    body: JSON.stringify({
      context: {
        client: {
          clientName: "ANDROID",
          clientVersion: "19.09.37",
          androidSdkVersion: 34,
          hl: "en",
        },
      },
      videoId,
    }),
  });
  if (!res.ok) throw new Error("YouTube player request failed: " + res.status);
  return res.json();
}

function pickTrack(tracks) {
  if (!tracks || !tracks.length) return null;
  // اول زیرنویس دستی انگلیسی، بعد دستی هر زبان، بعد خودکار
  const manual = tracks.filter((t) => t.kind !== "asr");
  const en = (list) => list.find((t) => (t.languageCode || "").startsWith("en"));
  return en(manual) || manual[0] || en(tracks) || tracks[0];
}

async function fetchCues(track) {
  const url = new URL(track.baseUrl);
  url.searchParams.set("fmt", "json3");
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error("Caption download failed: " + res.status);
  const text = await res.text();
  if (!text) throw new Error("Empty caption response");
  const data = JSON.parse(text);
  const cues = [];
  for (const ev of data.events || []) {
    if (!ev.segs) continue;
    const t = ev.segs.map((s) => s.utf8 || "").join("").replace(/\s*\n\s*/g, " ").trim();
    if (!t) continue;
    cues.push({
      start: (ev.tStartMs || 0) / 1000,
      dur: (ev.dDurationMs || 2000) / 1000,
      text: t,
    });
  }
  // برای زیرنویس خودکار، پایان هر خط را به شروع خط بعد محدود کن تا هم‌پوشانی نداشته باشیم
  for (let i = 0; i < cues.length - 1; i++) {
    const end = cues[i].start + cues[i].dur;
    if (end > cues[i + 1].start) cues[i].dur = Math.max(0.3, cues[i + 1].start - cues[i].start);
  }
  return cues;
}

// ---------- ترجمه رایگان (endpoint غیررسمی گوگل) ----------

const SEP = "\n"; // هر خط زیرنویس یک خط در درخواست

async function translateChunk(lines) {
  const body = new URLSearchParams({ q: lines.join(SEP) });
  const res = await fetch(
    "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=fa&dt=t",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA },
      body,
    }
  );
  if (!res.ok) throw new Error("Translate failed: " + res.status);
  const data = await res.json();
  const joined = (data[0] || []).map((p) => p[0] || "").join("");
  return joined.split(/\r?\n/);
}

async function translateOne(line) {
  try {
    const r = await translateChunk([line]);
    return r.join(" ").trim();
  } catch {
    return "";
  }
}

async function translateAll(cues) {
  const MAX_CHARS = 3500;
  const batches = [];
  let cur = [];
  let len = 0;
  cues.forEach((c, i) => {
    if (len + c.text.length > MAX_CHARS && cur.length) {
      batches.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(i);
    len += c.text.length + 1;
  });
  if (cur.length) batches.push(cur);

  // چند دسته را موازی (با محدودیت) ترجمه کن
  const CONCURRENCY = 4;
  let next = 0;
  async function worker() {
    while (next < batches.length) {
      const idxs = batches[next++];
      const lines = idxs.map((i) => cues[i].text);
      let out;
      try {
        out = await translateChunk(lines);
      } catch {
        out = null;
      }
      if (out && out.length === lines.length) {
        idxs.forEach((i, k) => (cues[i].fa = out[k].trim()));
      } else {
        // اگر تعداد خطوط جور درنیامد، تک‌تک ترجمه کن
        for (const i of idxs) cues[i].fa = await translateOne(cues[i].text);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker));
}

// ---------- کش ساده ----------
const cache = new Map();

async function getSubs(videoId) {
  if (cache.has(videoId)) return cache.get(videoId);
  const player = await fetchPlayer(videoId);
  const status = player.playabilityStatus && player.playabilityStatus.status;
  if (status && status !== "OK") {
    const reason = (player.playabilityStatus && player.playabilityStatus.reason) || status;
    const err = new Error("ویدیو در دسترس نیست: " + reason);
    err.code = 404;
    throw err;
  }
  const tracks =
    player.captions &&
    player.captions.playerCaptionsTracklistRenderer &&
    player.captions.playerCaptionsTracklistRenderer.captionTracks;
  const track = pickTrack(tracks);
  if (!track) {
    const err = new Error("این ویدیو زیرنویس ندارد.");
    err.code = 404;
    throw err;
  }
  const cues = await fetchCues(track);
  if (!cues.length) {
    const err = new Error("زیرنویس خالی بود.");
    err.code = 404;
    throw err;
  }
  await translateAll(cues);
  const result = {
    videoId,
    title: (player.videoDetails && player.videoDetails.title) || "",
    lang: track.languageCode,
    auto: track.kind === "asr",
    cues,
  };
  cache.set(videoId, result);
  if (cache.size > 50) cache.delete(cache.keys().next().value);
  return result;
}

// ---------- سرور HTTP ----------

function sendJson(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (url.pathname === "/api/subs") {
    const v = url.searchParams.get("v") || "";
    if (!/^[\w-]{11}$/.test(v)) return sendJson(res, 400, { error: "شناسه ویدیو نامعتبر است." });
    try {
      return sendJson(res, 200, await getSubs(v));
    } catch (e) {
      console.error(e);
      return sendJson(res, e.code || 500, { error: e.message || "خطای ناشناخته" });
    }
  }

  // فایل‌های استاتیک
  let file = url.pathname === "/" ? "/index.html" : url.pathname;
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(full, (err, buf) => {
    if (err) {
      res.writeHead(404);
      return res.end("Not found");
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(full)] || "application/octet-stream" });
    res.end(buf);
  });
});

server.listen(PORT, "0.0.0.0", () => console.log("http://localhost:" + PORT));
