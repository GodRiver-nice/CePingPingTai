/* 表头只剩列名一行：量吸附位置、表头高度、是否还有分区残留
   node .qa/check_thead.js */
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
const PORT = 9500 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-th-' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  for (const [W, H] of [[1440, 900], [1024, 768], [390, 780]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(680);
    const r = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      setRole('admin'); switchWS(0); state.run=0;state.runOpen=true;state.ws=RUNS[0].wsIdx;; go('annotate'); await w(330);
      var tbl = document.querySelector('.at');
      var thead = tbl.querySelector('thead');
      var rows = thead.querySelectorAll('tr');
      var h1 = thead.querySelector('th');
      var hb = h1 ? h1.getBoundingClientRect() : null;
      var wrap = document.querySelector('.atwrap');
      /* 表格滚动后，表头是否还吸附在 wrap 顶部（top:0 而不是 25px） */
      wrap.scrollTop = 160;
      await w(140);
      var hb2 = h1 ? h1.getBoundingClientRect() : null;
      var wb = wrap.getBoundingClientRect();
      var stuckAt = hb2 ? Math.round(hb2.top - wb.top) : null;
      wrap.scrollTop = 0;
      await w(80);

      /* 表头文本 = 列名，一列一格，不多不少 */
      var ths = [].map.call(thead.querySelectorAll('tr:first-child th'), function(x){return {k:x.getAttribute('data-k'), t:x.textContent.trim()};});
      var vis = visibleCols().map(function(c){return c.k;});

      return { W:${W}, H:${H},
        theadRows: rows.length,
        thCount: ths.length, colCount: vis.length,
        keysMatch: ths.map(function(x){return x.k;}).join(',') === vis.join(','),
        ths: ths.map(function(x){return x.t.slice(0,10);}).join('|'),
        anyBand: !!document.querySelector('.bandrow,.band-none,.bn'),
        headH: hb ? Math.round(hb.height) : 0,
        stuckAt: stuckAt,
        atwrapH: Math.round(wrap.getBoundingClientRect().height),
        firstRowH: (function(){var t=tbl.querySelector('tbody tr');return t?Math.round(t.getBoundingClientRect().height):0;})(),
        perScreen: (function(){var t=tbl.querySelector('tbody tr');if(!t)return 0;
          return Math.floor(wrap.clientHeight / t.getBoundingClientRect().height);})(),
        over: document.documentElement.scrollWidth > window.innerWidth + 1
      };})()`);
    console.log(JSON.stringify(r));
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, 'thead-' + W + '.png'), Buffer.from(shot.data, 'base64'));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
