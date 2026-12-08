// SnowEyes 框架探隐 v2.1 — 直接嵌入页面, 结果持久化 chrome.storage
(function(){
try{
if(typeof __FW_DICTS==="undefined"){console.warn("[框架探隐] 字典未加载");return}

var BANNER=[
"███╗   ███╗ ██████╗     ██╗  ██╗██╗ █████╗  ██████╗      █████╗ ███╗   ██╗",
"████╗ ████║██╔═══██╗    ╚██╗██╔╝██║██╔══██╗██╔═══██╗    ██╔══██╗████╗  ██║",
"██╔████╔██║██║   ██║     ╚███╔╝ ██║███████║██║   ██║    ███████║██╔██╗ ██║",
"██║╚██╔╝██║██║   ██║     ██╔██╗ ██║██╔══██║██║   ██║    ██╔══██║██║╚██╗██║",
"██║ ╚═╝ ██║╚██████╔╝    ██╔╝ ██╗██║██║  ██║╚██████╔╝    ██║  ██║██║ ╚████║",
"╚═╝     ╚═╝ ╚═════╝     ╚═╝  ╚═╝╚═╝╚═╝  ╚═╝ ╚═════╝     ╚═╝  ╚═╝╚═╝  ╚═══╝"];

var running=false,abort=null,hits=[],denied=[],miss=[],phase=0,baseUrl='',fingerprints=[];
var STORAGE_KEY='snoweyes_fwprobe';

function el(id){return document.getElementById(id)}

function buildProbes(url,fps,genericToo){
  var seen={},probes=[],u=new URL(url);
  var parts=u.pathname.split("/").filter(Boolean);
  // v2.3: 无扩展名的末段视为路由端点弹出（同步MCP v0.6.6修复）
  // 单段+含数字/长于6字符 → 保留为部署目录（如 myproject2022）
  if(parts.length>0){var last=parts[parts.length-1],isSingle=parts.length===1,looksLikeDir=isSingle&&(/\d/.test(last)||last.length>=6);if(/\.(html?|jsp|php|aspx?)$/i.test(last)||/^(index|default|main)(\.[a-z]+)?$/i.test(last)||(!isSingle&&!last.includes("."))||(isSingle&&!last.includes(".")&&!looksLikeDir))parts.pop()}
  var base=parts.length>0?"/"+parts.join("/")+"/":"/";
  var origin=u.protocol+"//"+u.hostname+(u.port?":"+u.port:"");
  function add(list,src){for(var i=0;i<list.length;i++){var p=list[i].replace(/^\/+/,"");if(!seen[p]){seen[p]=true;probes.push({rel:p,url:origin+base+p,src:src})}}}
  for(var fi=0;fi<fps.length;fi++){var d=__FW_DICTS[fps[fi]];if(d)add(d,fps[fi])}
  if(genericToo&&__FW_DICTS._generic)add(__FW_DICTS._generic,"通用");
  return probes;
}

async function headProbe(url){
  try{var r=await fetch(url,{method:"HEAD",mode:"cors",redirect:"manual",signal:abort?abort.signal:undefined});return{status:r.status}}catch(e){return{status:0,err:e.message}}
}

async function runProbes(probes,concurrency,onRow,onProg){
  running=true;abort=new AbortController();var done=0,idx=0;
  var workers=Array.from({length:concurrency},async function(){
    while(idx<probes.length&&running){
      var i=idx++,p=probes[i];
      try{var r=await headProbe(p.url);if(r.aborted)break;
        var cls=r.status===200||r.status===301||r.status===302?"hit":(r.status===401||r.status===403||r.status===405)?"denied":"miss";
        onRow({rel:p.rel,url:p.url,status:r.status,cls:cls,src:p.src});done++;onProg(done,probes.length)}
      catch(e){done++;onProg(done,probes.length)}
    }
  });
  await Promise.all(workers);running=false
}

function addRow(row){
  if(row.cls==="hit")hits.push(row);else if(row.cls==="denied")denied.push(row);else miss.push(row);
  var c=el("fwProbeResults");if(!c)return;
  var d=document.createElement("div");d.className="fw-probe-row";
  d.innerHTML='<span class="sdot '+row.cls+'"></span><span class="scode '+row.cls+'">'+(row.status||"ERR")+'</span><span class="spath" title="'+row.url+'">'+row.rel+'</span><span class="stag">'+row.src+'</span>';
  d.querySelector(".spath").onclick=function(){window.open(row.url,"_blank")};
  if(row.cls==="hit"){var first=c.querySelector(".sdot.denied,.sdot.miss");if(first)c.insertBefore(d,first.closest(".fw-probe-row"));else c.appendChild(d)}
  else c.appendChild(d)
}

function updateProg(done,total){el("fwProbeProbed").textContent=done;el("fwProbeTotal").textContent=total}

function cacheToStorage(){
  var data={hits:hits,denied:denied,miss:miss,phase:phase,fpBar:el("fwProbeFpBar").innerHTML,baseUrl:baseUrl,fingerprints:fingerprints,total:hits.length+denied.length+miss.length,pageUrl:(function(){try{return new URL(baseUrl).origin+new URL(baseUrl).pathname}catch(e){return baseUrl}})()};
  var s={};s[STORAGE_KEY]=data;chrome.storage.local.set(s);
}

function restoreFromStorage(){
  return new Promise(function(resolve){
    chrome.tabs.query({active:true,currentWindow:true},function(tabs){var tab=tabs[0];var curUrl=tab&&tab.url?(function(){try{var u=new URL(tab.url);return u.origin+u.pathname}catch(e){return tab.url}})():'';if(!curUrl){resolve(null);return}
    chrome.storage.local.get(STORAGE_KEY,function(r){var d=r[STORAGE_KEY];if(!d||!d.pageUrl){resolve(null);return}if(curUrl!==d.pageUrl){resolve(null);return}resolve(d)})})});
}

function renderCachedView(data){
  hits=data.hits;denied=data.denied;miss=data.miss;phase=data.phase;baseUrl=data.baseUrl;fingerprints=data.fingerprints;
  el("fwProbeFpBar").innerHTML=data.fpBar;el("fwProbeResults").innerHTML="";
  hits.concat(denied).concat(miss).forEach(function(r){addRow(r)});
  el("fwProbeTotal").textContent=data.total;el("fwProbeProbed").textContent=data.total;
  el("fwProbeStatus").textContent="已恢复("+data.total+"条)";el("fwProbeStatus").className="fw-probe-status done";
  el("fwProbeExport").disabled=false;el("fwProbeStart").style.display="inline";el("fwProbeStop").style.display="none";
  el("fwProbeBanner").textContent=BANNER.join("\n");renderBtn()
}

function renderBtn(){
  var bar=document.querySelector(".fw-probe-btns");el("fwProbeGeneric")&&el("fwProbeGeneric").remove();el("fwProbeRerun")&&el("fwProbeRerun").remove();
  var btns=document.querySelector(".fw-probe-btns");
  if(phase===1&&fingerprints.length>0&&__FW_DICTS._generic&&__FW_DICTS._generic.length>0){
    var g=document.createElement("button");g.id="fwProbeGeneric";g.className="fw-probe-start-btn";g.textContent="🔍 继续探测通用路径 ("+__FW_DICTS._generic.length+"条)";
    g.onclick=function(){phase=2;el("fwProbeResults").innerHTML="";el("fwProbeSummary").style.display="none";el("fwProbeGeneric").remove();el("fwProbeStart").style.display="none";el("fwProbeStop").style.display="inline";el("fwProbeStatus").textContent="探测通用路径中...";el("fwProbeStatus").className="fw-probe-status running";el("fwProbeTotal").textContent=__FW_DICTS._generic.length;el("fwProbeProbed").textContent="0";hits=[];denied=[];miss=[];runGeneric()};
    btns.insertBefore(g,btns.lastChild);
  }
  var r=document.createElement("button");r.id="fwProbeRerun";r.className="fw-probe-start-btn";r.style.background="#1f6feb";r.textContent="🔄 重新探测";r.onclick=function(){el("fwProbeRerun")&&el("fwProbeRerun").remove();el("fwProbeGeneric")&&el("fwProbeGeneric").remove();hits=[];denied=[];miss=[];el("fwProbeResults").innerHTML="";el("fwProbeSummary").style.display="none";chrome.storage.local.remove(STORAGE_KEY);startProbe()};
  btns.appendChild(r);
}

async function runGeneric(){
  var probes=buildProbes(baseUrl,[],true);
  if(!probes.length){el("fwProbeStatus").textContent="无通用字典";return}
  var cc=parseInt(el("fwProbeSpeed").value)||10;
  await runProbes(probes,cc,addRow,updateProg);
  el("fwProbeStart").style.display="inline";el("fwProbeStop").style.display="none";
  el("fwProbeStatus").textContent="完成";el("fwProbeStatus").className="fw-probe-status done";
  cacheToStorage()
}

async function startProbe(){
  phase=1;hits=[];denied=[];miss=[];el("fwProbeResults").innerHTML="";el("fwProbeSummary").style.display="none";el("fwProbeExport").disabled=true;
  el("fwProbeGeneric")&&el("fwProbeGeneric").remove();el("fwProbeRerun")&&el("fwProbeRerun").remove();
  var tabs=await chrome.tabs.query({active:true,currentWindow:true});var tab=tabs[0];
  if(!tab||!tab.url){el("fwProbeStatus").textContent="无法获取页面";return}
  baseUrl=tab.url;

  fingerprints=[];var html="";
  try{var r=await chrome.scripting.executeScript({target:{tabId:tab.id},func:function(){
    var d=document.documentElement.outerHTML,fps=[];
    if(/ruoyi|ry-ui\.js|prod-api/i.test(d))fps.push("RuoYi");
    if(/spring-boot|actuator|Whitelabel Error Page/i.test(d))fps.push("SpringBoot");
    return fps
  }});if(r&&r[0]&&r[0].result)fingerprints=r[0].result}catch(e){}

  if(fingerprints.length>0){html=fingerprints.map(function(f){return'<span class="fw-probe-fp-tag '+f+'">'+f+'</span>'}).join("")}
  else html='<span style="color:#adb5bd;font-size:11px">未识别框架，直接跑通用字典</span>';
  el("fwProbeFpBar").innerHTML=html;

  var probes=buildProbes(tab.url,fingerprints,false);
  if(!probes.length){fingerprints=[];probes=buildProbes(tab.url,[],true)}
  if(!probes.length){el("fwProbeStatus").textContent="无字典";return}
  el("fwProbeTotal").textContent=probes.length;el("fwProbeProbed").textContent="0";
  el("fwProbeStart").style.display="none";el("fwProbeStop").style.display="inline";
  el("fwProbeStatus").textContent="探测中...";el("fwProbeStatus").className="fw-probe-status running";
  var cc=parseInt(el("fwProbeSpeed").value)||10;

  await runProbes(probes,cc,addRow,updateProg);
  el("fwProbeStart").style.display="inline";el("fwProbeStop").style.display="none";
  el("fwProbeStatus").textContent="阶段1完成";el("fwProbeStatus").className="fw-probe-status done";
  cacheToStorage();renderBtn()
}

function exportResults(){
  var lines=["# SnowEyes 框架探隐 结果","# 可访问 (200/302)"];hits.forEach(function(r){lines.push(r.status+" "+r.url)});
  lines.push("# 需权限 (401/403)");denied.forEach(function(r){lines.push(r.status+" "+r.url)});
  lines.push("# 不存在");miss.forEach(function(r){lines.push(r.url)});
  var blob=new Blob([lines.join("\n")],{type:"text/plain"});var a=document.createElement("a");
  a.href=URL.createObjectURL(blob);a.download="fwprobe_"+new Date().toISOString().slice(0,10)+".txt";a.click()
}

function stopProbe(){if(abort)abort.abort();running=false}

// 初始化
el("fwProbeBanner").textContent=BANNER.join("\n");
el("fwProbeBtn").addEventListener("click",function(){el("fwProbeBar").style.display="none";showPanel();startProbe()});
el("fwProbeStart").addEventListener("click",startProbe);
el("fwProbeStop").addEventListener("click",stopProbe);
el("fwProbeExport").addEventListener("click",function(){
  var lines=["# SnowEyes 框架探隐 结果","# 可访问"];hits.forEach(function(r){lines.push(r.url)});
  lines.push("# 需权限 (401/403)");denied.forEach(function(r){lines.push(r.url)});
  lines.push("# 不存在");miss.forEach(function(r){lines.push(r.url)});
  var blob=new Blob([lines.join("\n")],{type:"text/plain"});
  var a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="fwprobe_"+Date.now()+".txt";document.body.appendChild(a);a.click();document.body.removeChild(a);
});
function showPanel(){var p=el("fwProbeInline");if(p){p.style.display="block"}}
var cachedData=null;
restoreFromStorage().then(function(d){if(d&&d.total>0){cachedData=d;showPanel();renderCachedView(d);el("fwProbeBar").style.display="none"}});

}catch(e){console.error("[框架探隐] 初始化失败:",e.message)}
})();
