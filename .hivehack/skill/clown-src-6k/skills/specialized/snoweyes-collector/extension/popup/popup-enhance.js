// SnowEyes增强 v7
(function(){
var el=function(id){return document.getElementById(id)};
console.log('[SnowEyes] 增强已就绪');

// === 布局: hv+ah+字典 全塞进 container 末尾 ===
setTimeout(function fixLayout(){
  var ct=document.querySelector('.scanner-page .container');
  var bar=document.querySelector('.scanner-page .dict-bar');
  var hv=el('highValueSection'),ah=el('authHintsSection');
  if(!ct||!bar){setTimeout(fixLayout,500);return}
  // scanner-page 禁止滚动，只container滚
  document.querySelector('.scanner-page').style.setProperty('overflow','hidden','important');
  ct.style.overflowY='auto';ct.style.height='100%';
  // 全塞进container底部
  if(hv)ct.appendChild(hv);if(ah)ct.appendChild(ah);ct.appendChild(bar);
  // Vue排到API前面
  var vueSec=ct.querySelector('[data-section-id="vue-list"]');
  var absApi=ct.querySelector('[data-section-id="absolute-api-list"]');
  if(vueSec&&absApi)ct.insertBefore(vueSec,absApi);
  bar.style.cssText='position:sticky;bottom:0;background:#fff;z-index:10;border-top:1px solid #e9ecef;padding:6px 0';
},500);

// === 字典栏 ===
var gpb=el('generatePathDictBtn');if(gpb)gpb.onclick=function(){
  // 收集：绝对API→目录前缀 | 相对API+模块+路由→路径片段 | JS文件→额外目录
  var dirs=new Set(), rels=new Set();
  document.querySelectorAll('.scanner-page .section').forEach(function(sec){
    var sid=sec.dataset.sectionId||'';
    sec.querySelectorAll('.item').forEach(function(it){
      var p=getPath(it);if(!p)return;
      if(sid==='absolute-api-list'){
        if(!p.includes('/',1)&&!/\.[a-z]{2,5}($|\?)/i.test(p)&&p.length>1)dirs.add(p+'/');
        var d=p.replace(/\/[^\/]*$/,'/');if(d.length>1)dirs.add(d);
        while(d.length>1){d=d.replace(/\/[^\/]*\/$/,'/');if(d.length>1)dirs.add(d)}
      }
      if(sid==='api-list'||sid==='module-list'||sid==='route-list'){
        var c=p.replace(/^\.\.?\//,'').replace(/\.js$/,'');
        var parts=c.split('/').filter(Boolean);
        if(parts.length)rels.add(parts.join('/'));
      }
      if(sid==='js-list'){
        var parts2=p.split('/');parts2.pop();
        if(parts2.length)dirs.add('/'+parts2.join('/')+'/');
      }
    });
  });
  if(!dirs.size)dirs.add('/');if(!rels.size)rels.add('api');
  var results=new Set();
  dirs.forEach(function(d){
    rels.forEach(function(r){
      var path=d+r;
      while(path.includes('/./'))path=path.replace('/./','/');
      var safety=0;while(path.includes('/../')&&safety++<10)path=path.replace(/\/[^\/]+\/\.\.\//,'/');
      path=path.replace(/\/+/g,'/');
      if(!/\.(?:js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map|less|scss)(?:[?#]|$)/i.test(path)){
        if(!path.startsWith('/'))path='/'+path;
        if(path.length>2&&path.length<200)results.add(path);
      }
    });
  });
  var out=Array.from(results).sort(function(a,b){return a.length-b.length||a.localeCompare(b)});
  if(!out.length){alert('无扫描结果');return}
  gpb.textContent='下载('+out.length+'条)';setTimeout(function(){gpb.textContent='生成路径字典'},2000);
  var a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([out.join('\n')]));
  a.download='path_dict_'+Date.now()+'.txt';
  a.click();
};
var ppb=el('generateParamDictBtn');if(ppb)ppb.onclick=function(){
  var params=new Set();document.querySelectorAll('.scanner-page .item').forEach(function(it){var p=getPath(it);if(!p)return;(p.match(/[?&]([\w_]+)=/g)||[]).forEach(function(m){params.add(m.replace(/^[?&]/,'').replace(/=.*$/,''))});(p.match(/\{(\w+)\}/g)||[]).forEach(function(m){params.add(m.slice(1,-1))})});
  if(!params.size){alert('无参数');return}var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([Array.from(params).sort().join('\n')]));a.download='param_names_'+Date.now()+'.txt';a.click();
};

// === 工具函数 ===
function isClickable(item){if(!item)return false;var t=item.dataset.type||'';if(t.includes('api')||t==='route-list')return true;var sec=item.closest('.section');if(!sec)return false;var sid=sec.dataset.sectionId||'';return /(api|route|vue)/i.test(sid)}
function getPath(item){var p=item.dataset.path||'';if(!p){var clone=item.cloneNode(true);[].forEach.call(clone.querySelectorAll('.api-method,.api-level,.api-feature'),function(s){s.remove()});p=clone.textContent.trim()}if(p&&!p.startsWith('/'))p='/'+p;return p}
function getMethod(p){var s=p.split('?')[0].split('/').pop().toLowerCase();if(/(?:add|save|insert|create|delete|del|remove|upload|submit|register|login|logout|token|auth|reset|verify|send|publish|deploy|revoke|reject|approve|batch|import|export|download)/i.test(s))return'POST';return'GET'}
function cleanPath(p){var clone=document.createElement('div');clone.innerHTML=p;var t=clone.textContent||p;return t.replace(/^(?:GET|POST|PUT|DELETE)(?:A|B|C|D)(?:认证|新增|删除|更新|导出|上传|配置|查询|审批|转办|批量|操作|-)/,'').trim()}

// === Packet 弹框 ===
function buildPacket(base,path,m){
  var ck=el('packetCookieInput'),ct=el('packetCtSelect'),bd=el('packetBodyInput'),pre=document.querySelector('.packet-modal-content');
  if(!pre)return;var ckv=ck?ck.value:'',ctv=ct?ct.value:'application/x-www-form-urlencoded',bv=bd?bd.value:'';
  var isPost=m==='POST'||m==='PUT';var ln='\n',rn='\r\n',host=new URL(base).host;
  var hdr='Host: '+host+ln+'Cookie: '+ckv+ln+'User-Agent: Mozilla/5.0'+ln;
  if(isPost)hdr+='Content-Type: '+ctv+ln+'Content-Length: '+bv.length+ln;
  var fullUrl=base+path;
  var sep=isPost?ln:'',raw=m+' '+path+' HTTP/1.1'+ln+hdr+sep+bv;
  var curl='curl -X '+m+" '"+fullUrl+"' -H 'Host: "+host+"' -H 'Cookie: "+ckv+"'";
  if(isPost&&bv)curl+=" -H 'Content-Type: "+ctv+"' -d '"+bv+"'";
  var bp=m+' '+path+' HTTP/1.1'+rn+hdr.replace(/\n/g,rn)+sep.replace(/\n/g,rn)+bv;
  pre.textContent=raw+ln+ln+'--- curl ---'+ln+curl+ln+ln+'--- Burp Suite ---'+ln+bp;
  pre._d={raw:raw,curl:curl,bp:bp,url:base+path};
}

document.addEventListener('click',function(e){
  if(e.ctrlKey||e.metaKey)return;var item=e.target.closest('.item');if(!item)return;
  if(e.target.closest('.copy-btn, .copy-url-btn, .packet-copy-btn, .fw-probe-btn'))return;
  if(!isClickable(item))return;e.stopPropagation();e.preventDefault();
  var path=getPath(item),m=getMethod(path);
  var modal=el('packetModal');if(!modal)return;modal.style.display='flex';
  document.querySelector('.packet-modal-method').textContent=m;document.querySelector('.packet-modal-method').className='packet-modal-method '+m;
  document.querySelector('.packet-modal-path').textContent=path;
  var isPost=m==='POST'||m==='PUT';document.querySelector('.packet-modal-ct-row').style.display=isPost?'flex':'none';document.querySelector('.packet-modal-body-row').style.display=isPost?'flex':'none';
  chrome.tabs.query({active:true,currentWindow:true},function(tabs){var tab=tabs[0];if(!tab||!tab.url)return;var u=new URL(tab.url),base=u.protocol+'//'+u.hostname+(u.port?':'+u.port:'');document.querySelector('.packet-modal-fullurl').textContent=base+path;
    var targetUrl=base+path;chrome.cookies.getAll({url:targetUrl},function(cookies){if(cookies&&cookies.length&&el('packetCookieInput'))el('packetCookieInput').value=cookies.map(function(c){return c.name+'='+c.value}).join('; ');buildPacket(base,path,m)});
    if(el('packetCookieInput'))el('packetCookieInput').oninput=function(){buildPacket(base,path,m)};
    if(el('packetCtSelect'))el('packetCtSelect').onchange=function(){buildPacket(base,path,m)};
    if(el('packetBodyInput'))el('packetBodyInput').oninput=function(){buildPacket(base,path,m)};
  });
},true);

var cp=function(){var m=el('packetModal');if(m)m.style.display='none'};
if(el('packetModalClose'))el('packetModalClose').onclick=cp;
if(el('packetModal'))el('packetModal').onclick=function(e){if(e.target===el('packetModal'))cp()};
if(el('packetCopyRaw'))el('packetCopyRaw').onclick=function(){var p=document.querySelector('.packet-modal-content');if(p&&p._d)navigator.clipboard.writeText(p._d.raw)};
if(el('packetCopyBp'))el('packetCopyBp').onclick=function(){var p=document.querySelector('.packet-modal-content');if(p&&p._d)navigator.clipboard.writeText(p._d.bp)};
if(el('packetCopyCurl'))el('packetCopyCurl').onclick=function(){var p=document.querySelector('.packet-modal-content');if(p&&p._d)navigator.clipboard.writeText(p._d.curl)};
if(el('packetOpenUrl'))el('packetOpenUrl').onclick=function(){var p=document.querySelector('.packet-modal-content');if(p&&p._d)chrome.tabs.create({url:p._d.url,active:true})};

// === API标签 + 排序 + highValue（cleanPath防污染）===
setTimeout(function run(){
  var secs=document.querySelectorAll('.scanner-page .section');
  if(!secs.length){setTimeout(run,500);return}
  secs.forEach(function(sec){
    var sid=sec.dataset.sectionId||'';
    if(/(api|route|vue)/i.test(sid)&&!sec.dataset._tagged){sec.dataset._tagged='1';
      var items=sec.querySelectorAll('.item');
      items.forEach(function(it){
        var p=it.dataset.path||it.textContent.trim(),seg=p.split('?')[0].split('/').pop().toLowerCase();
        var isVue=/vue/i.test(sid),isStatic=isVue||!/(api|route)/i.test(sid);
        var m=isStatic?'GET':getMethod(p),l='D',f='-';
        if(!isStatic){
          if(/(?:add|save|insert|create|delete|del|remove|upload|submit|register|login|logout|token|auth|reset|verify|send|publish|deploy|revoke|reject|approve|batch|export|download|import|permissions|role|menu|update|modify|edit|config|setting)/i.test(p))l=m==='POST'?'A':'B';else if(/(?:swagger|actuator|\/admin\/|\/manage\/|\/dev\/|\/api-docs)/i.test(p))l='B';else if(/(?:get|list|query|search|find|select|view|info|detail)/i.test(p))l='C';
          if(/(?:login|logout|token|auth|verify|register|password|pwd)/i.test(p))f='认证';else if(/(?:add|save|insert|create|new)/i.test(seg))f='新增';else if(/(?:delete|del|remove|destroy)/i.test(seg))f='删除';else if(/(?:update|modify|edit|change)/i.test(seg))f='更新';else if(/(?:export|download)/i.test(p))f='导出';else if(/(?:upload|import)/i.test(p))f='上传';else if(/(?:config|setting|role|permissions|menu)/i.test(seg))f='配置';else if(/(?:get|list|query|search|find|select|view|info|detail)/i.test(p))f='查询';
        }else{f='静态'}
        it.dataset._lv=l;if(!it.querySelector('.api-method'))it.insertAdjacentHTML('afterbegin','<span class="api-method '+m+'">'+m+'</span><span class="api-level '+l+'">'+l+'</span><span class="api-feature">'+f+'</span>');
      });
      var cw=sec.querySelector('.content-wrapper');if(cw){var lvOrder={A:0,B:1,C:2,D:3};var ftOrder={'认证':0,'新增':1,'更新':2,'删除':3,'上传':4,'导出':5,'批量':6,'审批':7,'转办':8,'配置':9,'操作':10,'查询':11,'静态':12};var sorted=Array.from(items).sort(function(a,b){return(lvOrder[a.dataset._lv]||4)-(lvOrder[b.dataset._lv]||4)||(ftOrder[a.querySelector('.api-feature')?.textContent]??13)-(ftOrder[b.querySelector('.api-feature')?.textContent]??13)||(a.dataset.path||a.textContent.trim()).localeCompare(b.dataset.path||b.textContent.trim())});sorted.forEach(function(it){cw.appendChild(it)})}
    }
    var hdr=sec.querySelector('.section-header');if(hdr&&!hdr.querySelector('.button-group')){var bg=document.createElement('div');bg.className='button-group';var cb=document.createElement('button');cb.className='copy-btn';cb.textContent='复制全部';cb.onclick=function(e){e.stopPropagation();var t=Array.from(sec.querySelectorAll('.item')).map(function(x){return getPath(x)}).filter(Boolean).join('\n');navigator.clipboard.writeText(t)};bg.appendChild(cb);hdr.appendChild(bg)}
  });
  // highValue — 用cleanPath防止标签污染
  var hv=el('highValueSection'),ah=el('authHintsSection');
  if(hv||ah){var apiN=0,creds=[],phones=[],emails=[],idcards=[],sensitive=[],admin=[],cookies=[],roles=[],rts=[];secs.forEach(function(sec){var sid=sec.dataset.sectionId||'';sec.querySelectorAll('.item').forEach(function(r){var p=r.dataset.path||cleanPath(r.textContent);if(/api/i.test(sid)){apiN++;if(/(\/admin\/|\/actuator|\/swagger|\/api-docs|\/debug\/|\/\.env|\/config\/|\/backup)/i.test(p))sensitive.push(p);if(/(\/admin|\/manage|\/system\/user)/i.test(p))admin.push(p)}if(/credential/i.test(sid))creds.push(cleanPath(r.textContent));if(/phone/i.test(sid))phones.push(r.dataset.path||cleanPath(r.textContent));if(/email/i.test(sid))emails.push(r.dataset.path||cleanPath(r.textContent));if(/idcard/i.test(sid))idcards.push(r.dataset.path||cleanPath(r.textContent));if(/cookie/i.test(sid))cookies.push(p.split('=')[0]);if(/role|perm|auth/i.test(p)&&p.startsWith('/'))roles.push(p);if(/login|admin|manage|system|monitor/i.test(p)&&!/audit/i.test(p)&&p.startsWith('/'))rts.push(p)})});
    if(hv){var items=[];if(sensitive.length)items.push({i:'T',l:'敏感路径',n:sensitive.length,d:sensitive.slice(0,3).join(' | '),c:'medium'});if(admin.length)items.push({i:'U',l:'管理后台',n:admin.length,d:admin.slice(0,3).join(' | '),c:'medium'});if(creds.length)items.push({i:'P',l:'硬编码凭证',n:creds.length,d:creds.slice(0,2).join(' | '),c:'high'});var pii=[];if(phones.length)pii.push('📱'+phones.length);if(emails.length)pii.push('📧'+emails.length);if(idcards.length)pii.push('🪪'+idcards.length);if(pii.length)items.push({i:'L',l:'个人信息',n:pii.join('+'),c:'high'});if(apiN)items.push({i:'A',l:'API总数',n:apiN,c:'info'});hv.innerHTML=items.map(function(it){return'<div class="hv-item hv-'+it.c+'"><span class="hv-icon">'+it.i+'</span><span class="hv-label">'+it.l+': </span><span class="hv-count">'+it.n+'</span>'+(it.d?'<span class="hv-detail">'+it.d+'</span>':'')+'</div>'}).join('')||''}
    if(ah){var g=document.createDocumentFragment();var add=function(title,list){if(!list.length)return;var d=document.createElement('div');d.className='ah-item';d.innerHTML='<b>'+title+':</b><br>'+list.map(function(x){return x}).join('<br>');g.appendChild(d)};add('鉴权Cookie',cookies.filter(function(k){return /token|auth|session|jwt|bearer|jsessionid/i.test(k)}));add('权限接口',roles);add('鉴权路由',rts);ah.innerHTML='';ah.appendChild(g)}
  }
},600);
})();
