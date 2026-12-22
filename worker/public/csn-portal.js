(function(){
var B=location.origin;
var loginView=document.getElementById('loginView');
var portalView=document.getElementById('portalView');
var loginForm=document.getElementById('loginForm');
var msg=document.getElementById('msg');
var loginBtn=document.getElementById('loginBtn');
var currentPage=null;

function J(u){return fetch(u).then(function(r){return r.json()})}
function E(s){return s?String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'):''}

function getCsnCookie(){return localStorage.getItem('csn_cookie')}
function setCsnCookie(c){localStorage.setItem('csn_cookie',c)}
function clearCsnCookie(){localStorage.removeItem('csn_cookie')}

function authFetch(u){
  var ck=getCsnCookie();
  return fetch(u,{headers:{'X-CSN-Cookie':ck||''}}).then(function(r){return r.json()})
}

function checkAuth(){
  var ck=getCsnCookie();
  if(ck){
    authFetch(B+'/api/csn/me').then(function(d){
      if(d.user){showPortal(d.user)}
      else if(d.error){showUnavailable(d.error)}
      else{clearCsnCookie();tryAutoLogin()}
    }).catch(function(){showUnavailable('連線失敗，請重新整理後再試')})
  }else{
    tryAutoLogin()
  }
}

function tryAutoLogin(){
  showLogin();
  fetch(B+'/api/csn/auto-login').then(function(r){return r.json()}).then(function(d){
    if(d.ok&&d.cookie){
      setCsnCookie(d.cookie);
      showPortal(d.info)
    }
  }).catch(function(){})
}

// The portal is unreachable, not logged out: keep the session for the next try.
function showUnavailable(text){showLogin();msg.textContent=text;msg.className='msg err'}

function showLogin(){loginView.style.display='';portalView.style.display='none'}

function showPortal(u){
  loginView.style.display='none';
  portalView.style.display='';
  var name=u['姓名']||u.studentId||'';
  document.getElementById('portalStudent').textContent=name;
  document.getElementById('welcomeName').textContent='歡迎，'+E(name);
  var info=[];
  if(u['班級'])info.push('班級：'+u['班級']);
  if(u['座號'])info.push('座號：'+u['座號']);
  if(u['學號'])info.push('學號：'+u['學號']);
  document.getElementById('welcomeInfo').textContent=info.join(' | ');
}

loginForm.onsubmit=function(e){
  e.preventDefault();
  var sid=document.getElementById('studentId').value.trim();
  var pwd=document.getElementById('password').value.trim();
  if(!sid||!pwd){msg.textContent='請填寫學號與身分證字號';msg.className='msg err';return}
  msg.textContent='登入中...';msg.className='msg';loginBtn.disabled=true;
  fetch(B+'/api/csn/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({studentId:sid,password:pwd})})
  .then(function(r){return r.json().then(function(d){return{ok:r.ok,data:d}})})
  .then(function(r){
    if(r.ok){
      setCsnCookie(r.data.cookie);
      msg.textContent='登入成功！';msg.className='msg ok';
      setTimeout(function(){showPortal(r.data.info)},500)
    }else{
      msg.textContent=r.data.error||'登入失敗';msg.className='msg err';loginBtn.disabled=false
    }
  }).catch(function(){msg.textContent='連線失敗';msg.className='msg err';loginBtn.disabled=false})
};

document.querySelector('.sidebar nav').addEventListener('click',function(e){
  var a=e.target.closest('a[data-page]');
  if(!a)return;
  e.preventDefault();
  var page=a.dataset.page;
  if(page==='logout'){
    clearCsnCookie();
    location.reload();
    return
  }
  document.querySelectorAll('.sidebar nav a').forEach(function(x){x.classList.remove('on')});
  a.classList.add('on');
  if(page==='welcome'){
    document.getElementById('pg-welcome').classList.add('active');
    document.getElementById('pg-content').classList.remove('active');
    return
  }
  document.getElementById('pg-welcome').classList.remove('active');
  document.getElementById('pg-content').classList.add('active');
  loadPage(page)
});

function loadPage(page){
  currentPage=page;
  var body=document.getElementById('contentBody');
  body.innerHTML='<div class="ld"><div class="sp"></div></div>';
  authFetch(B+'/api/csn/'+page).then(function(d){
    if(currentPage!==page)return;
    if(d.html){body.innerHTML=renderPage(d.html)}
    else{body.innerHTML='<div class="err">'+E(d.error||'無資料')+'</div>'}
  }).catch(function(){if(currentPage===page)body.innerHTML='<div class="err">載入失敗，請稍後再試</div>'})
}

function renderPage(html){
  var tables=html.match(/<table[^>]*>[\s\S]*?<\/table>/gi);
  if(!tables||!tables.length){
    var bodyMatch=html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if(bodyMatch){
      var inner=bodyMatch[1];
      inner=inner.replace(/<script[\s\S]*?<\/script>/gi,'');
      inner=inner.replace(/<form[^>]*>/gi,'').replace(/<\/form>/gi,'');
      return '<div class="raw-content">'+inner+'</div>'
    }
    return '<div class="err">無內容</div>'
  }
  var h='';
  tables.forEach(function(tbl){
    var rows=tbl.match(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)||[];
    h+='<table class="grade-table">';
    rows.forEach(function(row,ri){
      var cells=row.match(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)||[];
      h+='<tr>';
      cells.forEach(function(cell){
        // Check for form elements - make read-only
        if(/<(select|input|textarea)/i.test(cell)){
          var sel=cell.match(/<select[^>]*>[\s\S]*?<\/select>/i);
          if(sel){h+='<td><select disabled>'+sel[0].replace(/<select/,'<select')+'</select></td>';return}
          var inp=cell.match(/<input[^>]*>/i);
          if(inp){h+='<td><input disabled>'+inp[0]+'</td>';return}
          var ta=cell.match(/<textarea[^>]*>[\s\S]*?<\/textarea>/i);
          if(ta){h+='<td><textarea disabled>'+ta[0]+'</textarea></td>';return}
        }
        var content=stripTags(cell).trim();
        if(!content||/^[\s　]*$/.test(content)){h+='<td></td>';return}
        var isTh=/<th/i.test(cell);
        var cls='';
        var num=content.match(/(\d+\.?\d*)/);
        if(num){
          var v=parseFloat(num[1]);
          if(v<60)cls='grade-fail';
          else if(v<70)cls='grade-makeup';
          else cls='grade-pass'
        }
        if(ri===0||isTh)h+='<th>'+E(content)+'</th>';
        else h+='<td class="'+cls+'">'+E(content)+'</td>'
      });
      h+='</tr>'
    });
    h+='</table>'
  });
  return h
}

function stripTags(html){
  return html.replace(/<br\s*\/?>/gi,'\n').replace(/<(select|input|textarea)[^>]*>[\s\S]*?<\/\1>/gi,'[輸入]').replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').trim()
}

checkAuth();

})();
