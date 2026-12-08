var S=Object.defineProperty;var T=(u,i,e)=>i in u?S(u,i,{enumerable:!0,configurable:!0,writable:!0,value:e}):u[i]=e;var l=(u,i,e)=>T(u,typeof i!="symbol"?i+"":i,e);class b{constructor(i){l(this,"isInitialized",!1);this.containerSelector=i}onShow(){this.isInitialized||(this.init(),this.isInitialized=!0)}onHide(){}get container(){return document.querySelector(this.containerSelector)}}class C extends b{constructor(){super(".scanner-page");l(this,"lastRenderTime",0);l(this,"renderThrottleMs",300);l(this,"pendingResults",null);l(this,"frameResults",{});l(this,"currentFrameId","0");l(this,"tabId",null);l(this,"isVisible",!1);l(this,"renderTimeout",null);l(this,"sectionContainers",new Map);l(this,"renderedCounts",new Map);l(this,"renderedFrameId",null)}init(){this.setupEventDelegation(),this.initTabId()}onShow(){this.isVisible=!0,super.onShow(),this.updateFrameNavigation(),this.pendingResults&&this.render()}onHide(){this.isVisible=!1,super.onHide(),this.renderTimeout&&(clearTimeout(this.renderTimeout),this.renderTimeout=null);const e=document.querySelector(".frame-nav-bar");e&&(e.style.display="none"),this.container.classList.remove("with-frame-nav")}async initTabId(){const e=await chrome.tabs.query({active:!0,currentWindow:!0});this.tabId=e[0]?.id||null}setupEventDelegation(){const e=this.container.querySelector(".container");if(!e)return;e.addEventListener("click",s=>{const n=s.target,a=n.closest(".copy-btn");if(a){this.handleSectionCopy(a);return}const r=n.closest(".copy-url-btn");if(r){this.handleSectionUrlCopy(r);return}const o=n.closest(".item");if(o){this.handleItemClick(o,s);return}}),e.addEventListener("contextmenu",s=>{const n=s.target.closest(".item");n&&(s.preventDefault(),this.copyToClipboard(n.textContent.trim(),s.clientX,s.clientY))});const t=document.querySelector(".frame-nav-left");t&&t.addEventListener("click",s=>{const n=s.target.closest(".frame-nav-tab");n&&n.dataset.frameId&&this.switchFrame(n.dataset.frameId)})}updateScannerResults(e){this.frameResults[e.frameId]={results:e.results,isInIframe:e.isInIframe,frameUrl:e.frameUrl||""},e.frameId==="0"&&e.results.progress&&this.updateProgress(e.results.progress[0][1]),this.frameResults[0]&&(this.updateFrameNavigation(),e.frameId===this.currentFrameId&&this.updateResults(e.results,e.isInIframe))}updateProgress(e){const t=document.querySelector(".progress-tab");t&&(t.textContent=`${e}%`)}updateFrameNavigation(){const e=document.querySelector(".frame-nav-bar"),t=document.querySelector(".frame-nav-left"),s=Object.keys(this.frameResults).length;if(!this.isVisible||s<=1){e.style.display="none",this.container.classList.remove("with-frame-nav");return}e.style.display="flex",this.container.classList.add("with-frame-nav"),Object.keys(this.frameResults).sort((a,r)=>a==="0"?-1:r==="0"?1:a.localeCompare(r)).forEach((a,r)=>{if(document.querySelector(`.frame-nav-tab[data-frame-id="${a}"]`))return;const o=this.frameResults[a],h=new URL(o.frameUrl),p=h.hostname+(h.port?":"+h.port:""),c=document.createElement("button");c.className="frame-nav-tab",c.dataset.frameId=a,a==="0"?(c.classList.add("main_frame"),c.textContent=p||"主页面"):c.textContent=p||`frame ${r}`,c.title=c.textContent||"",t.appendChild(c)}),this.updateFrameButtonStatus()}updateFrameButtonStatus(){document.querySelectorAll(".frame-nav-tab").forEach(e=>{e.classList.toggle("active",e.dataset.frameId===this.currentFrameId)})}switchFrame(e){this.frameResults[e]&&(this.currentFrameId=e,this.updateFrameButtonStatus(),this.resetIncrementalStates(),this.renderTimeout&&(clearTimeout(this.renderTimeout),this.renderTimeout=null),this.pendingResults={results:this.frameResults[e].results,isInIframe:this.frameResults[e].isInIframe},this.render(),this.lastRenderTime=Date.now())}resetIncrementalStates(){this.sectionContainers.clear(),this.renderedCounts.clear(),this.renderedFrameId=null;const e=this.container.querySelector(".container");e&&(e.innerHTML="")}updateResults(e,t){if(this.pendingResults={results:e,isInIframe:t},this.renderTimeout)return;const s=Date.now(),n=s-this.lastRenderTime;n>this.renderThrottleMs?(this.render(),this.lastRenderTime=s):this.renderTimeout=window.setTimeout(()=>{this.render(),this.lastRenderTime=Date.now(),this.renderTimeout=null},this.renderThrottleMs-n)}render(){if(!this.pendingResults)return;const{results:e,isInIframe:t}=this.pendingResults,s=this.container.querySelector(".container");if(!s)return;this.renderedFrameId!==this.currentFrameId&&(this.resetIncrementalStates(),this.renderedFrameId=this.currentFrameId);const n=[{id:"domain-list",data:e.domains,title:"域名"},{id:"route-list",data:e.routes,title:"页面路由"},{id:"absolute-api-list",data:e.absoluteApis,title:"API接口(绝对路径)",hasUrlCopy:!0},{id:"api-list",data:e.apis,title:"API接口(相对路径)",hasUrlCopy:!0},{id:"module-list",data:e.moduleFiles,title:"模块路径"},{id:"doc-list",data:e.docFiles,title:"文档文件"},{id:"credentials-list",data:e.credentials,title:"用户名密码"},{id:"cookie-list",data:e.cookies,title:"Cookie"},{id:"id-key-list",data:e.idKeys,title:"ID密钥"},{id:"phone-list",data:e.phones,title:"手机号码"},{id:"email-list",data:e.emails,title:"邮箱"},{id:"idcard-list",data:e.idcards,title:"身份证号"},{id:"ip-list",data:e.ips,title:"IP地址"},{id:"company-list",data:e.companies,title:"公司机构"},{id:"jwt-list",data:e.jwts,title:"JWT Token"},{id:"windows-path-list",data:e.windowsPaths,title:"Windows路径"},{id:"iframe-list",data:e.iframes,title:"Iframe"},{id:"image-list",data:e.imageFiles,title:"音频图片"},{id:"github-list",data:e.githubUrls,title:"GitHub链接"},{id:"vue-list",data:e.vueFiles,title:"Vue文件"},{id:"js-list",data:e.jsFiles,title:"JS文件"},{id:"third-party-list",data:e.thirdPartyLibs,title:"JS库"},{id:"url-list",data:e.urls,title:"URL"}];let a=!1;if(n.forEach(({id:r,data:o,title:h,hasUrlCopy:p})=>{if(!o||o.length===0)return;a=!0;let c=this.sectionContainers.get(r);const m=this.renderedCounts.get(r)||0;if(!c){const d=document.createElement("div");d.className="section",d.dataset.sectionId=r,d.innerHTML=`
          <div class="section-header">
            <div class="title-wrapper">
              <span class="title">${h}</span>
              <span class="count">(${o.length})</span>
            </div>
            <div class="button-group">
              <button class="copy-btn" title="复制全部">
                <svg viewBox="0 0 24 24"><path fill="currentColor" d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>
                复制全部
              </button>
              ${p?`
                <button class="copy-url-btn" title="复制URL">
                  <svg viewBox="0 0 24 24"><path fill="currentColor" d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/></svg>
                  复制URL
                </button>
              `:""}
            </div>
          </div>
          <div class="section-content">
            <div class="content-wrapper ${r}"></div>
          </div>
        `;const v=n.findIndex(y=>y.id===r),f=Array.from(s.querySelectorAll(".section"));let g=!1;for(const y of f){const I=y.dataset.sectionId;if(n.findIndex(w=>w.id===I)>v){s.insertBefore(d,y),g=!0;break}}g||s.appendChild(d),c=d.querySelector(".content-wrapper"),this.sectionContainers.set(r,c)}if(o.length>m){const v=o.slice(m).map(g=>`<div class="item" title="来源: ${g[1]}" data-source="${g[1]}" data-type="${r}" data-isiniframe="${t?"true":"false"}">
            ${g[0]}
          </div>`).join("");c.insertAdjacentHTML("beforeend",v);const f=c.closest(".section")?.querySelector(".count");f&&(f.textContent=`(${o.length})`),this.renderedCounts.set(r,o.length)}}),!a&&this.sectionContainers.size===0)s.innerHTML='<div class="no-results">未发现敏感信息</div>';else{const r=s.querySelector(".no-results");r&&r.remove()}}handleItemClick(e,t){const s=e.dataset.source,n=e.dataset.type,a=e.dataset.isiniframe==="true";!s||!this.tabId||(t.ctrlKey||t.metaKey?(t.preventDefault(),n==="route-list"?a?chrome.tabs.sendMessage(this.tabId,{type:"UPDATE_ROUTE",route:s}):(chrome.tabs.update(this.tabId,{url:s}),chrome.tabs.update(this.tabId,{url:s})):(chrome.tabs.create({url:s}),this.showTooltip("已在新标签页打开",t.clientX,t.clientY))):this.copyToClipboard(s,t.clientX,t.clientY))}async copyToClipboard(e,t,s){try{await navigator.clipboard.writeText(e),this.showTooltip("复制成功",t,s)}catch{this.showTooltip("复制失败",t,s)}}showTooltip(e,t,s){const n=document.createElement("div");n.className="copy-tooltip",n.textContent=e,n.style.left=`${t}px`,n.style.top=`${s}px`,document.body.appendChild(n),setTimeout(()=>n.remove(),1500)}handleSectionCopy(e){const t=e.closest(".section"),n=Array.from(t.querySelectorAll(".item")).map(r=>r.textContent.trim()).filter(Boolean).join(`
`),a=e.getBoundingClientRect();this.copyToClipboard(n,a.left,a.top)}async handleSectionUrlCopy(e){const t=e.closest(".section"),s=Array.from(t.querySelectorAll(".item")),n=t.querySelector(".content-wrapper").className.split(" ")[1],r=(await chrome.tabs.query({active:!0,currentWindow:!0}))[0];if(!r?.url)return;const o=new URL(r.url).origin,h=new URL(r.url),p=s.map(m=>{const d=m.textContent.trim();if(n==="absolute-api-list")return o+d;if(n==="api-list")try{return new URL(d,h.href).href}catch{const f=h.pathname.substring(0,h.pathname.lastIndexOf("/"));return o+f+"/"+d}return d}).filter(Boolean).join(`
`),c=e.getBoundingClientRect();this.copyToClipboard(p,c.left,c.top)}}class L extends b{constructor(){super(".config-page")}init(){this.loadConfig(),this.setupEventListeners()}loadConfig(){chrome.storage.local.get(["dynamicScan","deepScan","customWhitelist"],i=>{const e=document.getElementById("dynamicScan"),t=document.getElementById("deepScan"),s=document.getElementById("whitelistInput");e&&(e.checked=i.dynamicScan===!0),t&&(t.checked=i.deepScan===!0),s&&i.customWhitelist&&(s.value=i.customWhitelist.join(`
`))})}setupEventListeners(){const i=document.getElementById("saveWhitelist");i&&i.addEventListener("click",()=>this.saveWhitelist());const e=document.getElementById("dynamicScan");e&&e.addEventListener("change",s=>this.handleDynamicScan(s));const t=document.getElementById("deepScan");t&&t.addEventListener("change",s=>this.handleDeepScan(s))}saveWhitelist(){const i=document.getElementById("whitelistInput");if(!i)return;const e=i.value.split(`
`).map(t=>t.trim()).filter(t=>t&&t.length>0);chrome.storage.local.set({customWhitelist:e},()=>{this.showSaveTooltip("保存成功")})}showSaveTooltip(i){const e=document.getElementById("saveWhitelist");if(!e)return;const t=e.getBoundingClientRect(),s=document.createElement("div");s.className="copy-tooltip",s.textContent=i,s.style.left=`${t.left+t.width/2}px`,s.style.top=`${t.top-30}px`,document.body.appendChild(s),setTimeout(()=>s.remove(),1500)}async handleDynamicScan(i){const e=i.target.checked;chrome.storage.local.set({dynamicScan:e});const t=await chrome.tabs.query({active:!0,currentWindow:!0});t[0]?.id&&chrome.tabs.sendMessage(t[0].id,{type:"UPDATE_DYNAMIC_SCAN",enabled:e})}async handleDeepScan(i){const e=i.target.checked;chrome.storage.local.set({deepScan:e});const t=await chrome.tabs.query({active:!0,currentWindow:!0});t[0]?.id&&chrome.tabs.sendMessage(t[0].id,{type:"UPDATE_DEEP_SCAN",enabled:e})}}class E extends b{constructor(){super(".fingerprint-page")}init(){this.fetchFingerprints()}async fetchFingerprints(){const e=(await chrome.tabs.query({active:!0,currentWindow:!0}))[0]?.id;e&&chrome.runtime.sendMessage({type:"GET_FINGERPRINTS",tabId:e,from:"popup",to:"background"},t=>{t&&this.updateServerFingerprints(t)})}updateServerFingerprints(i){const e=this.container.querySelector(".fingerprint-section");if(!e)return;e.innerHTML="";let t=!1;for(const s in i)if(i[s]&&i[s].length>0){t=!0;break}if(!t){e.innerHTML='<div class="notice">暂未识别到指纹</div>';return}for(const[s,n]of Object.entries(i))if(!(n.length===0||s==="nameMap"))for(const a of n)this.addFingerprint(e,{type:s,name:a.name,description:a.description,value:a.version||a.name})}addFingerprint(i,e){const t=document.createElement("div");t.className=`fingerprint-group ${e.type}-group`,t.innerHTML=`
      <h3>
        <span class="tag ${e.type}-tag">${e.type[0].toUpperCase()+e.type.slice(1)}</span>
        ${e.name}
      </h3>
      <div class="fingerprint-item">
        <div class="fingerprint-label">${e.description}</div>
        <div class="fingerprint-value server-value detected">${e.value}</div>
      </div>
    `,i.appendChild(t)}}class R extends b{constructor(){super(".analysis-page");l(this,"timeoutId",null);l(this,"searchEngines",[{id:"baidupc",name:"百度PC"},{id:"google",name:"Google"},{id:"360",name:"360搜索"},{id:"baidum",name:"百度移动"},{id:"sougou",name:"搜狗"},{id:"shenma",name:"神马"}])}init(){this.fetchAnalysis()}onHide(){this.timeoutId&&(clearTimeout(this.timeoutId),this.timeoutId=null)}async fetchAnalysis(){const e=this.container.querySelector(".analysis-section");if(!e)return;e.innerHTML='<div class="loading">正在获取网站信息...</div>';const s=(await chrome.tabs.query({active:!0,currentWindow:!0}))[0];if(!s||!s.url)return;const n=new URL(s.url).hostname;this.timeoutId=setTimeout(()=>{e.innerHTML='<div class="error">请求超时，请重试</div>'},1e4),chrome.runtime.sendMessage({type:"GET_SITE_ANALYSIS",domain:n,tabId:s.id,from:"popup",to:"background"},a=>{if(this.timeoutId&&clearTimeout(this.timeoutId),!a){e.innerHTML='<div class="error">获取网站信息失败</div>';return}if(a.isPrivateIP){e.innerHTML='<div class="notice">内网地址无需解析</div>';return}this.renderAnalysis(a,n)})}renderAnalysis(e,t){const s=this.container.querySelector(".analysis-section");if(!s)return;const n=e.icp;s.innerHTML=`
      <div class="analysis-group basic-group">
        <h3>基本信息</h3>
        <div class="basic-info">
          <div class="info-item">
            <span class="info-label">域名</span>
            <span class="info-value">${n?.domain||t}</span>
          </div>
          <div class="info-item">
            <span class="info-label">备案号</span>
            <span class="info-value">${n?.icp||"暂无备案信息"}</span>
          </div>
          <div class="info-item">
            <span class="info-label">主办单位</span>
            <span class="info-value">${n?.unit||"未知"}</span>
          </div>
          <div class="info-item">
            <span class="info-label">备案时间</span>
            <span class="info-value">${n?.time||"未知"}</span>
          </div>
        </div>
      </div>
      <div class="analysis-group weight-group">
        <h3>搜索引擎权重</h3>
        <div class="weight-grid"></div>
      </div>
      <div class="analysis-group ip-group">
        <h3>IP信息</h3>
        <div class="ip-info"></div>
      </div>
    `,e.weight&&this.updateWeightInfo(e.weight.data),e.ip&&this.updateIpInfo(e.ip.data)}updateWeightInfo(e){const t=this.container.querySelector(".weight-grid");if(!t)return;if(e?.error){t.textContent=e.error;return}const s=document.createDocumentFragment();this.searchEngines.forEach(n=>{const a=document.createElement("div");a.className="weight-item";const r=e[n.id]||"n",p=document.createElement("span");p.className="weight-label",p.textContent=n.name;const c=document.createElement("span");c.className="weight-value",c.textContent=r,a.append(p,c),s.appendChild(a)}),t.innerHTML="",t.appendChild(s)}updateIpInfo(e){const t=this.container.querySelector(".ip-info");t&&(t.innerHTML=`
      <div class="info-item">
        <span class="info-label">IPv4/6</span>
        <span class="info-value">${e.ip||"无"}</span>
      </div>
      <div class="info-item">
        <span class="info-label">地理位置</span>
        <span class="info-value">${e.location||"无"}</span>
      </div>
      <div class="info-item">
        <span class="info-label">邮政编码</span>
        <span class="info-value">${e.zipcode||"无"}</span>
      </div>
      <div class="info-item">
        <span class="info-label">运营商</span>
        <span class="info-value">${e.isp||"无"}</span>
      </div>
      <div class="info-item">
        <span class="info-label">协议</span>
        <span class="info-value">${e.protocol||"无"}</span>
      </div>
      <div class="info-item">
        <span class="info-label">网络类型</span>
        <span class="info-value">${e.net||"无"}</span>
      </div>
    `)}}class x{constructor(){l(this,"pages",{});l(this,"currentPage",null);l(this,"tabId",null);this.pages={scanner:new C,config:new L,fingerprint:new E,analysis:new R},this.init()}async init(){const i=await chrome.tabs.query({active:!0,currentWindow:!0});this.tabId=i[0]?.id||null,this.setupNavigation(),this.setupMessageListener(),this.initDefaultPage()}setupNavigation(){document.body.addEventListener("click",i=>{const e=i.target.closest(".nav-tab");e&&e.dataset.page&&this.switchPage(e.dataset.page)})}setupMessageListener(){chrome.runtime.onMessage.addListener(i=>{i.type==="SCAN_UPDATE"&&i.tabId===this.tabId&&this.pages.scanner.updateScannerResults(i)})}initDefaultPage(){const e=document.querySelector(".nav-tab.active")?.dataset.page||"scanner";this.switchPage(e),this.tabId&&this.checkWhitelistAndRequestResults()}async checkWhitelistAndRequestResults(){const e=(await chrome.tabs.query({active:!0,currentWindow:!0}))[0];if(!e?.url||!e.id)return;const t=new URL(e.url).hostname.toLowerCase();chrome.storage.local.get(["customWhitelist"],s=>{const a=(s.customWhitelist||[]).some(o=>t===o||t.endsWith(`.${o}`)),r=document.querySelector(".scanner-page .container");a?(r&&(r.innerHTML='<div class="whitelisted">当前域名在白名单中，已跳过扫描</div>'),this.updateProgress(100)):(r&&(r.innerHTML='<div class="loading">正在扫描...</div>'),chrome.tabs.sendMessage(e.id,{type:"GET_RESULTS",tabId:e.id,from:"popup"}))})}updateProgress(i){const e=document.querySelector(".progress-tab");e&&(e.textContent=`${i}%`)}switchPage(i){const e=this.pages[i];e&&(this.currentPage&&this.currentPage.onHide(),document.querySelectorAll(".nav-tab").forEach(t=>{t.classList.toggle("active",t.dataset.page===i)}),document.querySelectorAll(".page").forEach(t=>{t.style.display=t.classList.contains(`${i}-page`)?"block":"none"}),this.currentPage=e,this.currentPage.onShow())}}document.addEventListener("DOMContentLoaded",()=>{new x});
