// ===================================================================
// SnowEyes HTTP 请求引擎 — fetchURL + 重定向跟随 + JS缓存去重(P2-14)
// ===================================================================
const https = require("https");
const http = require("http");
const { URL } = require("url");

// ——— JS 内容缓存（URL→内容哈希，避免重复扫描）———
const jsCache = new Map();
const MAX_CACHE_SIZE = 200;

// v0.6.4: 简单哈希，用于缓存key中区分不同Cookie/Header的请求
function hashHeaders(headers) {
  const cookie = headers.Cookie || "";
  if (!cookie) return "";
  let hash = 0;
  for (let i = 0; i < cookie.length; i++) {
    hash = ((hash << 5) - hash) + cookie.charCodeAt(i);
    hash |= 0;
  }
  return "_" + Math.abs(hash).toString(36);
}

// v0.6.8: 剥离时间戳/随机数参数，避免缓存被无效query破坏
function sanitizeSearch(search) {
  if (!search) return "";
  // 剥离纯时间戳/随机数参数: _=, t=, r=, rand=, random=, v= (版本号保留，因为可能真换版本)
  let s = search.replace(/[?&](?:_|t|r|rand|random|_t|__rnd|nocache)=\d+/gi, "");
  // 清理孤立的前导?和&，合并连续&
  s = s.replace(/^[?&]/, "").replace(/&&+/g, "&").replace(/^&/, "");
  return s ? "?" + s.replace(/^[?&]+/, "") : "";
}

function cacheKey(urlStr, extraHeaders) {
  try {
    const u = new URL(urlStr);
    // v0.6.6: 包含search(query参数)，防止/api/list?page=1和/api/list?page=2缓存冲突
    // v0.6.8: sanitizeSearch 剥离时间戳参数
    return u.hostname + u.pathname + sanitizeSearch(u.search) + hashHeaders(extraHeaders || {});
  } catch (e) { return urlStr; }
}

// v0.6.8: 并发控制 — 限制同时发出的请求数，避免触发WAF
async function fetchAllWithConcurrency(tasks, limit = 8) {
  const results = new Array(tasks.length);
  let index = 0;

  async function worker() {
    while (index < tasks.length) {
      const i = index++;
      try {
        results[i] = await tasks[i]();
      } catch (e) {
        results[i] = { error: e.message, errorCategory: categorizeError ? categorizeError(e.message)?.category : "❌ UNKNOWN" };
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

// 简单的错误分类（复用逻辑，避免循环依赖）
function categorizeError(errMsg) {
  const m = (errMsg || "").toLowerCase();
  if (/timeout|timed?\s*out|etimedout/i.test(m)) return { category: "⏱ TIMEOUT", hint: "可重试" };
  if (/enotfound|dns|getaddrinfo|econnrefused/i.test(m)) return { category: "🌐 DNS/CONNECT", hint: "检查URL" };
  if (/certificate|ssl|tls/i.test(m)) return { category: "🔒 SSL/TLS", hint: "证书错误" };
  return { category: "❌ UNKNOWN", hint: m };
}

function fetchURL(urlStr, extraHeaders = {}, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    try {
      const u = new URL(urlStr);
      const mod = u.protocol === "https:" ? https : http;
      const opts = {
        hostname: u.hostname, port: u.port, path: u.pathname + u.search,
        method: "GET",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          ...extraHeaders
        },
        rejectUnauthorized: false,
        timeout: 15000
      };
      const req = mod.request(opts, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          if (maxRedirects <= 0) return reject(new Error("Too many redirects"));
          const loc = res.headers.location;
          if (!loc) return reject(new Error("Redirect without location"));
          try {
            const nextUrl = new URL(loc, urlStr).href;
            const mergedHeaders = { ...extraHeaders };
            try { if (new URL(nextUrl).hostname !== u.hostname) delete mergedHeaders.Cookie; } catch (e) {}
            return resolve(fetchURL(nextUrl, mergedHeaders, maxRedirects - 1));
          } catch (e) { return reject(new Error("Invalid redirect URL: " + loc)); }
        }
        let body = "";
        res.on("data", c => body += c);
        res.on("end", () => {
          resolve({ body: body.substring(0, 500000), status: res.statusCode, headers: res.headers, redirectedFrom: maxRedirects < 5 ? urlStr : null });
        });
      });
      req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
      req.on("error", reject);
      req.end();
    } catch (e) { reject(e); }
  });
}

/** 带缓存的fetch：同URL只请求一次 */
async function fetchWithCache(urlStr, extraHeaders = {}, maxRedirects = 5) {
  const key = cacheKey(urlStr, extraHeaders);  // v0.6.4: Cookie纳入缓存key，防止登录前后缓存污染
  if (jsCache.has(key)) {
    jsCache.set(key, { ...jsCache.get(key), lastAccess: Date.now() });
    return jsCache.get(key).result;
  }
  // 缓存淘汰
  if (jsCache.size >= MAX_CACHE_SIZE) {
    let oldestKey = null, oldestTime = Infinity;
    for (const [k, v] of jsCache) { if (v.lastAccess < oldestTime) { oldestTime = v.lastAccess; oldestKey = k; } }
    if (oldestKey) jsCache.delete(oldestKey);
  }
  const result = await fetchURL(urlStr, extraHeaders, maxRedirects);
  jsCache.set(key, { result, lastAccess: Date.now() });
  return result;
}

function clearCache() { jsCache.clear(); }
function cacheStats() { return { size: jsCache.size, maxSize: MAX_CACHE_SIZE }; }

// ——— 探测请求 (GET/POST, 永不抛异常, 读body取size+preview) ———
// POST 自动加 Content-Type: application/x-www-form-urlencoded + X-Requested-With: XMLHttpRequest
// body 上限 100KB（够判断是42B的错误JSON还是50KB的真实数据）
// 返回 { status, contentType, bodySize, bodyPreview, bodyType, server, location } 或 { error }
const BODY_CAP = 100000;
const PREVIEW_LEN = 200;

function detectBodyType(bodyPreview, bodySize, contentType) {
  if (!bodyPreview || bodySize === 0) return "empty";
  const ct = (contentType || "").toLowerCase();
  const pre = bodyPreview.trim();
  if (pre.startsWith("{") || pre.startsWith("[")) {
    if (/"msg"\s*:\s*"((?!操作成功|获取成功|查询成功|success|ok|SUCCESS|OK|成功)[^"]*)"/i.test(pre.substring(0, 200)) ||
        /"code"\s*:\s*(500|[4-9]\d{2})/.test(pre.substring(0, 100))) return "json_error";
    if (bodySize > 500) return "json_data";
    return "json_small";
  }
  if (pre.startsWith("<")) {
    if (/login|登录|密码|验证码|captcha/i.test(pre.substring(0, 500))) return "html_login";
    if (ct.includes("text/html")) return bodySize > 2000 ? "html_page" : "html_small";
    return bodySize > 2000 ? "html_page" : "html_small";
  }
  if (ct.includes("application/json")) return bodySize > 200 ? "json_data" : "json_small";
  if (ct.includes("text/html")) return "html_page";
  return "unknown";
}

function methodProbe(urlStr, method, extraHeaders = {}, maxRedirects = 3) {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const mod = u.protocol === "https:" ? https : http;
      const headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": method === "POST"
          ? "application/json, text/javascript, */*;q=0.8"   // POST优先JSON，防止服务器按Accept返回HTML
          : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        ...extraHeaders
      };
      if (method === "POST") {
        if (!headers["Content-Type"]) headers["Content-Type"] = "application/x-www-form-urlencoded";
        if (!headers["X-Requested-With"]) headers["X-Requested-With"] = "XMLHttpRequest";
      }
      const opts = {
        hostname: u.hostname, port: u.port, path: u.pathname + u.search,
        method,
        headers,
        rejectUnauthorized: false,
        timeout: 10000
      };
      const req = mod.request(opts, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          if (maxRedirects <= 0) return resolve({ status: res.statusCode, error: "Too many redirects" });
          const loc = res.headers.location;
          if (!loc) return resolve({ status: res.statusCode, error: "Redirect without location" });
          try {
            const nextUrl = new URL(loc, urlStr).href;
            const mergedHeaders = { ...extraHeaders };
            try { if (new URL(nextUrl).hostname !== u.hostname) delete mergedHeaders.Cookie; } catch (e) { /* ignore */ }
            return resolve(methodProbe(nextUrl, method, mergedHeaders, maxRedirects - 1));
          } catch (e) { return resolve({ status: res.statusCode, error: "Invalid redirect URL" }); }
        }
        let body = "";
        let overflow = false;
        res.on("data", c => {
          if (body.length < BODY_CAP) { body += c; if (body.length >= BODY_CAP) { body = body.substring(0, BODY_CAP); overflow = true; } }
        });
        res.on("end", () => {
          const bodySize = body.length;
          const bodyPreview = body.substring(0, PREVIEW_LEN);
          const ct = res.headers["content-type"] || null;
          resolve({
            status: res.statusCode, method,
            contentType: ct,
            contentLength: res.headers["content-length"] || null,
            bodySize,
            truncated: overflow || undefined,
            bodyPreview,
            bodyType: detectBodyType(bodyPreview, bodySize, ct),
            server: res.headers.server || null,
            location: res.headers.location || null,
          });
        });
      });
      req.on("timeout", () => { req.destroy(); resolve({ error: "TIMEOUT" }); });
      req.on("error", (e) => { resolve({ error: e.message }); });
      if (method === "POST") req.write("");
      req.end();
    } catch (e) { resolve({ error: e.message }); }
  });
}

// 旧版 HEAD 探测，兼容保留
function probeRequest(urlStr, extraHeaders = {}, maxRedirects = 3) {
  return methodProbe(urlStr, "HEAD", extraHeaders, maxRedirects);
}

module.exports = { fetchURL, fetchWithCache, fetchAllWithConcurrency, probeRequest, methodProbe, clearCache, cacheStats };
