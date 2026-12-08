// ===================================================================
// SnowEyes 智能分析引擎 — 六维分析函数
// Local classification rules for the packaged browser collector.
// ===================================================================

const RULES = require("./rules");

// ——— 辅助 ———

/** 取路径尾部段（去掉 query、模板变量、尾部横线） */
function getLastSeg(path) {
  const s = path.split("?")[0].replace(/\$\{[^}]+\}/g, "").replace(/-+$/g, "");
  const a = s.split("/").filter(Boolean);
  return (a[a.length - 1] || "").toLowerCase();
}

// ——— 六大分析函数 ———

/** 1. 推断 HTTP 方法（优先 JS 上下文，降级路径名推测） */
function inferMethod(path, jsContext) {
  if (!jsContext) jsContext = "";
  // 最高置信度：JS 上下文中的 axios/method 声明
  if (/axios\.(?:post|put|patch)\s*\(|method\s*:\s*['\"](POST|PUT|DELETE|PATCH)['\"]/i.test(jsContext)) return "POST";
  if (/\.post\s*\(|data\s*:\s*\{/.test(jsContext) && !path.includes("/get")) return "POST";
  // 降级：根据路径末尾词猜测
  const seg = getLastSeg(path);
  if (/(?:add|save|insert|create|commit|submit|upload|delete|del|remove|revoke|reject|approve|pass|complete|assign|delegate|send|dispatch|publish|deploy|reset|bind|unbind|grant|cancel|close|destroy|lock|unlock|batch)/i.test(seg)) return "POST";
  if (/(?:update|modify|edit|change|alter|config|setting|profile)/i.test(seg)) return "PUT";
  if (path.includes("/audit") || path.includes("-audit")) return "POST";
  return "GET";
}

/** 2. ABCD 四级重要度分类 */
function classifyLevel(path) {
  // 基础设施/敏感路径 → B
  if (/(\/sequenceserver|\/swagger|\/api-docs|\/actuator|\/dev\/|\/v[12]\/|\/admin\/|\/manage\/|\/phpmyadmin|\/\.env|\/config\/|\/debug\/|\/backup\/|\/submit|\/get_sequence|\/searchdata)/i.test(path)) return "B";
  // 写操作 ∪ 鉴权操作 → A
  const writeOps = /audit/i.test(path) || /(?:add|save|insert|create|delete|del|remove|destroy|upload|commit|submit|register|signup)/i.test(path);
  const authOps = /(?:login|logout|token|auth|revoke|reject|approve|complete|assign|delegate|batch|send|publish|deploy|grant|cancel|close|lock|unlock|bind|unbind|password|pwd|reset|verify|code)/i.test(path);
  if (writeOps || authOps) return "A";
  // 导出/报表/配置 → B
  if (/(?:export|download|report|import|permissions|role|menu|change|update|modify|edit|config|setting)/i.test(path)) return "B";
  // 查询/列表 → C
  if (/(?:get|list|query|search|page|find|select|view|info|detail|context|history|diagram|count|stat|tree|notice|home|index|portal|article|nav|chat|unread)/i.test(path)) return "C";
  return "D";
}

/** 3. 12 类功能特征标注 */
function inferFeature(path) {
  const seg = getLastSeg(path);
  let feature;
  if (/(?:login|logout|token|auth|verify|code|register|signup|password|pwd)/i.test(path)) feature = "认证";
  else if (path.includes("/audit") || path.includes("-audit") || /(?:revoke|reject|approve|complete|qualify)/i.test(seg)) feature = "审批";
  else if (/(?:assign|delegate)/i.test(seg)) feature = "转办";
  else if (/(?:add|save|insert|create|commit|submit|new)/i.test(seg)) feature = "新增";
  else if (/(?:delete|del|remove|destroy|erase|clear)/i.test(seg)) feature = "删除";
  else if (/(?:update|modify|edit|change|alter)/i.test(seg)) feature = "更新";
  else if (/(?:export|download|output)/i.test(path)) feature = "导出";
  else if (/(?:upload|import)/i.test(path)) feature = "上传";
  else if (/(?:batch)/i.test(seg)) feature = "批量";
  else if (/(?:config|setting|role|permissions|menu)/i.test(seg)) feature = "配置";
  else if (/(?:send|publish|deploy|revoke|reject|approve|complete|dispatch|cancel|close|lock|unlock|grant|bind|unbind|reset)/i.test(seg)) feature = "操作";
  else if (/(?:get|list|query|search|find|page|select|view|info|detail|context|history|diagram|count|stat|tree|notice|home|index|portal|article|nav|chat|unread|websocket|iframe)/i.test(path)) feature = "查询";
  else feature = "-";
  // v0.6.8: 全局检测CSRF/动态Token依赖（对所有feature生效），避免AI重放误判
  if (/(?:csrf|xsrf|_token|authenticity_token|__RequestVerificationToken)/i.test(path)) feature += " [需Token]";
  return feature;
}

/** 4. 推断 Content-Type（从 JS 上下文） */
function inferContentType(path, jsContext) {
  // v0.6.6: jsContext为空时，根据路径后缀推断Content-Type
  if (!jsContext) {
    if (/\.json($|\?)/i.test(path)) return "application/json";
    if (/\.xml($|\?)/i.test(path)) return "application/xml";
    if (/\.form($|\?)/i.test(path)) return "multipart/form-data";
    return "application/x-www-form-urlencoded";
  }
  if (/JSON\.stringify|application\/json|headers\s*:\s*\{[^}]*Content-Type[^}]*json/i.test(jsContext))
    return "application/json";
  if (/FormData|multipart|form-data/i.test(jsContext))
    return "multipart/form-data";
  if (/application\/x-www-form-urlencoded/i.test(jsContext))
    return "application/x-www-form-urlencoded";
  // 降级：路径后缀
  if (/\.json($|\?)/i.test(path)) return "application/json";
  if (/\.xml($|\?)/i.test(path)) return "application/xml";
  return "application/x-www-form-urlencoded";
}

/** 5. 推断 POST 参数（从 JS 上下文提取 {key: value}） */
function inferParams(path, jsContext) {
  // v0.6.6: jsContext为空时从路径query string提取真实参数名
  if (!jsContext) {
    const qm = path.match(/[?&]([\w_]+)=/g);
    return qm ? qm.map(p => p.replace(/^[?&]/, "").replace("=", "") + "=1").join("&") : (path.includes("?") ? "key=value" : "");
  }
  const m = jsContext.match(/\{[^}]{1,200}\}/);
  if (!m) {
    const qm = path.match(/[?&]([\w_]+)=/g);
    return qm ? qm.map(p => p.replace(/^[?&]/, "").replace("=", "") + "=1").join("&") : (path.includes("?") ? "key=value" : "");
  }
  const obj = m[0];
  const kv = [];
  const re = /["']?(\w+)["']?\s*:\s*(?:["']([^"']*)["']|(\d+(?:\.\d+)?)|(true|false|null)|([\w.]+))/g;
  let mm;
  while ((mm = re.exec(obj)) !== null) {
    const k = mm[1];
    if (/^(?:method|url|headers|data|params|body|config|options|_|type|async|cache|timeout|responseType)$/i.test(k)) continue;
    if (mm[2] !== undefined) kv.push(k + "=" + mm[2]);
    else if (mm[3] !== undefined) kv.push(k + "=" + mm[3]);
    else if (mm[4] !== undefined) kv.push(k + "=" + mm[4]);
    else kv.push(k + "=1");
  }
  const r = kv.join("&");
  if (!r && path.includes("?")) return "key=value";
  return r;
}

/** 6. 判断是否第三方 JS 库 */
function isThirdPartyLib(url) {
  const normalized = url.replace(/^\.\//, "").replace(/\/\d{1,10}(?=\.(?:js|css))/i, "");
  return RULES.THIRD_PARTY_JS.test(normalized) ||
    /\/(?:ajax\/libs|cdn|plugins|lib|node_modules)\//i.test(url);
}

/** 等级排序权重 */
function levelWeight(level) { return { A: 0, B: 1, C: 2, D: 3 }[level] || 4; }

// 特征标签排序权重 — 按渗透测试优先级: 认证入口 → 写CRUD → 数据交互 → 读
const FEATURE_ORDER = [
  "认证",                                       // 入口，auth绕过最高危
  "新增", "更新", "删除",                        // C-U-D 写操作
  "上传", "导出",                                // 数据进出（文件上传RCE、数据泄露）
  "批量",                                        // 批量放大
  "审批", "转办",                                // 工作流
  "配置", "操作",                                // 通用
  "查询",                                        // 读操作，风险最低
];
function featureWeight(feature) {
  const idx = FEATURE_ORDER.indexOf(feature);
  return idx >= 0 ? idx : FEATURE_ORDER.length;
}

module.exports = {
  getLastSeg,
  inferMethod,
  classifyLevel,
  inferFeature,
  inferContentType,
  inferParams,
  isThirdPartyLib,
  levelWeight,
  featureWeight,
  FEATURE_ORDER,
};
