// ===================================================================
// SnowEyes MCP 测试用例
// 验证: 扫描引擎 / 智能分析 / 注入提取 / 变量拼接 / Vue路由 /
//       指纹 / 字典 / 参数导出 / 历史对比
// 运行: node test/scanner.test.js
// ===================================================================
const { scan, generatePackets, extractInjectedContent, extractConcatPaths, extractVueRoutes } = require("../lib/scanner");
const { generatePathDict, extractParamNames } = require("../lib/dict");
const { classifyLevel, inferMethod, inferFeature, inferContentType, inferParams } = require("../lib/classify");

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log("  ✅ " + name); passed++; }
  catch (e) { console.log("  ❌ " + name + ": " + e.message); failed++; }
}

console.log("\n========== SnowEyes v0.6.1 测试 ==========\n");

// ====== 智能分析 ======
console.log("--- 智能分析 ---");
test("inferMethod POST (jsContext)", () => {
  const ctx = "axios.post('/api/user/resetPwd',data)";
  if (inferMethod("/api/user/resetPwd", ctx) !== "POST") throw new Error("Expected POST");
});
test("inferMethod GET (no context)", () => {
  if (inferMethod("/api/user/list", "") !== "GET") throw new Error("Expected GET");
});
test("classifyLevel A (auth)", () => {
  if (classifyLevel("/login") !== "A") throw new Error("Expected A");
});
test("classifyLevel B (download)", () => {
  if (classifyLevel("/api/export/download") !== "B") throw new Error("Expected B");
});
test("inferFeature 认证", () => {
  if (inferFeature("/api/login") !== "认证") throw new Error("Expected 认证");
});
test("inferFeature 导出", () => {
  if (inferFeature("/api/download/report") !== "导出") throw new Error("Expected 导出");
});
test("inferContentType json", () => {
  const ctx = "axios.post(url,data,{headers:{'Content-Type':'application/json'}})";
  if (inferContentType("/api", ctx) !== "application/json") throw new Error("Expected json");
});
test("inferParams extraction", () => {
  const ctx = "axios.post('/api',{username:'admin',password:'123456'})";
  const params = inferParams("/api", ctx);
  if (!params.includes("username=admin") || !params.includes("password=123456"))
    throw new Error("Expected params extracted, got: " + params);
});

// ====== 扫描引擎 ======
console.log("\n--- 扫描引擎 ---");
const testHtml = `
<html>
<head><script src="/js/jquery.min.js"></script></head>
<body>
  <script>
    axios.post('/system/user/resetPwd/',{oldPassword:'123',newPassword:'456'});
    var path='/system/user/'+userId+'/detail';
    document.getElementById('x').innerHTML='<option value=\"/sequenceserver/\">Server</option>';
    router.push('/dashboard');
  </script>
  <a href="/system/user/list">用户</a>
  <iframe src="https://sub.target.com/admin"></iframe>
  北京新豪世纪科技发展有限公司
</body>
</html>`;

const result = scan(testHtml, "https://target.com/index");

test("26板块非空", () => {
  if (Object.keys(result.sections).length < 5) throw new Error("板块太少: " + Object.keys(result.sections).join(","));
});
test("域名提取", () => {
  const d = result.sections["域名"];
  if (!d || !d.items.includes("sub.target.com")) throw new Error("域名未找到");
});
test("API智能分析带jsContext", () => {
  const apis = result.sections["API接口(绝对路径)"]?.items || [];
  const resetPwd = apis.find(a => a.path === "/system/user/resetPwd/");
  if (!resetPwd) throw new Error("resetPwd API未找到");
  if (resetPwd.method !== "POST") throw new Error("方法错误: " + resetPwd.method);
  if (resetPwd.level !== "A") throw new Error("等级错误: " + resetPwd.level);
  if (resetPwd.contextConfidence !== "high") throw new Error("上下文置信度应为high");
});
test("P1-9 innerHTML注入提取", () => {
  const inj = result.sections["动态注入内容"];
  if (!inj || inj.count < 1) throw new Error("未提取注入内容");
});
test("P1-10 变量拼接路径", () => {
  const concat = result.sections["变量拼接路径"];
  if (!concat || concat.count < 1) throw new Error("未提取变量拼接");
});
test("P2-12 Vue路由", () => {
  const vue = result.sections["Vue路由"];
  if (!vue || !vue.items.includes("/dashboard")) throw new Error("Vue路由未提取");
});
test("select2误判过滤（无chunk路径）", () => {
  const jsFiles = result.sections["JS文件"]?.items || [];
  const bad = jsFiles.filter(x => String(x).includes("7746"));
  if (bad.length > 0) throw new Error("select2 chunk未过滤: " + bad.join(","));
});
test("公司机构提取", () => {
  const companies = result.sections["公司机构"];
  if (!companies || !companies.items.some(c => c.includes("新豪世纪")))
    throw new Error("公司未提取");
});
test("iframe提取", () => {
  const iframes = result.sections["Iframe"];
  if (!iframes || !iframes.items[0].includes("sub.target.com"))
    throw new Error("iframe未提取");
});
test("highValue包含各类型", () => {
  const types = result.highValue.map(h => h.type);
  if (!types.includes("A")) throw new Error("缺少API总数");
  if (!types.includes("U")) throw new Error("缺少管理路由");
});

// ====== 路径字典 ======
console.log("\n--- 路径字典 ---");
test("generatePathDict非空", () => {
  const dict = generatePathDict(result);
  if (dict.length < 5) throw new Error("字典路径太少: " + dict.length);
});
test("generatePathDict去重", () => {
  const dict = generatePathDict(result);
  if (new Set(dict).size !== dict.length) throw new Error("字典有重复");
});

// ====== 参数导出 ======
console.log("\n--- 参数导出 ---");
test("extractParamNames提取query参数", () => {
  const html2 = '<script>var cfg={"pageSize":10,"pageNum":1};</script><a href="/api/list?pageSize=10&pageNum=1">test</a>';
  const r2 = scan(html2, "https://t.com/");
  const params = extractParamNames(r2, html2);
  if (params.length < 2) throw new Error("参数太少: " + params.join(","));
});

// ====== 数据包生成 ======
console.log("\n--- 数据包生成 ---");
test("generatePackets生成Raw/curl/Burp", () => {
  const apis = [{ path: "/api/test", method: "POST", level: "A", feature: "认证", contentType: "application/json", params: "key=value" }];
  const packets = generatePackets("https://target.com/index", apis, "JSESSIONID=abc");
  if (!packets[0].raw.includes("POST /api/test HTTP/1.1")) throw new Error("Raw格式错误");
  if (!packets[0].curl.includes("curl -X POST")) throw new Error("curl格式错误");
  if (!packets[0].burp.includes("POST https://target.com/api/test HTTP/1.1")) throw new Error("Burp格式错误");
});

// ====== 指纹 ======
console.log("\n--- 指纹 ---");
test("FINGERPRINT_BODY匹配jQuery", () => {
  const RULES = require("../lib/rules");
  const html = '<script src="/js/jquery.min.js"></script>';
  const fp = RULES.FINGERPRINT_BODY.filter(f => f.pattern.test(html)).map(f => f.name);
  if (!fp.includes("jQuery")) throw new Error("jQuery未匹配");
});

// ====== 结果 ======
console.log("\n========== 结果: " + passed + "通过, " + failed + "失败 ==========\n");
process.exit(failed > 0 ? 1 : 0);
