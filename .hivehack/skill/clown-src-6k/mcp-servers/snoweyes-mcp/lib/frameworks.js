// ===================================================================
// SnowEyes 框架knowledge-base v1.0
// 指纹命中 → 加载对应字典 → 注入隐藏端点
// 通用字典: 4个SecLists文件 (quickhits/common/api/WEB-INF)
// 框架字典: ruoyi / springboot / thinkphp (可扩展)
// ===================================================================
const fs = require("fs");
const path = require("path");
const { fetchAllWithConcurrency, methodProbe } = require("./fetcher");

const DICTS_DIR = path.join(__dirname, "..", "dicts");

// ——— 框架指纹 → 字典文件映射 ———
const FRAMEWORK_DICTS = {
  RuoYi:      ["ruoyi.txt", "springboot.txt"],
  SpringBoot: ["springboot.txt"],
  ThinkPHP:   ["thinkphp.txt"],
};

// 通用字典（所有扫描都加载，和框架无关）
const GENERIC_DICTS = [
  "quickhits.txt",                        // 2570条 高命中快速探测
  "common.txt",                           // 4751条 通用Web路径
  "common-api-endpoints-mazen160.txt",    // 174条 API端点
  "vulnerability-scan_j2ee-websites_WEB-INF.txt",  // 175条 Java WEB-INF
  "cms.txt",                              // 19684条 CMS敏感路径(WordPress/Drupal/Joomla)
];

// 缓存：文件名 → 路径数组
const dictCache = new Map();

function loadDict(filename) {
  if (dictCache.has(filename)) return dictCache.get(filename);
  const filepath = path.join(DICTS_DIR, filename);
  try {
    if (!fs.existsSync(filepath)) { dictCache.set(filename, []); return []; }
    const content = fs.readFileSync(filepath, "utf-8");
    const lines = content
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith("#") && l.length > 1);
    dictCache.set(filename, lines);
    return lines;
  } catch (e) {
    console.error(`[SnowEyes] Failed loading dict ${filename}: ${e.message}`);
    return [];
  }
}

// ——— 根据指纹列表，加载全部框架字典 ———
function loadFrameworkDicts(fingerprints) {
  const paths = new Set();
  for (const fp of fingerprints) {
    const dictFiles = FRAMEWORK_DICTS[fp];
    if (dictFiles) {
      for (const f of dictFiles) {
        for (const p of loadDict(f)) paths.add(p);
      }
    }
  }
  return [...paths];
}

// ——— 加载通用字典 ———
function loadGenericDicts() {
  const paths = new Set();
  for (const f of GENERIC_DICTS) {
    for (const p of loadDict(f)) paths.add(p);
  }
  return [...paths];
}

// ——— 提取 basePath：从URL中拆出项目前缀 ———
// e.g. https://example.com/myapp2022/index → origin=https://example.com, basePath=/myapp2022/
// e.g. https://example.com/myapp2022/login → basePath=/myapp2022/（login是无扩展名的端点）
//
// v0.6.3 修复: 无扩展名的末段一律视为端点/路由，pop掉
//   原理: Web应用中，路径末段如果没有 `.` 就是路由端点（如 /login、/user/list），
//   不应被当作目录拼入 basePath。唯一例外是纯数字（可能是ID而非目录）。
const HAS_EXTENSION = /\.(html?|jsp|php|aspx?|do|action)$/i;
function extractBasePath(url) {
  try {
    const u = new URL(url);
    const pathname = u.pathname;
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length > 0) {
      const last = parts[parts.length - 1];
      // 三种情况pop掉末段：
      //   1. 有已知文件扩展名 (index.html, page.php)
      //   2. 常见默认页名 (index, default, main, home, welcome, 及其扩展名变体)
      //   3. 不含 `.` 的纯路由名 (login, user/list, api/v1) — v0.6.3 新增
      // v0.6.6: 单段路径区分"部署目录"和"路由名"
      //   部署目录典型特征: 含数字(如myapp2022)、较长(≥6字符)、或无路由语义
      //   路由名典型特征: 短单词(login/admin/index等)
      const isSingleSegment = parts.length === 1;
      const looksLikeDeployDir = isSingleSegment &&
            (/\d/.test(last) || last.length >= 6);  // 含数字 or 较长→保留
      if (HAS_EXTENSION.test(last) ||
          /^(index|default|main|home|welcome)(\.[a-z]+)?$/i.test(last) ||
          (!isSingleSegment && !last.includes(".")) ||
          (isSingleSegment && !last.includes(".") && !looksLikeDeployDir)) {
        parts.pop();
      }
    }
    const base = parts.length > 0 ? "/" + parts.join("/") + "/" : "/";
    return { origin: u.protocol + "//" + u.hostname + (u.port ? ":" + u.port : ""), basePath: base };
  } catch (e) {
    return { origin: url.replace(/\/[^/]*$/, ""), basePath: "/" };
  }
}

// ——— 拼接完整探测URL ———
function buildProbeUrl(baseUrl, relativePath) {
  const { origin, basePath } = extractBasePath(baseUrl);
  const cleanPath = relativePath.replace(/^\/+/, "");
  return origin + basePath + cleanPath;
}

// ——— 核心：根据指纹生成框架增强端点列表 ———
function getFrameworkEndpoints(fingerprints, baseUrl) {
  if (!fingerprints || fingerprints.length === 0) return [];

  const frameworkPaths = loadFrameworkDicts(fingerprints);
  if (frameworkPaths.length === 0) return [];

  const { origin, basePath } = extractBasePath(baseUrl);

  return frameworkPaths.map(p => ({
    path: p,
    fullUrl: origin + basePath + p.replace(/^\/+/, ""),
    method: "GET",
    level: "C",
    feature: "框架枚举",
    contentType: "application/x-www-form-urlencoded",
    params: "",
    contextConfidence: "framework",
    jsContext: `[框架knowledge-base注入] 指纹: ${fingerprints.join(", ")}`,
    sourceDict: fingerprints.join(","),
  }));
}

// ——— 生成探测任务列表（通用+框架，去重） ———
function getProbeList(fingerprints, baseUrl) {
  const seen = new Set();
  const probes = [];

  // 框架字典优先
  const fwPaths = loadFrameworkDicts(fingerprints);
  // 通用字典
  const genPaths = loadGenericDicts();

  const { origin, basePath } = extractBasePath(baseUrl);

  for (const paths of [fwPaths, genPaths]) {
    for (const p of paths) {
      const clean = p.replace(/^\/+/, "");
      if (seen.has(clean)) continue;
      seen.add(clean);
      probes.push({
        relativePath: clean,
        fullUrl: origin + basePath + clean,
      });
    }
  }

  return probes;
}

// ——— 字典统计 ———
function getStats() {
  return {
    generic: GENERIC_DICTS.reduce((acc, f) => { acc[f] = loadDict(f).length; return acc; }, {}),
    frameworks: Object.entries(FRAMEWORK_DICTS).reduce((acc, [fw, files]) => {
      acc[fw] = files.reduce((sum, f) => sum + loadDict(f).length, 0);
      return acc;
    }, {}),
  };
}

// ——— 内置并发探测引擎 (v2: GET+POST双方法 + 返回包体大小) ———
// probeMethod: "GET" | "POST" | "ALL" (默认 "ALL" — GET+POST 双探)
// 核心价值: RuoYi等框架 GET 返回42B的"不支持GET请求", POST才出数据
// 通过 bodySize 对比一眼区分 42B(假) vs 51KB(真)

const FAKE_THRESHOLD = 250;  // bodySize < 250 且非空 → 大概率是错误页/假200

function classifyProbe(r) {
  if (r.error) {
    if (/TIMEOUT/i.test(r.error)) return "⏱ TIMEOUT";
    if (/ENOTFOUND|ECONNREFUSED|DNS|getaddrinfo/i.test(r.error)) return "🌐 DNS/CONNECT";
    return "❌ ERROR";
  }
  if (r.status >= 200 && r.status < 300) return "🟢 " + r.status;
  if (r.status >= 300 && r.status < 400) return "🟡 " + r.status;
  if (r.status === 401 || r.status === 403) return "🔴 " + r.status;
  if (r.status === 404) return "⚫ 404";
  if (r.status >= 500) return "🟠 " + r.status;
  return String(r.status);
}

// 判断哪个方法真正返回了有效数据
function verdictFromDual(getR, postR) {
  const gOk = getR && !getR.error && getR.status >= 200 && getR.status < 300 && getR.bodySize >= FAKE_THRESHOLD;
  const pOk = postR && !postR.error && postR.status >= 200 && postR.status < 300 && postR.bodySize >= FAKE_THRESHOLD;
  if (gOk && pOk) return "BOTH";
  if (!gOk && !pOk) {
    // 都401/403/404/假200
    if (getR && getR.status === 401 || postR && postR.status === 401) return "FORBIDDEN_401";
    if (getR && getR.status === 403 || postR && postR.status === 403) return "FORBIDDEN_403";
    if (getR && getR.status === 404 || postR && postR.status === 404) return "NOT_FOUND";
    if ((getR && getR.bodyType === "html_login") || (postR && postR.bodyType === "html_login")) return "LOGIN_REDIRECT";
    return "FAKE_200";  // 200但bodySize太小
  }
  if (!gOk && pOk) return "POST_ONLY";   // ★ RuoYi核心特征
  if (gOk && !pOk) return "GET_ONLY";
  return "BOTH";
}

// 格式化单次探测结果
function fmtResult(r, label) {
  if (!r) return null;
  if (r.error) return { error: r.error };
  return {
    status: r.status,
    bodySize: r.bodySize || 0,
    bodyType: r.bodyType || null,
    contentType: r.contentType || null,
    bodyPreview: (r.bodySize > 0) ? r.bodyPreview : undefined,  // 所有类型都展示，便于人工判断
  };
}

async function probeExec(fingerprints, baseUrl, cookie = "", { concurrency = 10, includeGeneric = false, probeMethod = "ALL" } = {}) {
  const extraHeaders = cookie ? { Cookie: cookie } : {};

  // 1. 生成探测列表
  let probes;
  if (includeGeneric) {
    probes = getProbeList(fingerprints, baseUrl);
  } else {
    const fwPaths = loadFrameworkDicts(fingerprints);
    const { origin, basePath } = extractBasePath(baseUrl);
    const seen = new Set();
    probes = [];
    for (const p of fwPaths) {
      const clean = p.replace(/^\/+/, "");
      if (seen.has(clean)) continue;
      seen.add(clean);
      probes.push({ relativePath: clean, fullUrl: origin + basePath + clean });
    }
  }

  if (probes.length === 0) return { probeCount: 0, methods: probeMethod, results: [], stats: {} };

  // 2. 并发探测
  /* eslint-disable no-case-declarations */
  let raw;
  if (probeMethod === "ALL") {
    // ★ GET + POST 双方法，每个URL并发发两个请求
    const tasks = probes.map(p => () => (async () => {
      const [getR, postR] = await Promise.all([
        methodProbe(p.fullUrl, "GET", extraHeaders),
        methodProbe(p.fullUrl, "POST", extraHeaders),
      ]);
      const verdict = verdictFromDual(getR, postR);
      return {
        ...p,
        verdict,
        verdictSummary: (() => {
          const gs = getR.bodySize || 0, ps = postR.bodySize || 0;
          if (verdict === "POST_ONLY") return `GET ${gs}B ❌ → POST ${ps}B ✅`;
          if (verdict === "GET_ONLY") return `GET ${gs}B ✅ → POST ${ps}B ❌`;
          if (verdict === "BOTH") return `GET ${gs}B + POST ${ps}B`;
          if (verdict === "FAKE_200") return `GET ${gs}B / POST ${ps}B (假200)`;
          return verdict;
        })(),
        get: fmtResult(getR),
        post: fmtResult(postR),
      };
    })());

    raw = await fetchAllWithConcurrency(tasks, concurrency);
  } else {
    // 单方法 GET 或 POST
    const tasks = probes.map(p => () => (async () => {
      const r = await methodProbe(p.fullUrl, probeMethod, extraHeaders);
      const cat = classifyProbe(r);
      const real = !r.error && r.status >= 200 && r.status < 300 && r.bodySize >= FAKE_THRESHOLD;
      return {
        ...p,
        status: r.status || null,
        category: cat,
        bodySize: r.bodySize || 0,
        bodyType: r.bodyType || null,
        contentType: r.contentType || null,
        bodyPreview: (r.bodySize > 0) ? r.bodyPreview : undefined,
        isReal: real || undefined,
        error: r.error || null,
      };
    })());

    raw = await fetchAllWithConcurrency(tasks, concurrency);
  }

  // 3. 分类统计
  const stats = {};
  if (probeMethod === "ALL") {
    // 按 verdict 统计
    for (const r of raw) {
      const v = r.verdict || "ERROR";
      stats[v] = (stats[v] || 0) + 1;
    }

    // 排序: POST_ONLY > BOTH > GET_ONLY > FAKE_200 > FORBIDDEN > NOT_FOUND
    const order = { "POST_ONLY": 0, "BOTH": 1, "GET_ONLY": 2, "FAKE_200": 3, "LOGIN_REDIRECT": 4, "FORBIDDEN_401": 5, "FORBIDDEN_403": 6, "NOT_FOUND": 7 };
    raw.sort((a, b) => (order[a.verdict] ?? 9) - (order[b.verdict] ?? 9));

    const postOnly = raw.filter(r => r.verdict === "POST_ONLY");
    const both = raw.filter(r => r.verdict === "BOTH");
    const fake200 = raw.filter(r => r.verdict === "FAKE_200");

    return {
      url: baseUrl,
      probesSent: probes.length,
      concurrency,
      methods: "GET+POST",
      includeGeneric,
      stats,
      summary: {
        postOnly: postOnly.length,
        both: both.length,
        getOnly: raw.filter(r => r.verdict === "GET_ONLY").length,
        fake200: fake200.length,
        forbidden: raw.filter(r => r.verdict?.startsWith("FORBIDDEN")).length,
        notFound: raw.filter(r => r.verdict === "NOT_FOUND").length,
      },
      postOnly,            // ★ 只有POST才出数据 — RuoYi核心发现
      both,                // GET和POST都可用
      fake200,             // 200但bodySize<250B — 假阳性
      forbidden: raw.filter(r => r.verdict?.startsWith("FORBIDDEN")),
      notFound: raw.filter(r => r.verdict === "NOT_FOUND"),
      all: raw,
    };
  } else {
    // 单方法统计
    for (const r of raw) {
      const cat = r.category || "ERROR";
      stats[cat] = (stats[cat] || 0) + 1;
    }

    const order = { "🟢 200": 0, "🟡 301": 1, "🟡 302": 2, "🔴 401": 3, "🔴 403": 4, "⚫ 404": 5, "🟠 500": 6 };
    raw.sort((a, b) => (order[a.category] ?? 9) - (order[b.category] ?? 9));

    const accessible = raw.filter(r => r.category?.startsWith("🟢"));
    const real = accessible.filter(r => r.isReal);
    const fake = accessible.filter(r => !r.isReal);

    return {
      url: baseUrl,
      probesSent: probes.length,
      concurrency,
      methods: probeMethod,
      includeGeneric,
      stats,
      totalAccessible: accessible.length,
      totalReal: real.length,       // bodySize >= 250B 的真实响应
      totalFake: fake.length,       // 200但bodySize<250B → 错误页/空壳
      real,
      fake,
      forbidden: raw.filter(r => r.category?.startsWith("🔴")),
      all: raw,
    };
  }
}

module.exports = {
  loadDict, loadFrameworkDicts, loadGenericDicts,
  extractBasePath, buildProbeUrl,
  getFrameworkEndpoints, getProbeList, getStats, probeExec,
  FRAMEWORK_DICTS, GENERIC_DICTS,
};
