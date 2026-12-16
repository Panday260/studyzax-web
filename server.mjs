import express from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Readable } from "stream";

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const UPSTREAM = "https://studypanda.live";

app.use("/studyzax-logo.jpg", express.static(path.join(process.cwd(), "public", "studyzax-logo.jpg")));
app.get("/batches", (req, res) => res.redirect(301, "/batches/"));
app.use("/batches", express.static(path.join(process.cwd(), "public", "batches")));

// Load AroLink API key from .env
let AROLINK_API_KEY = process.env.AROLINK_API_KEY || "";
try {
  const envFile = fs.readFileSync(path.join(process.cwd(), ".env"), "utf8");
  const match = envFile.match(/AROLINK_API_KEY=(.+)/);
  if (match) AROLINK_API_KEY = match[1].trim();
} catch {}

const validTokens = new Map();

app.get("/api/studyzax-key", async (req, res) => {
  try {
    const redirectPath = String(req.query.redirect || "/");
    const token = crypto.randomBytes(16).toString("hex");
    validTokens.set(token, Date.now() + 24 * 60 * 60 * 1000);

    const host = req.headers.host || `localhost:${PORT}`;
    const proto = req.headers["x-forwarded-proto"] || "http";
    const verifyUrl = `${proto}://${host}/studyzax-verify?token=${token}&redirect=${encodeURIComponent(redirectPath)}`;

    if (!AROLINK_API_KEY) {
      return res.json({ shortUrl: verifyUrl });
    }

    const apiUrl = `https://arolinks.com/api?api=${encodeURIComponent(AROLINK_API_KEY)}&url=${encodeURIComponent(verifyUrl)}`;
    const r = await fetch(apiUrl);
    const data = await r.json().catch(() => null);
    const shortUrl = data?.shortenedUrl || data?.shorturl || data?.url || verifyUrl;
    res.json({ shortUrl });
  } catch (err) {
    console.error("AroLink error:", err);
    res.status(500).json({ error: "Failed to generate AroLink" });
  }
});

app.get("/studyzax-verify", (req, res) => {
  const token = String(req.query.token || "");
  const redirectPath = String(req.query.redirect || "/");
  const exp = validTokens.get(token);
  if (exp && exp > Date.now()) {
    validTokens.delete(token);
    res.cookie("studyzax_access", "1", {
      maxAge: 24 * 60 * 60 * 1000,
      httpOnly: false,
      path: "/",
    });
  }
  res.redirect(redirectPath.startsWith("/") ? redirectPath : "/");
});

app.use(async (req, res) => {
  try {
    const targetUrl = `${UPSTREAM}${req.originalUrl}`;
    const headers = new Headers();

    for (const key of [
      "accept",
      "accept-language",
      "content-type",
      "cookie",
      "range",
      "x-requested-with",
      "authorization",
      "rsc",
      "next-router-state-tree",
      "next-router-prefetch",
      "next-url",
    ]) {
      const val = req.headers[key];
      if (typeof val === "string") headers.set(key, val);
    }

    headers.set(
      "user-agent",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    );
    headers.set("origin", UPSTREAM);
    headers.set("referer", `${UPSTREAM}/`);

    const chunks = [];
    if (req.method !== "GET" && req.method !== "HEAD") {
      for await (const chunk of req) chunks.push(chunk);
    }
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

    const upstreamRes = await fetch(targetUrl, {
      method: req.method,
      headers,
      body,
      redirect: "manual",
    });

    res.status(upstreamRes.status);
    for (const key of [
      "content-type",
      "content-disposition",
      "accept-ranges",
      "content-range",
      "cache-control",
      "location",
      "x-nextjs-cache",
    ]) {
      const val = upstreamRes.headers.get(key);
      if (val) res.setHeader(key, val);
    }

    const setCookies =
      typeof upstreamRes.headers.getSetCookie === "function"
        ? upstreamRes.headers.getSetCookie()
        : [];
    if (setCookies.length > 0) {
      res.setHeader(
        "set-cookie",
        setCookies.map((sc) =>
          sc.replace(/;\s*Domain=[^;]+/gi, "").replace(/;\s*Secure/gi, "")
        )
      );
    }

    const contentType = upstreamRes.headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      let html = await upstreamRes.text();
      const hideScript = `<style>
  html, body {
    background-color: #060b19 !important;
    background-image: linear-gradient(180deg, #0b1120 0%, #060b19 100%) !important;
    background-attachment: fixed !important;
    color: #f1f5f9 !important;
  }
  [class*="bg-[#020504]"], [class*="bg-black"], [class*="bg-zinc-950"] {
    background-color: rgba(15, 23, 42, 0.76) !important;
  }
  [class*="bg-emerald-500"], [class*="bg-emerald-600"], [class*="bg-green-500"] {
    background: linear-gradient(135deg, #7c3aed, #06b6d4) !important;
    color: #ffffff !important;
    border-color: transparent !important;
    box-shadow: 0 8px 24px -6px rgba(124, 58, 237, 0.45) !important;
  }
  [class*="text-emerald-"], [class*="text-green-"] {
    color: #38bdf8 !important;
  }
  [class*="border-emerald-"], [class*="border-green-"] {
    border-color: rgba(56, 189, 248, 0.28) !important;
  }
  [class*="rounded-2xl"], [class*="rounded-3xl"] {
    backdrop-filter: blur(16px) !important;
  }
  [class*="grid"] {
    display: flex !important;
    flex-wrap: wrap !important;
    justify-content: center !important;
    gap: 1.25rem !important;
    align-items: stretch !important;
  }
  [class*="grid"] > a,
  [class*="grid"] > div {
    flex: 0 1 230px !important;
    transition: transform 0.25s ease, box-shadow 0.25s ease, border-color 0.25s ease !important;
  }
  [class*="grid"] > a:hover,
  [class*="grid"] > div:hover {
    transform: translateY(-4px) !important;
    border-color: rgba(56, 189, 248, 0.45) !important;
    box-shadow: 0 14px 32px -10px rgba(6, 182, 212, 0.22) !important;
  }
</style>
<script>
(function(){
  function rebrandDOM(){
    if (document.title && /study\\s*panda/i.test(document.title)) {
      document.title = document.title.replace(/study\\s*panda/gi, 'StudyZax');
    }
    var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && (/study\\s*panda|studypanda\\.live|^\\s*panda\\s*$/i.test(node.nodeValue))) {
        node.nodeValue = node.nodeValue
          .replace(/studypanda\\.live/gi, 'studyzax')
          .replace(/study\\s*panda/gi, 'StudyZax')
          .replace(/^\\s*panda\\s*$/i, 'Zax');
      }
    }
    document.querySelectorAll('span, p, h1, h2, h3, div').forEach(function(el){
      if (el.children.length === 0 && /^study$/i.test((el.textContent || '').trim())) {
        var next = el.nextElementSibling;
        if (next && /^panda$/i.test((next.textContent || '').trim())) {
          next.textContent = 'Zax';
        }
      }
    });
    document.querySelectorAll('img[src*="panda" i], img[alt*="panda" i]').forEach(function(img){
      if (!img.dataset.szLogo) {
        img.dataset.szLogo = '1';
        img.src = '/studyzax-logo.jpg';
        img.removeAttribute('srcset');
        img.alt = 'StudyZax';
        img.style.display = '';
        img.style.borderRadius = '12px';
        img.style.objectFit = 'cover';
      }
    });
    document.querySelectorAll('a[href*="t.me"]').forEach(function(a){
      a.setAttribute('href', 'https://t.me/studyzax');
    });
  }
  function hidePlatforms(){
    document.querySelectorAll('a, button, div[role="button"], [class*="cursor-pointer"]').forEach(function(el){
      var href = (el.getAttribute('href') || '').toLowerCase();
      var txt = (el.textContent || '').toLowerCase();
      var hasImg = el.querySelector('img[alt*="pw" i], img[alt*="physics" i], img[alt*="next topper" i], img[src*="pw" i], img[src*="nexttopper" i]');
      if (txt.includes('utkarsh')) return;
      if (
        href.includes('/pw') ||
        href.includes('nexttopper') ||
        hasImg ||
        /\\b(pw|physics\\s*wallah|next\\s*toppers?)\\b/i.test(txt)
      ) {
        if (txt.length < 180) {
          var gridCell = el.closest('[class*="grid"] > *');
          if (gridCell) {
            gridCell.style.setProperty('display', 'none', 'important');
          } else {
            el.style.setProperty('display', 'none', 'important');
          }
        }
      }
    });
  }
  function hookGenerateKey(){
    document.querySelectorAll('button, a').forEach(function(el){
      var txt = (el.textContent || '').trim();
      var href = (el.getAttribute('href') || '').toLowerCase();
      if ((/generate\s*key|unlock\s*now|get\s*key|get\s*access/i.test(txt) || href.includes('/get-access')) && !el.dataset.szHooked) {
        el.dataset.szHooked = '1';
        el.addEventListener('click', function(e){
          e.preventDefault();
          e.stopPropagation();
          var params = new URLSearchParams(location.search);
          var redir = params.get('redirect') || location.pathname || '/';
          el.textContent = 'Generating Link...';
          fetch('/api/studyzax-key?redirect=' + encodeURIComponent(redir))
            .then(function(r){ return r.json(); })
            .then(function(d){ if (d.shortUrl) location.href = d.shortUrl; })
            .catch(function(){ el.textContent = 'GENERATE KEY'; });
        }, true);
      }
    });
  }
  function injectBatchesFolder(){
    if (location.pathname !== '/' && location.pathname !== '') return;
    if (document.getElementById('sz-batches-folder')) return;
    var grid = document.querySelector('[class*="grid"]');
    if (!grid) return;
    var card = document.createElement('a');
    card.id = 'sz-batches-folder';
    card.href = '/batches/';
    card.style.cssText = 'display:flex;flex-direction:column;justify-content:space-between;gap:12px;padding:18px;border-radius:20px;background:linear-gradient(155deg,rgba(124,58,237,0.22),rgba(6,182,212,0.14));border:1px solid rgba(56,189,248,0.42);text-decoration:none;color:#f8fafc;box-shadow:0 12px 30px -12px rgba(6,182,212,0.35);';
    card.innerHTML = ''
      + '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">'
      + '  <img src="/studyzax-logo.jpg" alt="StudyZax Batches" style="width:48px;height:48px;border-radius:12px;object-fit:cover;border:1px solid rgba(255,255,255,0.2);">'
      + '  <span style="padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:linear-gradient(135deg,#7c3aed,#06b6d4);color:#fff;">20 BATCHES • 61 TESTS</span>'
      + '</div>'
      + '<div>'
      + '  <div style="font-size:17px;font-weight:800;letter-spacing:-0.01em;margin-bottom:4px;">SSC &amp; Defence Batches</div>'
      + '  <div style="font-size:12.5px;color:#cbd5e1;line-height:1.45;">Toppers, Nirman, GK 4.0, Rakesh Yadav, Rani Mam, Aman Sir &amp; Mock Tests</div>'
      + '</div>'
      + '<div style="display:inline-flex;align-items:center;justify-content:center;padding:9px 14px;border-radius:12px;font-size:13px;font-weight:700;background:linear-gradient(135deg,#7c3aed,#06b6d4);color:#fff;">Open Batches Folder →</div>';
    grid.insertBefore(card, grid.firstChild);
  }
  function runAll(){ hidePlatforms(); rebrandDOM(); hookGenerateKey(); injectBatchesFolder(); }
  runAll();
  new MutationObserver(runAll).observe(document.documentElement, { childList: true, subtree: true });
})();
</script></body>`;
      html = html.replace("</body>", hideScript);
      res.removeHeader("content-length");
      res.send(html);
    } else if (upstreamRes.body) {
      Readable.fromWeb(upstreamRes.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    console.error("Proxy error:", err);
    res.status(502).json({ error: "Upstream StudyPanda server unreachable" });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`StudyPanda Clone running at http://localhost:${PORT}`);
});
