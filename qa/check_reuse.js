/* 复用已有数据集：必须真的不新建表，并且任务指向那张表。
   查的是 WS.length 有没有变——不是查提示文案。
   「提示说复用了、实际又建了一张」和之前那些假成功是同一类问题。 */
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
const PORT = 9720 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless','--disable-gpu','--no-sandbox','--remote-debugging-port='+PORT,
  '--user-data-dir='+path.join(require('os').tmpdir(),'qa-reuse-'+PORT),'about:blank'],{stdio:'ignore'});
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

  for (const [W,H] of [[1440,900],[320,900]]) {
    await send('Emulation.setDeviceMetricsOverride',{width:W,height:H,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url:'file:///'+FILE.replace(/\\/g,'/')}); await sleep(700);

    /* ① 打开弹窗：默认应该是「新建一张表」 */
    const def = await js(`(function(){
      setRole('admin'); state.page='runs'; state.runOpen=false; render(); openNew();
      var sel=document.getElementById('newDS');
      return { hasSel:!!sel, value: sel?sel.value:'', opts: sel?sel.options.length:0,
               tip:(document.getElementById('dsTip')||{}).textContent||'' };
    })()`);
    console.log(W, '默认：', JSON.stringify(def));

    /* ② 选一张已有的表，然后建 */
    const r = await js(`(function(){
      var sel=document.getElementById('newDS');
      /* 选第一张真实表（index 1 之后，0 可能是占位） */
      sel.value='0'; state.newDS=0;
      refreshDSRow();
      var tip=(document.getElementById('dsTip')||{}).textContent||'';
      var n0=RUNS.length, w0=WS.length, targetName=WS[0].name, targetCols=WS[0].cols.length;
      state.newName='复用验证任务';
      doCreateRun();
      var run=RUNS[state.run], w=WS[run.wsIdx];
      return { tip:tip, runsDelta:RUNS.length-n0, wsDelta:WS.length-w0,
               wsIdx:run.wsIdx, sameTable: w && w.name===targetName,
               cols: w?w.cols.length:0, targetCols:targetCols,
               page:state.page, runOpen:state.runOpen,
               /* 任务名字段是 run.n，不是 run.t。早前这里写 run.t 一直打出空串，
                 没影响判定（判定看 name/wsDelta），但读日志的人会误以为任务没起名。 */
              runT: run?run.n:'', name: run?run.n:'',
               over: document.documentElement.scrollWidth-document.documentElement.clientWidth };
    })()`);
    console.log(W, '复用：', JSON.stringify(r));

    if (W===1440){
      /* 复用后停在表设计页，应该能看出「这是同一张表」 */
      const { result:{ data } } = await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(OUT,'reuse_schema_1440.png'), Buffer.from(data,'base64'));
      await js(`openNew();`); await sleep(200);
      const { result:{ data:d2 } } = await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(OUT,'reuse_dialog_1440.png'), Buffer.from(d2,'base64'));
    }
    await js(`(function(){ while(RUNS.length>6) RUNS.pop(); while(WS.length>3) WS.pop();
                 state.run=0; state.runOpen=false; state.ws=0; state.newDS=-1; })()`);
  }
  sock.close(); chrome.kill(); process.exit(0);
})().catch(e=>{ console.error(e); process.exit(1); });
