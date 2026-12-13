/* 「从空白开始」必须真的建出一张 0 列 0 维度的表，并且落到表设计页。
   以前「套用模板」和「新建评测」都出现过「提示说建好了、实际什么都没变」，
   所以这里查的是数量变化 + 落点，不是查提示文案。 */
const path = require('path'); const { spawn } = require('child_process');
const http = require('http'); const ws = require('ws'); const fs = require('fs');
function __resolveExe(){
  const fs=require('fs'), path=require('path'), os=require('os');
  if(process.env.CHROME_EXE && fs.existsSync(process.env.CHROME_EXE)) return process.env.CHROME_EXE;
  const cands=[];
  const caches=[path.join(os.homedir(),'Library/Caches/ms-playwright'),
                path.join(os.homedir(),'.cache/ms-playwright'),
                path.join(os.homedir(),'AppData/Local/ms-playwright')];
  for(const c of caches){
    if(!fs.existsSync(c)) continue;
    for(const d of fs.readdirSync(c)){
      if(!d.startsWith('chromium_headless_shell')) continue;
      cands.push(
        path.join(c,d,'chrome-mac','headless_shell'),
        path.join(c,d,'chrome-win','chrome-headless-shell.exe'),
        path.join(c,d,'chrome-linux','headless_shell')
      );
    }
  }
  cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
             '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
             'C:/Program Files/Google/Chrome/Application/chrome.exe');
  for(const p of cands){ try{ if(fs.existsSync(p)) return p; }catch(e){} }
  throw new Error('找不到可用浏览器，请设置 CHROME_EXE 环境变量');
}
const EXE = __resolveExe();
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const OUT = path.join(__dirname, 'shots'); if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);
const PORT = 9680 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless','--disable-gpu','--no-sandbox','--remote-debugging-port='+PORT,
  '--user-data-dir='+path.join(require('os').tmpdir(),'qa-blank-'+PORT),'about:blank'],{stdio:'ignore'});
const get = p => new Promise((res,rej)=>http.get({host:'127.0.0.1',port:PORT,path:p},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res(JSON.parse(b)));}).on('error',rej));

(async () => {
  let tabs=null;
  for(let i=0;i<60;i++){ try{ tabs=await get('/json/list'); break; }catch(e){ await sleep(150); } }
  const sock = new ws(tabs.find(t=>t.type==='page').webSocketDebuggerUrl,{perMessageDeflate:false});
  await new Promise((res,rej)=>{ sock.on('open',res); sock.on('error',rej); });
  let id=0; const Q=new Map();
  sock.on('message', m => { const o=JSON.parse(m); if(o.id&&Q.has(o.id)){ Q.get(o.id)(o); Q.delete(o.id); } });
  const send=(method,params={})=>new Promise(r=>{ const i=++id; Q.set(i,r); sock.send(JSON.stringify({id:i,method,params})); });
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => { const r = await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
    if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0,400));
    return r.result&&r.result.result?r.result.result.value:undefined; };

  for (const [W,H] of [[1440,900],[320,700]]) {
    await send('Emulation.setDeviceMetricsOverride',{width:W,height:H,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url:'file:///'+FILE.replace(/\\/g,'/')}); await sleep(700);

    /* ① 点「从空白开始」，看高亮是否切过去、名字是否跟着变 */
    const pick = await js(`(function(){
      setRole('admin'); state.page='runs'; state.runOpen=false; render(); openNew();
      var n0=RUNS.length;
      var b=document.querySelector('.npick-blank');
      b.click();
      var inp=document.getElementById('newName');
      return { on: b.classList.contains('on'),
               tplCardsOn: [].filter.call(document.querySelectorAll('.npick-c'),function(e){return e.classList.contains('on');}).length,
               name: inp?inp.value:'', hint:(document.querySelector('.nnew-foot .hint')||{}).textContent||'',
               runsDelta: RUNS.length-n0, page: state.page };
    })()`);
    console.log(W, '选中空白：', JSON.stringify(pick));

    /* ② 真的建，查列数/维度/落点 */
    const made = await js(`(function(){
      var n0=RUNS.length, w0=WS.length;
      doCreateRun();
      var r=RUNS[state.run], w=WS[r.wsIdx];
      return { runsDelta:RUNS.length-n0, wsDelta:WS.length-w0, page:state.page,
               cols:w.cols.length, dims:(DIM_DEF[w.id]||[]).length, rows:w.rows.length,
               scale:w.scale, name:r.n, t:r.t,
               over: document.documentElement.scrollWidth-document.documentElement.clientWidth,
               /* 表设计页面上「加一列」的按钮必须还在，否则空表没法往下走 */
               hasAddCol: !!(document.querySelector('[onclick*="addCol"]') ||
                             document.body.textContent.indexOf('加一列')>=0 ||
                             document.body.textContent.indexOf('添加列')>=0) };
    })()`);
    console.log(W, '建完：', JSON.stringify(made));

    if (W===1440) {
      const { result:{ data } } = await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(OUT,'blank_schema_1440.png'), Buffer.from(data,'base64'));
      /* 回到弹窗再拍一张，确认选中态的样子 */
      await js(`openNew();`);
      await sleep(200);
      const { result:{ data:d2 } } = await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(OUT,'blank_dialog_on_1440.png'), Buffer.from(d2,'base64'));
    }
    await js(`(function(){ while(RUNS.length>6) RUNS.pop(); while(WS.length>3) WS.pop();
                 state.run=0; state.runOpen=false; state.ws=0; })()`);
  }
  sock.close(); chrome.kill(); process.exit(0);
})().catch(e=>{ console.error(e); process.exit(1); });
