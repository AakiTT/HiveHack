// ===================================================================
// SnowEyes 规则引擎 — 全量正则 + 过滤逻辑
// Local rule set derived from the packaged content scanner configuration.
// ===================================================================

const RULES = {
  // ——— API 提取（主正则 + filter）———
  API: {
    pattern: /['"`](?:\/|\.\.\/|\.\/)[^\/\>\< \)\(\}\,\'\"\\](?:[^\^\>\< \)\(\,\'\"\\])*?['"`]|['"`][a-zA_Z0-9]+(?<!text|application)\/(?:[^\^\>\< \)\(\{\}\,\'\"\\])*?["'`]/g,
    filter: (m) => {
      m = m.slice(1, -1);
      if (/\.(ttf|eot|woff|woff2|otf|css)(\?|$)/i.test(m)) return null;
      if (/\.(jpg|jpeg|png|gif|bmp|webp|svg|ico|mp3|mp4|m4a|wav|swf)(\?|$)/i.test(m)) return { type: "image", path: m };
      if (/\.(js|jsx|ts|tsx|less)(\?|$)/i.test(m)) return { type: "js", path: m };
      if (/\.(pdf|doc|docx|xls|xlsx|ppt|zip|rar|txt|csv)(\?|$)/i.test(m)) return { type: "doc", path: m };
      if (/\.vue(\?|$)/i.test(m)) return { type: "vue", path: m };
      if (m.startsWith("/")) return { type: "absolute_api", path: m };
      if (m.startsWith("./")) return { type: "module", path: m };
      if (/^(audio|blots|core|ace|icon|css|formats|image|js|modules|text|themes|ui|video|static|attributors|application)/.test(m)) return null;
      if (m.length <= 4) return null;
      if (/^(true|false|yes|no|on|off|up|in|out)\//i.test(m)) return null;
      // 过滤 webpack chunk 路径（select2/7746.js）
      if (/\/\d{1,10}\.(?:js|css)(?:\?|$)/i.test(m)) return null;
      // 过滤已知第三方模块懒加载内部路径
      if (/^(?:select2|swiper|slick|fancybox|magnific-popup|datepicker|wdatepicker|laydate|summernote|codemirror|bootstrap)[\/.-]?\d*/i.test(m.replace(/^\.\//, ""))) return null;
      // 过滤 Unicode 转义序列（\uXXXX）
      if (/\\u[0-9A-Fa-f]{4}/.test(m)) return null;
      return { type: "api", path: m };
    }
  },

  // ——— 基础正则 ———
  DOMAIN: /\b(?:(?!this)[a-z0-9%-]+\.)*?[a-z0-9%-]{2,}\.(?:wang|club|xyz|vip|top|beer|work|ren|technology|fashion|luxe|yoga|red|love|online|ltd|chat|group|pub|run|city|live|kim|pet|space|site|tech|host|fun|store|pink|ski|design|ink|wiki|video|email|company|plus|center|cool|fund|gold|guru|life|team|today|world|zone|social|bio|black|blue|green|lotto|organic|poker|promo|vote|archi|voto|fit|cn|website|press|icu|art|law|shop|band|media|cab|cash|cafe|games|link|fan|net|cc|com|fans|cloud|info|pro|mobi|asia|studio|biz|vin|news|fyi|tax|tv|market|shopping|mba|sale|co|org)(?::\d{1,5})?(?![a-zA-Z0-9._=>\(\);!}-])\b/g,
  IP: /(?<!\.|\d)(?:(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)(?::\d{1,5})?(?!\.|[0-9])/g,
  PHONE: /(?<!\d|\.)(?:13[0-9]|14[01456879]|15[0-35-9]|16[2567]|17[0-8]|18[0-9]|19[0-35-9]|198|199)\d{8}(?!\d)/g,
  EMAIL: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+(?!\.png)\.[a-zA-Z]{2,}(?:\.[a-zA-Z]{2,})?/g,
  IDCARD: /(?:\d{6}(?:19|20)(?:0\d|10|11|12)(?:[0-2]\d|30|31)\d{3}$)|(?:\d{6}(?:18|19|20)\d{2}(?:0[1-9]|10|11|12)(?:[0-2]\d|30|31)\d{3}(?:\d|X|x))(?!\d)/g,
  JWT: /["'](?:ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9._-]{10,}|ey[A-Za-z0-9_\/+-]{10,}\.[A-Za-z0-9._\/+-]{10,})["']/g,
  URL: /(?:https?|wss?|ftp):\/\/(?:(?:[\w-]+\.)+[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3})(?::\d{2,5})?(?:\/[^\s\>\)\}\<'"]*)?/gi,
  COOKIE: /\b\w*(?:token|PHPSESSID|JSESSIONID)\s*[:=]\s*["']?(?!localStorage)(?:[a-zA-Z0-9-._]{4,})["']?/ig,

  // ——— 内容注入提取（P1-9: innerHTML / insertAdjacentHTML / option value）———
  INNER_HTML: /innerHTML\s*=\s*('|"|`)([\s\S]{3,2000}?)\1/gi,
  INSERT_ADJACENT: /insertAdjacentHTML\s*\(\s*(['"`])[^'"`]*\1\s*,\s*(['"`])([\s\S]{3,2000}?)\2\s*\)/gi,
  OPTION_VALUE: /<option\s[^>]*?\bvalue\s*=\s*('|")([^'"]{3,200})\1/gi,

  // ——— 变量拼接路径还原（P1-10）———
  CONCAT_PATH: /'(\/[^'*]{3,})'\s*\+\s*(\w+(?:\s*\+\s*'[^']*')*)/g,

  // ——— content.js 补充 ———
  COMPANY: /(?:[一-龥\（\）]{4,15}[^的](?:公司|中心)|[一-龥\（\）]{2,10}[^的](?:软件)|[一-龥]{2,15}(?:科技|集团))(?!法|点|与|查)/g,
  GITHUB: /(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+/gi,
  WINDOWS_PATH: /(?:c|d|e|f|g):(?:\\[\w一-龥_@.-]+)+/gi,
  IFRAME: /<iframe[^>]*src=["']([^"']+)["'][^>]*>/gi,
  ROUTE: /href=["']((?:\/[^"'\s?#]+)+)["']/gi,

  CREDENTIALS: [
    /['"]\w*(?:pwd|pass|user|member|account|password|passwd|admin|root|system)[_-]?(?:id|name)?[0-9]*["']\s*[:=]\s*(?:['"][^\,\s\"\(]*["'])/gi,
    /\w*(?:pwd|pass|user|member|account|password|passwd|admin|root|system)[_-]?(?:id|name)?[0-9]*\s*[:=]\s*(?:['"][^\,\s\"\(]*["'])/gi,
  ],
  ID_KEY: [
    { name: "AWS",              pattern: /AKIA[0-9A-Z]{16}/g },
    { name: "阿里云",           pattern: /LTAI[A-Za-z\d]{12,30}/g },
    { name: "Google",           pattern: /AIza[0-9A-Za-z_\-]{35}/g },
    { name: "腾讯云",           pattern: /AKID[A-Za-z\d]{13,40}/g },
    { name: "GitHub Token",     pattern: /(?:ghp|gho|ghu|ghs|ghr|github_pat)_[a-zA-Z0-9_]{36,255}/g },
    { name: "微信",             pattern: /wx[a-z0-9]{15,18}/g },
    { name: "企业微信",         pattern: /ww[a-z0-9]{15,18}/g },
    { name: "京东云",           pattern: /JDC_[0-9A-Z]{25,40}/g },
    { name: "GitLab",           pattern: /glpat-[a-zA-Z0-9\-=_]{20,22}/g },
    { name: "Apple开发者",      pattern: /APID[a-zA-Z0-9]{32,42}/g },
  ],

  // ——— Body 级指纹 ———
  FINGERPRINT_BODY: [
    { name: "Webpack",    pattern: /webpackJsonp|__webpack_require__|webpack-dev-server/i },
    { name: "Vue",        pattern: /vue(?:\.js|\.min\.js|\.runtime)/i },
    { name: "React",      pattern: /react(?:\.dom)?\.production\.min\.js/i },
    { name: "jQuery",     pattern: /jquery[.-]?\d*\.?\d*\.?\d*(?:\.min)?\.js/i },
    { name: "Bootstrap",  pattern: /bootstrap[.-]?\d*\.?\d*\.?\d*(?:\.min)?\.(?:js|css)/i },
    { name: "RuoYi",      pattern: /ruoyi|ry-ui\.js/i },
    { name: "SpringBoot", pattern: /Whitelabel Error Page|spring-boot/i },
    { name: "Django",     pattern: /csrfmiddlewaretoken/i },
    { name: "Laravel",    pattern: /laravel_session/i },
    { name: "ThinkPHP",   pattern: /think_template|thinkphp/i },
    { name: "WordPress",  pattern: /wp-content|wp-includes/i },
    { name: "Shiro",      pattern: /rememberMe=deleteMe|org\.apache\.shiro/i },
    { name: "Struts2",    pattern: /\.action|struts2/i },
    { name: "Swagger",    pattern: /swagger-ui|swagger\.json/i },
    { name: "Fastjson",   pattern: /fastjson/i },
    { name: "Log4j",      pattern: /log4j/i },
    { name: "ElementUI",  pattern: /element-ui|el-(?:button|form|table|dialog)/i },
    { name: "AntDesign",  pattern: /ant-design|antd/i },
    { name: "Layui",      pattern: /layui\.(?:js|css)|layui\.use/i },
    // v0.6.8: WAF/云服务指纹
    { name: "Cloudflare",  pattern: /cf-ray|__cf_chl|cloudflare/i },
    { name: "阿里云",      pattern: /aliyun|alibaba|yundun/i },
    { name: "安全狗",      pattern: /safedog|安全狗/i },
    { name: "腾讯云",      pattern: /cdn\.myqcloud|qcloud|cloud\.tencent/i },
    { name: "华为云",      pattern: /huawei\s?cloud|huaweicloud/i },
    { name: "创宇盾",      pattern: /yunaq|创宇盾|knowsec/i },
  ],

  // ——— HTTP 响应头级指纹 ———
  FINGERPRINT_HEADER: {
    "server": [
      { name: "Apache",        version: /apache\/?([\d.]+)?/i },
      { name: "Apache Tomcat", version: /apache-coyote\/?([\d.]+)?/i },
      { name: "Apache-Coyote", version: /coyote\/?([\d.]+)?/i },
      { name: "Nginx",         version: /nginx\/?([\d.]+)?/i },
      { name: "OpenResty",     version: /openresty\/?([\d.]+)?/i },
      { name: "Tengine",       version: /tengine\/?([\d.]+)?/i },
      { name: "IIS",           version: /microsoft-iis\/?([\d.]+)?/i },
      { name: "Cloudflare",    version: /cloudflare\/?([\d.]+)?/i },
      { name: "Varnish",       version: /varnish\/?([\d.]+)?/i },
      { name: "Jetty",         version: /jetty\s?\/?\(?([0-9a-zA-Z.-]*)\)?/i },
      { name: "Resin",         version: /resin\/?([\d.]+)?/i },
      { name: "BWS",           version: /bws\/?([\d.]+)?/i },
      { name: "Zeus",          version: /zeus\/?([\d.]+)?/i },
      { name: "GWS",           version: /gws\/?([\d.]+)?/i },
      { name: "Caddy",         version: /caddy\/?([\d.]+)?/i },
      { name: "LiteSpeed",     version: /litespeed\/?([\d.]+)?/i },
      { name: "Kestrel",       version: /kestrel\/?([\d.]+)?/i },
    ],
    "x-powered-by": [
      { name: "PHP",     version: /php\/([\d.]+)/i },
      { name: "ASP.NET", version: /asp\.net\/?([\d.]+)?/i },
      { name: "Express", version: /express\/?([\d.]+)?/i },
      { name: "Next.js", version: /next\.js\/?([\d.]+)?/i },
    ],
    "x-application-context": [
      { name: "SpringBoot应用", version: /([a-zA-Z0-9._-]+):?(dev|prod|test)?:?(\d+)?/i },
    ],
    "set-cookie": [
      { name: "JSESSIONID(Java)",      pattern: /JSESSIONID/i },
      { name: "PHPSESSID(PHP)",        pattern: /PHPSESSID/i },
      { name: "ASP.NET_SessionId",     pattern: /ASP\.NET_SessionId/i },
      { name: "Laravel",               pattern: /laravel_session/i },
      { name: "Django",                pattern: /sessionid/i },
      { name: "Rails",                 pattern: /_session/i },
    ],
  },

  // ——— Vue Router 提取正则 ———
  VUE_ROUTER: {
    // Vue Router 路由定义模式
    ROUTE_DEF: /(?:path|name)\s*:\s*['"]([^'"]+)['"]\s*,?\s*(?:(?:component|redirect|name|meta)\s*:|[}\]])/g,
    // Vue Router 嵌套 routes 数组
    ROUTES_ARRAY: /routes\s*:\s*\[([\s\S]*?)\](?:\s*\}|\))/g,
    // Vue 组件异步导入中的路径
    COMPONENT_IMPORT: /component\s*:\s*(?:\(\)\s*=>\s*)?import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    // router.push / router.replace 调用
    ROUTER_PUSH: /(?:router|this\.\$router)\.(?:push|replace)\s*\(\s*['"`]([^'"`]+)['"`]/g,
  },

  // JS 库识别
  THIRD_PARTY_JS: /(?:jquery|bootstrap|layer|blockUI|metisMenu|slimscroll|fullscreen|nicescroll|select2|iCheck|laydate|echarts|moment|lodash|(?:vue|react|angular)[.-]?\d*|core-js)[.-]?\d*\.?\d*\.?\d*(?:\.min)?\.(?:js|css)$/i,
};

module.exports = RULES;
