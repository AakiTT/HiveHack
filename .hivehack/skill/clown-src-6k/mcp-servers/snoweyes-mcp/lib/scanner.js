// ===================================================================
// SnowEyes 核心扫描引擎
// 正则提取 → 智能分析 → 结构化输出（23板块 + highValue + authHints + packets）
// P1-9: innerHTML/option value 注入内容二次提取
// P1-10: 变量拼接路径还原
// P2-12: Vue Router 路由提取
// ===================================================================
const RULES = require("./rules");
const {
  inferMethod, classifyLevel, inferFeature,
  inferContentType, inferParams, isThirdPartyLib, levelWeight, featureWeight
} = require("./classify");
const { extractBasePath } = require("./frameworks");

// ——— 辅助 ———
function extractSet(content, regex, limit = 200) {
  const matches = content.matchAll(regex);
  return [...new Set(Array.from(matches, m => m[0]))].slice(0, limit);
}

// ——— P1-9: 从 innerHTML / option value / insertAdjacentHTML 中提取 URL/路径 ———
function extractInjectedContent(htmlContent) {
  const fragments = [];

  // innerHTML = '...'
  for (const m of htmlContent.matchAll(RULES.INNER_HTML)) {
    fragments.push(m[2]);  // capture group 2 = content (1 = quote char)
  }
  // insertAdjacentHTML('beforeend', '...')
  for (const m of htmlContent.matchAll(RULES.INSERT_ADJACENT)) {
    fragments.push(m[3]);  // capture group 3 = content (1=pos quote, 2=html quote)
  }
  // <option value="...">
  for (const m of htmlContent.matchAll(RULES.OPTION_VALUE)) {
    fragments.push(m[2]);  // capture group 2 = content (1 = quote char)
  }

  if (fragments.length === 0) return [];

  // 从注入片段中二次提取 API/URL
  const combined = fragments.join("\n");
  const extracted = [];
  const seen = new Set();

  // API 正则
  for (const m of combined.matchAll(RULES.API.pattern)) {
    try {
      const r = RULES.API.filter(m[0]);
      if (!r) continue;
      if (seen.has(r.path)) continue;
      seen.add(r.path);
      extracted.push(r.path);
    } catch (e) {}
  }
  // URL 正则
  for (const m of combined.matchAll(RULES.URL)) {
    if (!seen.has(m[0])) { seen.add(m[0]); extracted.push(m[0]); }
  }
  // 公司名
  for (const m of combined.matchAll(RULES.COMPANY)) {
    if (!seen.has(m[0])) { seen.add(m[0]); extracted.push(m[0]); }
  }

  return extracted;
}

// ——— P1-10: 变量拼接路径还原 ———
function extractConcatPaths(htmlContent) {
  const results = [];
  const seen = new Set();

  for (const m of htmlContent.matchAll(RULES.CONCAT_PATH)) {
    const basePath = m[1];      // '/system/user/'
    const varPart = m[2];       // 'id' or 'id + ".do"'
    // 简化还原：路径 + {var}
    const reconstructed = basePath + "{" + varPart.replace(/\s*\+\s*/g, "+").replace(/['"]/g, "") + "}";
    if (!seen.has(reconstructed) && reconstructed.length < 200) {
      seen.add(reconstructed);
      results.push(reconstructed);
    }
  }
  return results;
}

// ——— P2-12: Vue Router 路由提取（从JS源码） ———
function extractVueRoutes(jsContent) {
  const routes = new Set();

  // router.push / router.replace
  for (const m of jsContent.matchAll(RULES.VUE_ROUTER.ROUTER_PUSH)) {
    routes.add(m[1]);
  }

  // 路由定义: path: 'xxx' 或 name: 'xxx'
  for (const m of jsContent.matchAll(RULES.VUE_ROUTER.ROUTE_DEF)) {
    const val = m[1];
    if (val.startsWith("/") || val.includes("/")) routes.add(val);
  }

  // v0.6.6: 嵌套路由 routes: [...] 数组中的子路由定义
  for (const m of jsContent.matchAll(RULES.VUE_ROUTER.ROUTES_ARRAY)) {
    const nested = m[1];
    for (const rm of nested.matchAll(RULES.VUE_ROUTER.ROUTE_DEF)) {
      const val = rm[1];
      if (val.startsWith("/") || val.includes("/")) routes.add(val);
    }
  }

  // 组件异步导入: component: () => import('@/views/user/index.vue')
  for (const m of jsContent.matchAll(RULES.VUE_ROUTER.COMPONENT_IMPORT)) {
    const val = m[1];
    if (val.startsWith("@/views") || val.startsWith("./views")) routes.add(val);
  }

  // v0.6.8: 过滤无信息量的默认路由
  const VUE_DEFAULT_ROUTES = new Set(["/", "/404", "/login", "/401", "/403", "/index", "/home", "/error", "/redirect", "*"]);
  const VUE_ROUTE_BLACKLIST = /^\/(?:login|logout|404|401|403|error|redirect|home|index|welcome|empty|redirect)(?:\?|$|\/)/i;

  return [...routes].filter(r => r.length > 2 && r.length < 150)
    .filter(r => !VUE_DEFAULT_ROUTES.has(r) && !VUE_ROUTE_BLACKLIST.test(r))
    .slice(0, 100);
}

// ——— 主扫描函数 ———
function scan(content, baseUrl = "") {
  const seen = new Set();

  // === API 提取 ===
  const rawApis = { absolute: [], relative: [], modules: [], images: [], js: [], vue: [], docs: [] };
  for (const m of content.matchAll(RULES.API.pattern)) {
    try {
      const r = RULES.API.filter(m[0]);
      if (!r) continue;
      if (seen.has(r.type + ":" + r.path)) continue;
      seen.add(r.type + ":" + r.path);
      const cat = r.type === "absolute_api" ? "absolute" : r.type === "image" ? "images" : r.type === "js" ? "js" : r.type === "vue" ? "vue" : r.type === "doc" ? "docs" : r.type === "module" ? "modules" : "relative";
      if ((cat === "js" || cat === "modules") && /\/\d{1,10}(?:\.(?:js|css)|$)/i.test(r.path)) continue;
      if (cat === "modules" && /^(?:select2|swiper|slick|fancybox|magnific-popup|datepicker|wdatepicker|laydate|summernote|codemirror)[\/.-]?\d*/i.test(r.path.replace(/^\.\//, ""))) continue;
      if (rawApis[cat]) rawApis[cat].push(r.path);
    } catch (e) {}
  }

  // JS 文件 vs JS 库分离
  const allJsFiles = [...rawApis.js].filter(js =>
    !/\/\d{1,10}\.(?:js|css)(?:\?|$)/i.test(js) && !/\\u[0-9A-Fa-f]{4}/.test(js)
  );
  const jsFiles = [], thirdPartyLibs = [];
  for (const js of allJsFiles) {
    (isThirdPartyLib(js) ? thirdPartyLibs : jsFiles).push(js);
  }

  // === P1-9: 注入内容二次提取 ===
  const injectedContent = extractInjectedContent(content);

  // === P1-10: 变量拼接路径 ===
  const concatPaths = extractConcatPaths(content);

  // === P2-12: Vue Router 路由 ===
  const vueRoutes = extractVueRoutes(content);

  // === 基础数据 ===
  const domains = extractSet(content, RULES.DOMAIN, 100);
  const ips = extractSet(content, RULES.IP, 100);
  const phones = extractSet(content, RULES.PHONE, 100);
  const emails = extractSet(content, RULES.EMAIL, 100);
  const idcards = extractSet(content, RULES.IDCARD, 100);
  const jwts = extractSet(content, RULES.JWT, 50);
  const allUrls = extractSet(content, RULES.URL, 200);
  const cookies = extractSet(content, RULES.COOKIE, 50);
  const companies = extractSet(content, RULES.COMPANY, 50);
  const githubUrls = extractSet(content, RULES.GITHUB, 30);
  const windowsPaths = extractSet(content, RULES.WINDOWS_PATH, 50);

  // iframe
  const iframeMatches = [...content.matchAll(RULES.IFRAME)];
  const iframes = [...new Set(iframeMatches.map(m => m[1]))].slice(0, 50);

  // HTML href 路由
  const routeMatches = [...content.matchAll(RULES.ROUTE)];
  const routes = [...new Set(routeMatches.map(m => m[1]))]
    .filter(r => !/\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map|less|scss)($|\?)/.test(r) && !/\/ajax\/libs|\/cdn\//.test(r) && r.length > 2)
    .slice(0, 100);

  // 凭证
  let credentials = [];
  for (const re of RULES.CREDENTIALS) {
    credentials.push(...[...new Set(Array.from(content.matchAll(re)).map(m => m[0]))].slice(0, 30));
  }
  credentials = [...new Set(credentials)].slice(0, 50);

  // ID 密钥
  const idKeys = [];
  for (const { name, pattern } of RULES.ID_KEY) {
    const matches = [...new Set(Array.from(content.matchAll(pattern)).map(m => m[0]))];
    if (matches.length > 0) idKeys.push({ platform: name, keys: matches.slice(0, 5) });
  }

  // 指纹 (body)
  const fingerprints = RULES.FINGERPRINT_BODY.filter(f => f.pattern.test(content)).map(f => f.name);

  // === JS 上下文提取 ===
  function extractContext(path) {
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escaped, "g");
    re.lastIndex = 0;
    const match = re.exec(content);
    if (match) {
      const start = Math.max(0, match.index - 200);
      const end = Math.min(content.length, match.index + path.length + 200);
      return content.slice(start, end).replace(/\s+/g, " ").trim();
    }
    return "";
  }

  function annotateApi(path) {
    const ctx = extractContext(path);
    return {
      path,
      method: inferMethod(path, ctx),
      level: classifyLevel(path),
      feature: inferFeature(path),
      contentType: inferContentType(path, ctx),
      params: inferParams(path, ctx),
      contextConfidence: ctx ? "high" : "low",
      jsContext: ctx || undefined
    };
  }

  const absoluteApisAnnotated = rawApis.absolute.map(annotateApi)
    .sort((a, b) => levelWeight(a.level) - levelWeight(b.level)
                || featureWeight(a.feature) - featureWeight(b.feature)
                || a.path.localeCompare(b.path));
  const relativeApisAnnotated = rawApis.relative.map(annotateApi)
    .sort((a, b) => levelWeight(a.level) - levelWeight(b.level)
                || featureWeight(a.feature) - featureWeight(b.feature)
                || a.path.localeCompare(b.path));

  // === 高价值发现 ===
  function buildHighValue() {
    const items = [];
    const realKeys = idKeys.filter(x => /AKIA|LTAI|AKID|ghp_|gho_|ghu_|ghr_|github_pat_/.test((x.keys || []).join("")));
    if (realKeys.length > 0) {
      items.push({ type: "Y", label: "云密钥/Token", count: realKeys.reduce((s, x) => s + x.keys.length, 0), detail: realKeys.flatMap(x => x.keys).slice(0, 3).map(k => k.slice(0, 40)).join(" | "), level: "high" });
    }
    const hasPwd = credentials.filter(x => /pass|pwd|admin|root/i.test(x));
    if (hasPwd.length > 0) {
      items.push({ type: "P", label: "硬编码凭证", count: hasPwd.length, detail: hasPwd.slice(0, 3).map(x => x.slice(0, 50)).join(" | "), level: "high" });
    }
    const allPaths = rawApis.absolute.concat(rawApis.relative);
    const sensitive = allPaths.filter(p => /(\/admin\/|\/actuator|\/swagger|\/api-docs|\/debug|\/test\/|\/backup|\/config\/|\/\.env|\/phpinfo|\/server-info|\/manager\/html)/i.test(p));
    if (sensitive.length > 0) {
      items.push({ type: "T", label: "敏感路径", count: sensitive.length, detail: sensitive.slice(0, 5).join(" | "), level: "medium" });
    }
    const adminRoutes = allPaths.filter(p => /(\/admin|\/manage|\/system\/user|\/sys\/user)/.test(p) && !/audit/.test(p));
    if (adminRoutes.length > 0) {
      items.push({ type: "U", label: "管理后台路由", count: adminRoutes.length, detail: adminRoutes.slice(0, 5).join(" | "), level: "medium" });
    }
    const pii = [];
    if (phones.length > 0) pii.push("📱=" + phones.length);
    if (emails.length > 0) pii.push("📧=" + emails.length);
    if (idcards.length > 0) pii.push("🪪=" + idcards.length);
    if (pii.length > 0) items.push({ type: "L", label: "个人信息泄露", count: pii.join("+"), level: "high" });
    if (githubUrls.length > 0) items.push({ type: "G", label: "GitHub链接", count: githubUrls.length, level: "info" });
    // P1-9: 注入内容发现
    if (injectedContent.length > 0) {
      items.push({ type: "I", label: "动态注入内容", count: injectedContent.length, detail: injectedContent.slice(0, 3).join(" | "), level: "medium" });
    }
    // P1-10: 变量拼接路径
    if (concatPaths.length > 0) {
      items.push({ type: "C", label: "变量拼接路径", count: concatPaths.length, detail: concatPaths.slice(0, 3).join(" | "), level: "info" });
    }
    // P2-12: Vue 路由
    if (vueRoutes.length > 0) {
      items.push({ type: "V", label: "Vue路由", count: vueRoutes.length, detail: vueRoutes.slice(0, 5).join(" | "), level: "info" });
    }
    const totalApis = rawApis.absolute.length + rawApis.relative.length;
    if (totalApis > 0) {
      items.push({ type: "A", label: "API接口总数", count: totalApis, detail: "绝对" + rawApis.absolute.length + " | 相对" + rawApis.relative.length, level: "info" });
    }
    return items;
  }

  // === 鉴权线索 ===
  function buildAuthHints() {
    const hints = [];
    const authCookieKeys = cookies.map(x => x.split("=")[0]).filter(x => /token|auth|session|jwt|bearer|xsrf|csrf/i.test(x));
    if (authCookieKeys.length > 0) hints.push("鉴权Cookie: " + authCookieKeys.join(", "));
    const allApiPaths = rawApis.absolute.concat(rawApis.relative);
    const roleApis = allApiPaths.filter(a => /role|perm|auth/i.test(a));
    if (roleApis.length > 0) hints.push("权限接口: " + roleApis.slice(0, 5).join(" | "));
    const authRoutes = routes.filter(r => /login|admin|manage|system/i.test(r) && !/audit/i.test(r));
    if (authRoutes.length > 0) hints.push("鉴权路由: " + authRoutes.slice(0, 5).join(" | "));
    return hints;
  }

  // === 组装 23 分类板块 ===
  const sections = {};
  const addSection = (key, title, items) => {
    if (items && items.length > 0) sections[title] = { count: items.length, items };
  };
  addSection("domain", "域名", domains);
  addSection("route", "页面路由", routes);
  addSection("absoluteApi", "API接口(绝对路径)", absoluteApisAnnotated);
  addSection("relativeApi", "API接口(相对路径)", relativeApisAnnotated);
  addSection("module", "模块路径", rawApis.modules);
  addSection("doc", "文档文件", rawApis.docs);
  addSection("credential", "用户名密码", credentials);
  addSection("cookie", "Cookie", cookies);
  addSection("idKey", "ID密钥", idKeys.map(x => x.platform + ": " + x.keys.join(", ")));
  addSection("phone", "手机号码", phones);
  addSection("email", "邮箱", emails);
  addSection("idcard", "身份证号", idcards);
  addSection("ip", "IP地址", ips);
  addSection("company", "公司机构", companies);
  addSection("jwt", "JWT Token", jwts);
  addSection("windowsPath", "Windows路径", windowsPaths);
  addSection("iframe", "Iframe", iframes);
  addSection("image", "音频图片", rawApis.images);
  addSection("github", "GitHub链接", githubUrls);
  addSection("vue", "Vue文件", rawApis.vue);
  addSection("js", "JS文件", jsFiles);
  addSection("thirdParty", "JS库", thirdPartyLibs);
  addSection("url", "URL", allUrls);
  // P1-9: 注入内容板块
  addSection("injected", "动态注入内容", injectedContent);
  // P1-10: 变量拼接路径板块
  addSection("concat", "变量拼接路径", concatPaths);
  // P2-12: Vue路由板块
  addSection("vueRoute", "Vue路由", vueRoutes);

  const summary = {
    totalApis: rawApis.absolute.length + rawApis.relative.length,
    absoluteApis: rawApis.absolute.length, relativeApis: rawApis.relative.length,
    domains: domains.length, ips: ips.length, phones: phones.length,
    emails: emails.length, idcards: idcards.length, credentials: credentials.length,
    idKeys: idKeys.length, companies: companies.length, githubUrls: githubUrls.length,
    iframes: iframes.length, jsFiles: jsFiles.length, thirdPartyLibs: thirdPartyLibs.length,
    fingerprints: fingerprints.length,
    injectedContent: injectedContent.length, concatPaths: concatPaths.length,
    vueRoutes: vueRoutes.length,
  };

  return {
    sections, summary, fingerprints,
    highValue: buildHighValue(),
    authHints: buildAuthHints(),
  };
}

// ===================================================================
// 数据包生成
// ===================================================================
function generatePackets(baseUrl, apis, cookie = "") {
  let hostname = "", origin = "", basePath = "/";
  try {
    const u = new URL(baseUrl);
    hostname = u.hostname + (u.port ? ":" + u.port : "");
    origin = u.protocol + "//" + u.hostname + (u.port ? ":" + u.port : "");
    const bp = extractBasePath(baseUrl);
    basePath = bp.basePath;  // 提取项目前缀，如 /myapp2022/
  } catch (e) {}

  return apis.map(api => {
    const method = api.method || "GET";
    const rawPath = api.path;
    // v0.6.4: 拼接basePath，修复非根路径部署时packet URL缺失项目前缀
    // （probe工具一直正确，但scan的generatePackets之前漏掉此逻辑）
    const cleanPath = rawPath.replace(/^\/+/, "");
    // v0.6.5: 绝对路径已含basePath则跳过拼接，避免双重前缀
    const fullPath = rawPath.startsWith(basePath) ? rawPath : (basePath + cleanPath);
    const isPost = method === "POST" || method === "PUT" || method === "DELETE" || method === "PATCH";
    const ct = api.contentType || "application/x-www-form-urlencoded";
    const body = (isPost && api.params) ? api.params : (isPost ? "key=value" : "");
    const ln = "\n", rn = "\r\n";

    const ctHeader = isPost ? "Content-Type: " + ct + ln : "";
    const contentLengthHdr = isPost ? "Content-Length: " + body.length + ln : "";

    const hdr = "Host: " + hostname + ln +
      "Cookie: " + cookie + ln +
      "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" + ln +
      ctHeader + contentLengthHdr;

    const raw = method + " " + fullPath + " HTTP/1.1" + ln + hdr + (isPost ? ln : "") + body;
    const curl = "curl -X " + method + " '" + origin + fullPath + "' -H 'Host: " + hostname + "' -H 'Cookie: " + cookie + "'" + (isPost && ct ? " -H 'Content-Type: " + ct + "'" : "") + (isPost && body ? " -d '" + body + "'" : "");
    const burp = method + " " + origin + fullPath + " HTTP/1.1" + rn + hdr.replace(/\n/g, rn) + (isPost ? rn : "") + body;

    return { path: fullPath, method, level: api.level, feature: api.feature, contentType: ct, params: body || undefined, raw, curl, burp };
  });
}

module.exports = { scan, generatePackets, extractInjectedContent, extractConcatPaths, extractVueRoutes };
