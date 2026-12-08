// ===================================================================
// SnowEyes 字典引擎 — 路径字典 + 参数名导出
// ===================================================================

/** 笛卡尔积生成路径字典（绝对目录 × 相对路径 → 规范化 → 去重排序） */
function generatePathDict(scanResult, baseUrl) {
  const data = scanResult.sections;
  const absApis = (data["API接口(绝对路径)"]?.items || []).map(a => typeof a === "string" ? a : a.path);
  const relApis = (data["API接口(相对路径)"]?.items || []).map(a => typeof a === "string" ? a : a.path);
  const modPaths = (data["模块路径"]?.items || []);
  const jsFiles = (data["JS文件"]?.items || []);

  // 绝对目录
  const dirs = new Set();
  for (const api of absApis) {
    // v0.6.6: 无扩展名单段路径（如/api）也作为潜在目录前缀加入
    if (!api.includes("/", 1) && !/\.[a-z]{2,5}($|\?)/i.test(api) && api.length > 1) {
      dirs.add(api + "/");
    }
    let d = api.replace(/\/[^\/]*$/, "/");
    if (d.length > 0) dirs.add(d);
    while (d.length > 1) {
      d = d.replace(/\/[^\/]*\/$/, "/");
      if (d.length > 0) dirs.add(d);
    }
  }
  for (const js of jsFiles) {
    // v0.6.6: 相对路径用 baseUrl 拼接后解析，避免 new URL() 抛异常
    try { const u = baseUrl ? new URL(js, baseUrl) : new URL(js); dirs.add(u.pathname.replace(/\/[^\/]*$/, "/")); } catch (e) {}
  }
  if (dirs.size === 0) dirs.add("/");

  // 相对路径
  const rels = new Set();
  for (const m of modPaths) {
    const c = m.replace(/^\.\.?\//, "").replace(/\.js$/, "");
    const parts = c.split("/").filter(Boolean);
    if (parts.length > 0) rels.add(parts.join("/"));
  }
  for (const r of relApis) { const c = r.replace(/^\.\.?\//, ""); if (c) rels.add(c); }
  if (rels.size === 0) rels.add("api");

  // 笛卡尔积
  const results = new Set();
  for (const d of dirs) {
    for (const r of rels) {
      let path = d + r;
      while (path.includes("/./")) path = path.replace("/./", "/");
      let safety = 0;
      while (path.includes("/../") && safety++ < 10) path = path.replace(/\/[^\/]+\/\.\.\//, "/");
      path = path.replace(/\/+/g, "/");
      if (!/\.(?:js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map|less|scss)(?:[?#]|$)/i.test(path)) {
        if (!path.startsWith("/")) path = "/" + path;
        if (path.length > 2 && path.length < 200) results.add(path);
      }
    }
  }
  return Array.from(results).sort((a, b) => a.length - b.length || a.localeCompare(b));
}

/** 从扫描结果 + HTML 内容中导出参数名 */
function extractParamNames(scanResult, htmlContent) {
  const names = new Set();

  const allApis = [
    ...(scanResult.sections["API接口(绝对路径)"]?.items || []),
    ...(scanResult.sections["API接口(相对路径)"]?.items || []),
  ];
  for (const api of allApis) {
    const path = typeof api === "string" ? api : api.path;
    const m = path.match(/[?&]([\w_]+)=/g);
    if (m) m.forEach(p => names.add(p.replace(/^[?&]/, "").replace(/=.*$/, "")));
  }

  const scriptRegex = /<script[^>]*>([\s\S]*?)<\/script>/gi;
  let sm;
  while ((sm = scriptRegex.exec(htmlContent)) !== null) {
    const scriptContent = sm[1];
    const kvRegex = /["'](\w{2,30})["']\s*:/g;
    let km;
    while ((km = kvRegex.exec(scriptContent)) !== null) {
      const k = km[1];
      if (/^(?:var|let|const|function|return|if|else|for|while|do|switch|case|break|continue|new|typeof|instanceof|this|true|false|null|undefined|import|export|default|class|extends|super|try|catch|finally|throw|async|await|yield|static|get|set|delete|void|in|of|from|as)$/i.test(k)) continue;
      names.add(k);
    }
  }
  return Array.from(names).sort();
}

module.exports = { generatePathDict, extractParamNames };
