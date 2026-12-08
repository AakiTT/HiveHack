#!/usr/bin/env node
// ===================================================================
// SnowEyes MCP Server v1.0.0 — 错误标准化 + 状态码分类
//
// v0.6.8 修复:
//   - [feat] scanApiResponses: 每条结果新增 statusCategory (ACCESSIBLE/FORBIDDEN/NOT_FOUND/...)
//   - [feat] scanApiResponses: 新增 statusSummary 汇总各分类计数
//   - [feat] scanApiResponses: 网络错误分类为 TIMEOUT/DNS/SSL/PARSE + hint 修复建议
//   - [feat] MCP工具调用顶层 catch 同样标准化 (errorType + errorMessage + hint)
// v0.6.7 修复:
//   - [fix] Bug#5 authHints始终为空：autoDiscover路径警告从highValue迁移到authHints
//   - [fix] 非autoDiscover路径无登录页检测：加上detectLoginPage+cookie检查
//   - [fix] 扫描历史API降级时生成authHints告警（removedApis>0且newApis=0）
// v0.6.6 修复:
//   - [fix] extractBasePath: 单段部署目录(如/myapp2022)不再被误pop为/
//   - [fix] inferContentType: 无jsContext时根据路径后缀(.json/.xml)降级推断
//   - [fix] skipExt: 4处正则仅检查路径部分(排除query string)
//   - [fix] stderr版本号: v0.6.4→v0.6.6
//   - iframe穿透上限5→10
//   - scanApiResponses按level排序(A/B优先)
// v0.6.5 修复:
//   - [fix] Bug#1 generatePackets: packetSample curl/URL 补全 basePath（与probe对齐）
//   - [fix] Bug#2 fetchWithCache: 缓存key加入Cookie哈希，登录前后不再交叉污染
//   - [fix] Bug#3 scanApiResponses: API探测URL补全 basePath
//   - [fix] Bug#4 scriptResults: 同上缓存修复，JS文件扫描不再返回错误页面内容
// v0.6.3:
//   - 提取内联<script>块并扫描
//   - 从DOM提取<a href>/<form action>/<iframe src>路径
// v0.6.1:
//   - autoDiscover: 从HTML自动提取<script src> → 并发扫描
//   - scanResponse: 对发现的API发送请求→扫描返回JSON
//   - scanHistory: 扫描历史对比（MD5哈希+diff）
// ===================================================================
const RULES = require("./lib/rules");
const { scan, generatePackets } = require("./lib/scanner");
const { generatePathDict, extractParamNames } = require("./lib/dict");
const { fetchURL, fetchWithCache, fetchAllWithConcurrency, clearCache, cacheStats } = require("./lib/fetcher");
const { getProbeList, extractBasePath, getStats: getDictStats, probeExec } = require("./lib/frameworks");

// ===================================================================
// v0.6.1: 扫描历史对比
// ===================================================================
const crypto = require("crypto");
const scanHistory = new Map(); // hostname → {hash, timestamp, sections}

function hashApis(sections) {
  const absItems = (sections["API接口(绝对路径)"]?.items || []).map(i => i.path || i).sort().join(",");
  const relItems = (sections["API接口(相对路径)"]?.items || []).map(i => i.path || i).sort().join(",");
  return crypto.createHash("md5").update(absItems + "|" + relItems).digest("hex").slice(0, 12);
}

function diffWithHistory(hostname, sections) {
  const prev = scanHistory.get(hostname);
  if (!prev) {
    scanHistory.set(hostname, { hash: hashApis(sections), timestamp: Date.now(), sections });
    return null;
  }
  const currentHash = hashApis(sections);
  if (currentHash === prev.hash) {
    return { changed: false, newApis: [], removedApis: [], message: "无变化" };
  }
  const prevAbsSet = new Set((prev.sections["API接口(绝对路径)"]?.items || []).map(i => i.path || i));
  const prevRelSet = new Set((prev.sections["API接口(相对路径)"]?.items || []).map(i => i.path || i));
  const curAbsSet = new Set((sections["API接口(绝对路径)"]?.items || []).map(i => i.path || i));
  const curRelSet = new Set((sections["API接口(相对路径)"]?.items || []).map(i => i.path || i));
  const newApis = [...[...curAbsSet].filter(x => !prevAbsSet.has(x)), ...[...curRelSet].filter(x => !prevRelSet.has(x))];
  const removedApis = [...[...prevAbsSet].filter(x => !curAbsSet.has(x)), ...[...prevRelSet].filter(x => !curRelSet.has(x))];
  scanHistory.set(hostname, { hash: currentHash, timestamp: Date.now(), sections });
  return { changed: newApis.length > 0 || removedApis.length > 0, newApis, removedApis, message: "新增" + newApis.length + " | 移除" + removedApis.length };
}

// ===================================================================
// v0.6.1: 自动发现<script src> → 并发扫描
// ===================================================================
function extractScriptSrcs(htmlContent, baseUrl) {
  const srcs = [];
  const seen = new Set();
  const re = /<script[^>]*src=["']([^"']+)["'][^>]*>/gi;
  for (const m of htmlContent.matchAll(re)) {
    let src = m[1];
    try {
      const absUrl = new URL(src, baseUrl).href;
      if (!seen.has(absUrl)) { seen.add(absUrl); srcs.push(absUrl); }
    } catch (e) { /* 相对路径无法解析则跳过 */ }
  }
  return srcs;
}

// v1.1.0: 提取<link rel=preload/modulepreload/prefetch as=script> — SPA JS发现盲区
// 背景: Vite/Webpack打包的Vue/React SPA, HTML常只有<div id=app>+preload链接,
// 没有<script src>, 导致extractScriptSrcs颗粒无收
function extractLinkPreloads(htmlContent, baseUrl) {
  const urls = [];
  const seen = new Set();
  // 匹配 <link rel="preload|modulepreload|prefetch" href="..." (as="script"可选)
  const re = /<link[^>]*\srel=["'](?:preload|modulepreload|prefetch)["'][^>]*\shref=["']([^"']+)["'][^>]*>/gi;
  for (const m of htmlContent.matchAll(re)) {
    let href = m[1];
    // modulepreload 隐式就是script; preload需要看as属性(不写as也当script)
    const tag = m[0];
    const asMatch = tag.match(/\sas=["'](style|font|image|fetch|worker)["']/i);
    if (asMatch) continue; // 非script类型跳过
    const skipExt = /\.(css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map|pdf)($|\?)/i;
    if (skipExt.test(href.split('?')[0])) continue;
    try {
      const absUrl = new URL(href, baseUrl).href;
      if (!seen.has(absUrl)) { seen.add(absUrl); urls.push(absUrl); }
    } catch (e) { /* 跳过 */ }
  }
  return urls;
}

// v0.6.2: 提取内联<script>块（无src属性的script标签内容）
function extractInlineScripts(htmlContent) {
  const scripts = [];
  const re = /<script(?![^>]*\ssrc\s*=\s*["'])[^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of htmlContent.matchAll(re)) {
    const code = m[1].trim();
    if (code.length > 10) scripts.push(code);
  }
  return scripts;
}

// v0.6.3: 从HTML中提取<iframe src>绝对URL列表（用于追踪iframe页面）
function extractIframeSrcs(htmlContent, baseUrl) {
  const urls = [];
  const seen = new Set();
  const skipExt = /\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map|pdf)($|\?)/i;
  for (const m of htmlContent.matchAll(/<iframe\s[^>]*src=["']([^"']+)["'][^>]*>/gi)) {
    let src = m[1];
    if (!src || src === '#' || skipExt.test(src.split('?')[0])) continue;
    try {
      const absUrl = new URL(src, baseUrl).href;
      if (!seen.has(absUrl)) { seen.add(absUrl); urls.push(absUrl); }
    } catch (e) { /* 跳过无法解析的 */ }
  }
  return urls;
}

// v0.6.2: 从DOM提取路径（<a href> / <form action> / <iframe src>）
function extractDomApis(htmlContent, baseUrl) {
  const paths = [];
  const seen = new Set();
  const skipExt = /\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map|less|scss|pdf|rar|zip|doc|xls|xlsx|docx)($|\?)/i;

  // <a href>
  for (const m of htmlContent.matchAll(/<a\s[^>]*href=["']([^"']+)["'][^>]*>/gi)) {
    const h = m[1];
    if (!h || h === '#' || h.startsWith('javascript:') || h.startsWith('http://') || h.startsWith('https://') || h.startsWith('mailto:') || h.startsWith('tel:')) continue;
    if (skipExt.test(h.split('?')[0])) continue;
    if (h.length > 1 && h.length < 300 && !seen.has(h)) { seen.add(h); paths.push(h); }
  }

  // <form action>
  for (const m of htmlContent.matchAll(/<form\s[^>]*action=["']([^"']+)["'][^>]*>/gi)) {
    const a = m[1];
    if (!a || a === '#' || a.startsWith('javascript:') || skipExt.test(a.split('?')[0])) continue;
    if (!seen.has(a)) { seen.add(a); paths.push(a); }
  }

  // <iframe src>
  for (const m of htmlContent.matchAll(/<iframe\s[^>]*src=["']([^"']+)["'][^>]*>/gi)) {
    const s = m[1];
    if (!s || s.startsWith('http://') || s.startsWith('https://')) continue;
    if (skipExt.test(s.split('?')[0])) continue;
    if (!seen.has(s)) { seen.add(s); paths.push(s); }
  }

  // 转成D级API注解对象（匹配插件输出格式）
  return paths.map(path => ({
    path,
    method: 'GET',
    level: 'D',
    feature: '-',
    contentType: 'application/x-www-form-urlencoded',
    params: '',
    contextConfidence: 'medium',
    jsContext: undefined
  }));
}

function detectLoginPage(html) {
  if (!html || html.length < 1000) return false;
  const len = html.length;
  const hasIframe = /<iframe/i.test(html);
  const hasPassword = /type=["']password["']/i.test(html);
  const hasCaptcha = /captcha|验证码|yzm/i.test(html);
  const hasLogin = /login|登录/.test(html.substring(0, 2000)); // only look in head area
  const tinyHtml = len < 50000;
  // 抓主页不到30KB且无iframe+有登录特征 → 极可能是未认证登录页
  if (tinyHtml && !hasIframe && (hasPassword || hasCaptcha || hasLogin)) return true;
  // 有密码框+验证码 → 确定是登录页
  if (hasPassword && hasCaptcha) return true;
  return false;
}

async function autoDiscoverAndScan(baseUrl, cookie = "") {
  const extraHeaders = cookie ? { Cookie: cookie } : {};
  // 1. 抓主页
  const mainResp = await fetchWithCache(baseUrl, extraHeaders);
  const mainHtml = mainResp.body || "";
  const mainResult = scan(mainHtml, baseUrl);
  const loginPageDetected = detectLoginPage(mainHtml);

  // 2. 提取所有<script src> + <link rel=preload/modulepreload>（SPA入口JS盲区覆盖）
  const scriptUrls = extractScriptSrcs(mainHtml, baseUrl);
  const preloadUrls = extractLinkPreloads(mainHtml, baseUrl);
  // 合并去重: preload优先，因为SPA的主bundle通常只在这里
  const allJsUrls = [...new Set([...preloadUrls, ...scriptUrls])];

  // 3. 并发抓所有JS（v0.6.8: 限制并发数，避免触发WAF）
  const jsResults = await fetchAllWithConcurrency(allJsUrls.map((jsUrl) => async () => {
    try {
      const resp = await fetchWithCache(jsUrl, extraHeaders);
      const jsContent = resp.body || "";
      const r = scan(jsContent, jsUrl);
      return { url: jsUrl, status: resp.status, summary: r.summary, fingerprints: r.fingerprints, sections: r.sections };
    } catch (e) {
      return { url: jsUrl, error: e.message };
    }
  }), 8);

  // 4. 合并结果
  const merged = {
    sections: JSON.parse(JSON.stringify(mainResult.sections)),
    fingerprints: [...mainResult.fingerprints],
    highValue: [...mainResult.highValue],
    authHints: [...mainResult.authHints],
  };

  for (const jsr of jsResults) {
    if (jsr.error) continue;
    merged.fingerprints = [...new Set([...merged.fingerprints, ...(jsr.fingerprints || [])])];
    for (const [title, sec] of Object.entries(jsr.sections || {})) {
      if (!merged.sections[title]) merged.sections[title] = { count: 0, items: [] };
      const existing = new Set(merged.sections[title].items.map(i => typeof i === "string" ? i : (i.path || JSON.stringify(i))));
      for (const item of sec.items) {
        const key = typeof item === "string" ? item : (item.path || JSON.stringify(item));
        if (!existing.has(key)) { merged.sections[title].items.push(item); existing.add(key); }
      }
      merged.sections[title].count = merged.sections[title].items.length;
    }
  }

  // 5. v0.6.2: 扫描内联<script>块
  const inlineScripts = extractInlineScripts(mainHtml);
  if (inlineScripts.length > 0) {
    for (const code of inlineScripts) {
      const r = scan(code, baseUrl);
      merged.fingerprints = [...new Set([...merged.fingerprints, ...(r.fingerprints || [])])];
      for (const [title, sec] of Object.entries(r.sections || {})) {
        if (!merged.sections[title]) merged.sections[title] = { count: 0, items: [] };
        const existing = new Set(merged.sections[title].items.map(i => typeof i === "string" ? i : (i.path || JSON.stringify(i))));
        for (const item of sec.items) {
          const key = typeof item === "string" ? item : (item.path || JSON.stringify(item));
          if (!existing.has(key)) { merged.sections[title].items.push(item); existing.add(key); }
        }
        merged.sections[title].count = merged.sections[title].items.length;
      }
    }
  }

  // 6. v0.6.2: 提取DOM路径（href/action/src）
  const domApis = extractDomApis(mainHtml, baseUrl);
  if (domApis.length > 0) {
    const relTitle = "API接口(相对路径)";
    if (!merged.sections[relTitle]) merged.sections[relTitle] = { count: 0, items: [] };
    const existing = new Set(merged.sections[relTitle].items.map(i => i.path));
    for (const api of domApis) {
      if (!existing.has(api.path)) { merged.sections[relTitle].items.push(api); existing.add(api.path); }
    }
    merged.sections[relTitle].count = merged.sections[relTitle].items.length;
  }

  // 7. v0.6.3: 追踪iframe页面，扫描其内联JS和DOM路径
  //    原理: SPA/传统多页面应用中，核心业务页面常通过iframe加载
  //    （如/system/main），主HTML只包含框架，接口全部藏在iframe页面里。
  //    只扫主HTML会漏掉大量内联JS中定义的端点。
  const iframeUrls = extractIframeSrcs(mainHtml, baseUrl);
  let iframesScanned = 0;
  if (iframeUrls.length > 0) {
    for (const iframeUrl of iframeUrls.slice(0, 10)) {
      try {
        const iframeResp = await fetchWithCache(iframeUrl, extraHeaders);
        const iframeHtml = iframeResp.body || "";
        if (!iframeHtml.trim().startsWith("<")) continue;
        iframesScanned++;

        // 7a. 扫描iframe页面的内联<script>
        const iframeInlineScripts = extractInlineScripts(iframeHtml);
        for (const code of iframeInlineScripts) {
          const r = scan(code, baseUrl);
          merged.fingerprints = [...new Set([...merged.fingerprints, ...(r.fingerprints || [])])];
          for (const [title, sec] of Object.entries(r.sections || {})) {
            if (!merged.sections[title]) merged.sections[title] = { count: 0, items: [] };
            const existing = new Set(merged.sections[title].items.map(i => typeof i === "string" ? i : (i.path || JSON.stringify(i))));
            for (const item of sec.items) {
              const key = typeof item === "string" ? item : (item.path || JSON.stringify(item));
              if (!existing.has(key)) { merged.sections[title].items.push(item); existing.add(key); }
            }
            merged.sections[title].count = merged.sections[title].items.length;
          }
        }

        // 7b. 扫描iframe页面的DOM路径
        const iframeDomApis = extractDomApis(iframeHtml, baseUrl);
        if (iframeDomApis.length > 0) {
          const relTitle = "API接口(相对路径)";
          if (!merged.sections[relTitle]) merged.sections[relTitle] = { count: 0, items: [] };
          const existing = new Set(merged.sections[relTitle].items.map(i => i.path));
          for (const api of iframeDomApis) {
            if (!existing.has(api.path)) { merged.sections[relTitle].items.push(api); existing.add(api.path); }
          }
          merged.sections[relTitle].count = merged.sections[relTitle].items.length;
        }
      } catch (e) { /* iframe页面可能鉴权失败，静默跳过 */ }
    }
  }

  // 8. 历史对比
  let hostname = "unknown";
  try { hostname = new URL(baseUrl).hostname; } catch (e) {}
  const diff = diffWithHistory(hostname, merged.sections);

  // v0.6.7: 认证相关警告 → authHints（而非highValue）
  if (loginPageDetected && !cookie) {
    merged.authHints.push({
      type: "missing_cookie",
      message: "⚠️ 未传Cookie，服务器返回登录页",
      detail: "无Cookie无法扫描认证后的JS API和iframe内容。请通过浏览器MCP获取Cookie后传入cookie参数重新扫描。"
    });
  }
  // v0.6.7: 历史对比API降级告警（有历史记录但本次API全部丢失 → 大概率没传Cookie）
  if (diff && diff.changed && diff.removedApis.length > 0 && diff.newApis.length === 0) {
    merged.authHints.push({
      type: "api_degradation",
      message: "⚠️ 扫描结果降级：" + diff.message,
      detail: "与上次扫描相比丢失了" + diff.removedApis.length + "个API，可能是未传Cookie或Cookie过期导致被重定向到登录页。请获取有效Cookie后重新扫描。"
    });
  }

  return {
    url: baseUrl,
    status: mainResp.status,
    scriptUrlsFound: allJsUrls.length,
    preloadUrlsFound: preloadUrls.length,
    inlineScriptsFound: inlineScripts.length,
    scriptUrlsScanned: jsResults.filter(r => !r.error).length,
    iframesScanned,
    loginPageDetected: loginPageDetected || undefined,
    scriptResults: jsResults.map(r => ({ url: r.url, status: r.status, error: r.error || null, apiCount: r.sections ? (r.sections["API接口(绝对路径)"]?.count || 0) + (r.sections["API接口(相对路径)"]?.count || 0) : 0 })),
    scanHistory: diff,
    ...merged
  };
}

// ===================================================================
// v0.6.3: API响应内容扫描
// 修复: HTML响应不再跳过——提取DOM路径、内联脚本中的API
// ===================================================================
// v0.6.8: 状态码分类 + 错误标准化
const STATUS_CATEGORY = {
  SUCCESS: "🟢 ACCESSIBLE",       // 2xx
  REDIRECT: "🟡 REDIRECT",       // 3xx
  FORBIDDEN: "🔴 FORBIDDEN",     // 401/403 — 存在但需要权限
  NOT_FOUND: "⚫ NOT_FOUND",     // 404 — 不存在
  SERVER_ERROR: "🟠 SVR_ERROR",  // 5xx
};
function categorizeStatus(code) {
  if (!code || code === 0) return null;
  if (code >= 200 && code < 300) return STATUS_CATEGORY.SUCCESS;
  if (code >= 300 && code < 400) return STATUS_CATEGORY.REDIRECT;
  if (code === 401 || code === 403) return STATUS_CATEGORY.FORBIDDEN;
  if (code === 404) return STATUS_CATEGORY.NOT_FOUND;
  if (code >= 500) return STATUS_CATEGORY.SERVER_ERROR;
  return String(code);
}
function categorizeError(errMsg) {
  const m = (errMsg || "").toLowerCase();
  if (/timeout|timed?\s*out|etimedout/i.test(m)) return { category: "⏱ TIMEOUT", hint: "服务器无响应或网络延迟，可重试" };
  if (/enotfound|dns|getaddrinfo|econnrefused/i.test(m)) return { category: "🌐 DNS/CONNECT", hint: "域名解析失败或端口不可达" };
  if (/certificate|ssl|tls|unsafe_legacy_renegotiation/i.test(m)) return { category: "🔒 SSL/TLS", hint: "证书错误，可能需跳过TLS验证" };
  if (/redirect|too many/i.test(m)) return { category: "↪ REDIRECT_LOOP", hint: "重定向循环或跟踪深度超限" };
  if (/body|parse|json/i.test(m)) return { category: "📦 PARSE", hint: "响应体解析失败" };
  return { category: "❌ UNKNOWN", hint: m };
}

async function scanApiResponses(baseUrl, apis, cookie = "") {
  const extraHeaders = cookie ? { Cookie: cookie } : {};
  let origin = "", basePath = "/";
  try {
    const u = new URL(baseUrl);
    origin = u.protocol + "//" + u.hostname + (u.port ? ":" + u.port : "");
    const bp = extractBasePath(baseUrl);
    basePath = bp.basePath;
  } catch (e) {}

  const levelOrder = { A: 0, B: 1, C: 2, D: 3 };
  const getApis = apis
    .filter(a => (a.method === "GET" || a.method === "C") && !a.path.includes("download") && !a.path.includes("export"))
    .sort((a, b) => (levelOrder[a.level] || 3) - (levelOrder[b.level] || 3));

  const statusCounts = {}; // 汇总各分类计数
  // v0.6.8: 使用并发控制替代 Promise.all
  const results = await fetchAllWithConcurrency(getApis.slice(0, 15).map((api) => async () => {
    const cleanPath = api.path.replace(/^\/+/, "");
    const path = api.path.startsWith(basePath) ? api.path : (basePath + cleanPath);
    const fullUrl = api.path.startsWith("http") ? api.path : origin + path;
    try {
      const resp = await fetchURL(fullUrl, extraHeaders);
      const body = resp.body || "";
      const ct = (resp.headers && (resp.headers["content-type"] || "")) || "";
      const cat = categorizeStatus(resp.status) || "UNKNOWN";
      statusCounts[cat] = (statusCounts[cat] || 0) + 1;

      // JSON响应
      if (body.trim().startsWith("{") || body.trim().startsWith("[")) {
        const r = scan(body, fullUrl);
        return { path: api.path, status: resp.status, statusCategory: cat, highValue: r.highValue, summary: r.summary, phones: r.sections["手机号码"]?.items || [], emails: r.sections["邮箱"]?.items || [], idcards: r.sections["身份证号"]?.items || [], credentials: r.sections["用户名密码"]?.items || [], idKeys: r.sections["ID密钥"]?.items || [] };
      }

      // HTML响应
      if (body.trim().startsWith("<") || ct.includes("text/html")) {
        const domApis = extractDomApis(body, fullUrl);
        const inlineScripts = extractInlineScripts(body);
        const inlineApis = [];
        for (const code of inlineScripts) {
          const r = scan(code, fullUrl);
          const relItems = r.sections["API接口(相对路径)"]?.items || [];
          const absItems = r.sections["API接口(绝对路径)"]?.items || [];
          for (const item of [...relItems, ...absItems]) inlineApis.push(item.path || item);
        }
        return {
          path: api.path, status: resp.status, statusCategory: cat, contentType: ct, htmlScanned: true,
          domApisFound: domApis.length, inlineScriptsFound: inlineScripts.length,
          apisFromHtml: [...new Set([...domApis.map(d => d.path), ...inlineApis])].slice(0, 50)
        };
      }

      // 其他类型
      return { path: api.path, status: resp.status, statusCategory: cat, contentType: ct, skipped: true };
    } catch (e) {
      const err = categorizeError(e.message);
      statusCounts[err.category] = (statusCounts[err.category] || 0) + 1;
      return { path: api.path, error: e.message, errorCategory: err.category, errorHint: err.hint };
    }
  }), 6);

  return {
    scannedCount: results.length,
    statusSummary: statusCounts,
    withSensitive: results.filter(r => r.phones?.length || r.emails?.length || r.idcards?.length || r.credentials?.length),
    htmlResults: results.filter(r => r.htmlScanned),
    errors: results.filter(r => r.errorCategory),
    all: results
  };
}

// ===================================================================
// MCP 工具定义
// ===================================================================
const TOOLS = [
  {
    name: "snoweyes_scan",
    description: "扫描目标URL（支持单URL/urls批量/autoDiscover自动发现JS）。26板块+智能分析+数据包样本+历史对比",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "目标URL" },
        urls: { type: "array", items: { type: "string" }, description: "批量扫描多个URL（并发）" },
        cookie: { type: "string", description: "Cookie字符串" },
        autoDiscover: { type: "boolean", description: "自动提取<script src>并发扫描所有JS（默认false）" },
        scanResponses: { type: "boolean", description: "对发现的GET API发送请求扫描返回JSON（默认false）" }
      },
      required: ["url"]
    }
  },
  {
    name: "snoweyes_scan_content",
    description: "直接扫描文本内容（JS/HTML片段），含26板块+智能分析+Vue路由提取",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "待扫描文本" },
        label: { type: "string", description: "来源标签" },
        baseUrl: { type: "string", description: "来源URL" }
      },
      required: ["content"]
    }
  },
  {
    name: "snoweyes_fingerprint",
    description: "识别框架/服务指纹（Body+Header双源匹配，30+规则）",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "目标URL" },
        cookie: { type: "string", description: "Cookie字符串" }
      },
      required: ["url"]
    }
  },
  {
    name: "snoweyes_dict",
    description: "路径字典生成（笛卡尔积），返回前30条预览+总数",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "目标URL" },
        cookie: { type: "string", description: "Cookie字符串" }
      },
      required: ["url"]
    }
  },
  {
    name: "snoweyes_params",
    description: "参数名导出（API query + script标签KV），超过50条只返前30",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "目标URL" },
        cookie: { type: "string", description: "Cookie字符串" }
      },
      required: ["url"]
    }
  },
  {
    name: "snoweyes_probe_exec",
    description: "框架探隐+并发探测（GET+POST双方法+返回包体大小）。指纹命中后加载框架字典，内置HTTP引擎并发探测隐藏端点，直接返回结果。比snoweyes_probe少一步人工curl步骤。默认ALL模式对每个URL同时发GET+POST，通过bodySize对比区分假200(42B错误JSON)和真端点(50KB数据)。参数probeMethod: ALL(默认,推荐) | GET | POST。",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "目标URL（提取basePath）" },
        fingerprints: { type: "array", items: { type: "string" }, description: "框架指纹列表，如 ['RuoYi','SpringBoot']。空数组仅用通用字典" },
        cookie: { type: "string", description: "Cookie字符串(JSESSIONID等)" },
        concurrency: { type: "number", description: "并发数，默认10（ALL模式每个URL发2个请求）" },
        includeGeneric: { type: "boolean", description: "是否加载通用字典(27K条)，默认false" },
        probeMethod: { type: "string", description: "ALL(默认,GET+POST双探) | GET | POST" }
      },
      required: ["url"]
    }
  },
  {
    name: "snoweyes_cache",
    description: "JS缓存状态查询（大小/命中率）",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "snoweyes_history",
    description: "查看/清除扫描历史对比记录",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", description: "list列出全部 | clear清除 | 不传查看统计" }
      }
    }
  },
  {
    name: "snoweyes_probe",
    description: "框架探隐：指纹命中后加载框架字典+通用字典，用HEAD探测隐藏端点。需传cookie参数用于产测。返回探测URL列表后由调用方(Playwright/curl)执行并发探测。",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "目标页面URL（用于提取basePath+拼接探测URL）" },
        fingerprints: { type: "array", items: { type: "string" }, description: "框架指纹列表，如 ['RuoYi','SpringBoot']。空数组则仅用通用字典" },
        cookie: { type: "string", description: "Cookie字符串(JSESSIONID等)，用于拼接curl/数据包" }
      },
      required: ["url"]
    }
  },
];

// ===================================================================
// MCP 协议
// ===================================================================
function send(id, result) {
  if (id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    try { const msg = JSON.parse(line); handleMessage(msg); }
    catch (e) { console.error("Parse error:", e.message); }
  }
});

async function handleMessage(msg) {
  const { id, method, params } = msg;

  if (method === "initialize") {
    return send(id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "SnowEyes", version: "1.0.0" } });
  }
  if (method === "notifications/initialized") return;
  if (method === "tools/list") return send(id, { tools: TOOLS });

  if (method === "tools/call") {
    try {
      let result;
      const args = params.arguments || {};

      if (params.name === "snoweyes_scan") {
        if (args.autoDiscover) {
          // v0.6.1: 自动发现模式
          result = await autoDiscoverAndScan(args.url, args.cookie || "");
        } else {
          // 原批量/单URL模式
          const extraHeaders = args.cookie ? { Cookie: args.cookie } : {};
          const targetUrls = args.urls && args.urls.length > 0
            ? (args.url ? [args.url, ...args.urls] : args.urls)
            : [args.url];

          const allResults = await Promise.all(targetUrls.map(async (u) => {
            try {
              const fetched = await fetchWithCache(u, extraHeaders);
              const content = fetched.body || fetched.redirect || "";
              const r = scan(content, u);
              // v0.6.7: 登录页检测 → authHints（autoDiscover=false时也触发）
              if (detectLoginPage(content) && !args.cookie) {
                r.authHints.push({
                  type: "missing_cookie",
                  message: "⚠️ 未传Cookie，服务器返回登录页",
                  detail: "无Cookie无法扫描认证后的内容。请通过浏览器MCP获取Cookie后传入cookie参数重新扫描。"
                });
              }
              // v0.6.2: 提取DOM路径注入API接口
              const doms = extractDomApis(content, u);
              if (doms.length > 0) {
                const relTitle = "API接口(相对路径)";
                if (!r.sections[relTitle]) r.sections[relTitle] = { count: 0, items: [] };
                const existing = new Set(r.sections[relTitle].items.map(i => i.path));
                for (const api of doms) {
                  if (!existing.has(api.path)) { r.sections[relTitle].items.push(api); existing.add(api.path); }
                }
                r.sections[relTitle].count = r.sections[relTitle].items.length;
              }
              r._url = u; r._status = fetched.status; r._redirect = fetched.redirect || null;
              return r;
            } catch (e) { return { _url: u, _error: e.message }; }
          }));

          if (targetUrls.length === 1) {
            result = allResults[0];
            // 抓取失败时 allResults[0] 只有 {_url,_error}，没有 sections。
            // 直接抛出原始错误，交给外层 catch 分类，避免被 TypeError 覆盖成 INTERNAL。
            if (result._error) throw new Error(result._error);
            result.url = args.url;
            result.status = result._status;
            result.redirect = result._redirect || null;
            delete result._url; delete result._status; delete result._redirect;
            // 历史对比
            let hostname = "unknown";
            try { hostname = new URL(args.url).hostname; } catch (e) {}
            result.scanHistory = diffWithHistory(hostname, result.sections);
            // v0.6.7: 历史对比API降级告警
            if (result.scanHistory && result.scanHistory.changed && result.scanHistory.removedApis.length > 0 && result.scanHistory.newApis.length === 0) {
              result.authHints.push({
                type: "api_degradation",
                message: "⚠️ 扫描结果降级：" + result.scanHistory.message,
                detail: "与上次扫描相比丢失了" + result.scanHistory.removedApis.length + "个API，可能因未传Cookie或Cookie过期。请获取有效Cookie后重新扫描。"
              });
            }
          } else {
            const merged = { sections: {}, fingerprints: [], highValue: [], authHints: [] };
            const perUrl = [];
            for (const r of allResults) {
              perUrl.push({ url: r._url || r.url, status: r._status, error: r._error || null, summary: r.summary });
              if (r._error) continue;
              for (const [title, sec] of Object.entries(r.sections || {})) {
                if (!merged.sections[title]) merged.sections[title] = { count: 0, items: [] };
                const existing = new Set(merged.sections[title].items.map(i => typeof i === "string" ? i : i.path || JSON.stringify(i)));
                for (const item of sec.items) {
                  const key = typeof item === "string" ? item : (item.path || JSON.stringify(item));
                  if (!existing.has(key)) { merged.sections[title].items.push(item); existing.add(key); }
                }
                merged.sections[title].count = merged.sections[title].items.length;
              }
              merged.fingerprints = [...new Set([...merged.fingerprints, ...(r.fingerprints || [])])];
              for (const hv of (r.highValue || [])) {
                if (!merged.highValue.find(h => h.label === hv.label)) merged.highValue.push(hv);
              }
              merged.authHints = [...new Set([...merged.authHints, ...(r.authHints || [])])];
            }
            const hvApi = merged.highValue.find(h => h.type === "A");
            if (hvApi) {
              const absCount = merged.sections["API接口(绝对路径)"]?.count || 0;
              const relCount = merged.sections["API接口(相对路径)"]?.count || 0;
              hvApi.count = absCount + relCount;
              hvApi.detail = "绝对" + absCount + " | 相对" + relCount;
            }
            result = { url: args.url, totalUrls: targetUrls.length, perUrl, ...merged };
          }

        }

        // v0.6.1: 可选API响应扫描（autoDiscover和非autoDiscover都支持）
        if (args.scanResponses) {
          const allApis = [...(result.sections["API接口(绝对路径)"]?.items || []), ...(result.sections["API接口(相对路径)"]?.items || [])];
          result.apiResponses = await scanApiResponses(args.url, allApis, args.cookie || "");
        }

        // 数据包样本
        const absApis = result.sections["API接口(绝对路径)"]?.items || [];
        const relApis = result.sections["API接口(相对路径)"]?.items || [];
        const highApis = [...absApis, ...relApis].filter(a => a.level === "A" || a.level === "B").slice(0, 5);
        if (highApis.length > 0) result.packetSamples = generatePackets(args.url, highApis, args.cookie || "");

      } else if (params.name === "snoweyes_scan_content") {
        result = scan(args.content, args.baseUrl || "");
        result.label = args.label;

      } else if (params.name === "snoweyes_fingerprint") {
        const extraHeaders = args.cookie ? { Cookie: args.cookie } : {};
        const fetched = await fetchURL(args.url, extraHeaders);
        const content = fetched.body || "";
        const hdrs = fetched.headers || {};
        const bodyFp = RULES.FINGERPRINT_BODY.filter(f => f.pattern.test(content)).map(f => f.name);
        const headerFp = [];
        for (const [headerName, rules] of Object.entries(RULES.FINGERPRINT_HEADER)) {
          const hdrVal = hdrs[headerName] || hdrs[headerName.toLowerCase()] || "";
          if (!hdrVal) continue;
          for (const rule of rules) {
            if (headerName === "set-cookie") {
              const cookieStr = Array.isArray(hdrVal) ? hdrVal.join("; ") : String(hdrVal);
              if (rule.pattern && rule.pattern.test(cookieStr)) headerFp.push(rule.name);
            } else {
              const strVal = Array.isArray(hdrVal) ? hdrVal[0] || "" : String(hdrVal);
              if (rule.version && rule.version.test(strVal)) {
                const m = strVal.match(rule.version);
                headerFp.push((m && m[1]) ? rule.name + " " + m[1] : rule.name);
              } else if (rule.pattern && rule.pattern.test(strVal)) {
                headerFp.push(rule.name);
              }
            }
          }
        }
        const relevantHeaders = {};
        for (const k of ["server", "x-powered-by", "x-application-context", "set-cookie", "x-frame-options", "x-content-type-options", "strict-transport-security", "content-security-policy"]) {
          const v = hdrs[k] || hdrs[k.toLowerCase()];
          if (v) relevantHeaders[k] = v;
        }
        result = { fingerprints: [...new Set([...bodyFp, ...headerFp])], bodyFingerprints: bodyFp, headerFingerprints: headerFp, headers: relevantHeaders };

      } else if (params.name === "snoweyes_dict") {
        const extraHeaders = args.cookie ? { Cookie: args.cookie } : {};
        const fetched = await fetchURL(args.url, extraHeaders);
        const scanResult = scan(fetched.body || "", args.url);
        const allPaths = generatePathDict(scanResult, args.url);
        let hostname = "dict";
        try { hostname = new URL(args.url).hostname; } catch (e) {}
        result = { url: args.url, hostname, pathCount: allPaths.length, samplePaths: allPaths.slice(0, 30), downloadHint: "用 Playwright MCP 下载完整字典" };

      } else if (params.name === "snoweyes_params") {
        const extraHeaders = args.cookie ? { Cookie: args.cookie } : {};
        const fetched = await fetchURL(args.url, extraHeaders);
        const content = fetched.body || "";
        const scanResult = scan(content, args.url);
        const params = extractParamNames(scanResult, content);
        let hostname = "params";
        try { hostname = new URL(args.url).hostname; } catch (e) {}
        result = { url: args.url, hostname, paramCount: params.length, sampleParams: params.slice(0, 30), allParams: params.length <= 50 ? params : undefined };

      } else if (params.name === "snoweyes_probe") {
        const fingerprints = args.fingerprints || [];
        const probes = getProbeList(fingerprints, args.url);
        const { origin, basePath } = extractBasePath(args.url);
        const stats = getDictStats();
        const curlExamples = probes.slice(0, 5).map(p => {
          const ck = args.cookie ? " -H 'Cookie: " + args.cookie + "'" : "";
          return "curl -I -k '" + p.fullUrl + "'" + ck;
        });
        result = {
          url: args.url,
          origin, basePath,
          fingerprints: fingerprints.length ? fingerprints : ["(未识别, 仅通用字典)"],
          probeCount: probes.length,
          sampleProbes: probes.slice(0, 20).map(p => ({ path: p.relativePath, url: p.fullUrl })),
          sampleCurls: curlExamples,
          dictStats: stats,
          usage: "从sampleProbes取URL列表，用HEAD/GET并发探测。命中200/302为可访问，401/403为存在但需权限。"
        };

      } else if (params.name === "snoweyes_probe_exec") {
        // v0.4.0: 内置并发探测引擎 — 一步到位，无需外部curl
        const fingerprints = args.fingerprints || [];
        // 默认必须是 ALL：HEAD 没有响应体，bodySize 恒为 0，会把所有真端点判成假 200
        const probeMethod = String(args.probeMethod || "ALL").toUpperCase();
        if (!["ALL", "GET", "POST"].includes(probeMethod)) {
          throw new Error(`probeMethod 仅支持 ALL/GET/POST，收到: ${args.probeMethod}`);
        }
        result = await probeExec(
          fingerprints,
          args.url,
          args.cookie || "",
          {
            concurrency: args.concurrency || 10,
            includeGeneric: args.includeGeneric || false,
            probeMethod
          }
        );

      } else if (params.name === "snoweyes_cache") {
        result = cacheStats();

      } else if (params.name === "snoweyes_history") {
        if (args.action === "clear") {
          scanHistory.clear();
          result = { cleared: true, remaining: 0 };
        } else {
          const list = [];
          for (const [host, data] of scanHistory) {
            list.push({ hostname: host, hash: data.hash, timestamp: new Date(data.timestamp).toISOString(), apiCount: (data.sections["API接口(绝对路径)"]?.count || 0) + (data.sections["API接口(相对路径)"]?.count || 0) });
          }
          result = { historyCount: list.length, history: list };
        }
      }

      return send(id, { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
    } catch (e) {
      const errType = /timeout|timed?\s*out/i.test(e.message) ? "TIMEOUT"
        : /enotfound|dns|getaddrinfo|econnrefused/i.test(e.message) ? "DNS_CONNECT"
        : /parse|json|syntax/i.test(e.message) ? "PARSE"
        : "INTERNAL";
      return send(id, {
        content: [{ type: "text", text: JSON.stringify({
          error: true,
          errorType: errType,
          errorMessage: e.message,
          hint: errType === "TIMEOUT" ? "目标服务器无响应，可重试或检查网络"
            : errType === "DNS_CONNECT" ? "域名无法解析或目标拒绝连接，检查URL与端口"
            : errType === "PARSE" ? "内部解析错误，可能是响应格式异常"
            : "未知内部错误"
        }) }]
      });
    }
  }
}

process.stderr.write("SnowEyes MCP Server v1.0.0 ready (" + require("fs").readdirSync(__dirname + "/lib").length + " modules)\n");
