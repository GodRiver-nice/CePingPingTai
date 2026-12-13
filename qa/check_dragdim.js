/* 维度也能拖：拖完标注台里维度块顺序要跟着变
   node .qa/check_dragdim.js */
const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');
const http = require('http'); const ws = require('ws');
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
const OUT = path.resolve(__dirname, 'shots');
const PORT = 9100 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-dd-' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));

(async () => {
  let tabs = null;
  for (let i = 0; i < 60; i++) { try { tabs = await get('/json/list'); break; } catch (e) { await sleep(120); } }
  const sock = new ws(tabs.find(t => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0; const Q = new Map();
  const send = (m, p) => new Promise(r => { const i = ++id; Q.set(i, r); sock.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  await new Promise(r => sock.on('open', r));
  sock.on('message', m => { const o = JSON.parse(m); if (o.id && Q.has(o.id)) { Q.get(o.id)(o.result || o); Q.delete(o.id); } });
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && r.exceptionDetails.exception.description); return r.result.value; };
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url }); await sleep(700);
  const r = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
    setRole('admin'); switchWS(0); setJudgeMode('dims'); go('schema'); await w(340);

    /* 只看第一条用例的维度块：标注台会把每条 case 的维度都渲染出来，
       取全集等于拿 18 行拼起来的串去比 */
    function dimsInAnnotate(){
      state.run=0;state.runOpen=true;state.ws=RUNS[0].wsIdx;; go('annotate'); var blks = document.querySelectorAll('.at tbody tr.rmain .dvb-blk .nm');
      var out = [].slice.call(blks, 0, defsBeforeLen).map(function(x){return x.textContent.trim();});
      go('schema'); return out;
    }
    var defsBefore = dimDefs().map(function(d){return d.n;});
    var defsBeforeLen = defsBefore.length;
    var annBefore = dimsInAnnotate();
    await w(300);

    /* 把第一个维度拖到最后一行 */
    var rows = document.querySelectorAll('.cc-list.dims .cc-row');
    var handle = rows[0].querySelector('.cc-drag');
    var r1 = rows[0].getBoundingClientRect();
    var rLast = rows[rows.length-1].getBoundingClientRect();
    function pe(t,y,el){ (el||document).dispatchEvent(new PointerEvent(t,{clientX:r1.left+6,clientY:y,
      bubbles:true,cancelable:true,pointerId:1,pointerType:'mouse',button:0,buttons:1})); }
    pe('pointerdown', r1.top+r1.height/2, handle);
    await w(40);
    pe('pointermove', r1.top+r1.height/2+8);
    await w(40);
    pe('pointermove', rLast.top+rLast.height*0.8);
    await w(60);
    pe('pointerup', rLast.top+rLast.height*0.8);
    await w(340);

    var defsAfter = dimDefs().map(function(d){return d.n;});
    var annAfter = dimsInAnnotate();
    var row0 = curWS().rows[0];
    var rowOrder = row0 ? row0.dims.map(function(x){return x.n;}) : [];

    return {
      defsBefore: defsBefore.join(','),
      defsAfter: defsAfter.join(','),
      defsChanged: defsBefore.join(',') !== defsAfter.join(','),
      annBefore: annBefore.join(','),
      annAfter: annAfter.join(','),
      annFollowed: annBefore.join(',') !== annAfter.join(',') && annAfter.join(',') === defsAfter.join(','),
      rowFollowed: rowOrder.join(',') === defsAfter.join(','),
      firstMovedToEnd: defsAfter[defsAfter.length-1] === defsBefore[0]
    };})()`);
  console.log(JSON.stringify(r, null, 1));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 'dragdim.png'), Buffer.from(shot.data, 'base64'));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
