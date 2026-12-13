/* 列编辑器：分区已撤、拖动排序可用的真实浏览器体检
   node .qa/check_drag.js */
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
const PORT = 9400 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-dr-' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  for (const W of [1440, 1024, 768, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(700);
    const r = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      setRole('admin'); switchWS(0); go('schema'); await w(300);

      /* 1. 分区下拉没了、表头没有「分区」栏 */
      var hasBand = !!document.querySelector('.cc-band');
      var hdTxt = [].map.call(document.querySelectorAll('.cc-list.cols .cc-hd span'),function(x){return x.textContent.trim();});

      /* 2. 每行的格子数对得上网格列数（对不上就会错位）。
         注意：窄屏下「宽度」输入框是 display:none 但仍是子节点，
         所以要比"可见子节点数"，不是 children.length。
         逐格 x 坐标的对齐由 check_align.js 负责，这里只做粗筛。 */
      var row0 = document.querySelector('.cc-list.cols .cc-row');
      var visKids = row0 ? [].filter.call(row0.children, function(x){
        return x.getBoundingClientRect().width > 0 && getComputedStyle(x).display !== 'none';
      }).length : 0;
      var cols = row0 ? getComputedStyle(row0).gridTemplateColumns : '';
      var nCols = cols && cols !== 'none' ? cols.split(' ').filter(Boolean).length : 0;

      /* 3. 拖动柄可见、删除按钮在 */
      var drag = document.querySelector('.cc-list.cols .cc-drag');
      var db = drag ? drag.getBoundingClientRect() : null;
      var del = document.querySelector('.cc-list.cols .cc-b.del');

      /* 4. 真的拖一次：把第 1 行拖到第 4 行位置 */
      var before = curWS().cols.map(function(c){return c.t;});
      var rows = document.querySelectorAll('.cc-list.cols .cc-row');
      var h1 = rows[0].querySelector('.cc-drag');
      var r1 = rows[0].getBoundingClientRect();
      var r4 = rows[3].getBoundingClientRect();
      function pe(type, y, el){
        var e = new PointerEvent(type, {clientX: r1.left+6, clientY: y, bubbles:true, cancelable:true,
          pointerId:1, pointerType:'mouse', button:0, buttons:1});
        (el||document).dispatchEvent(e);
      }
      pe('pointerdown', r1.top + r1.height/2, h1);
      await w(30);
      pe('pointermove', r1.top + r1.height/2 + 6);
      await w(30);
      pe('pointermove', r4.top + r4.height*0.75);
      await w(30);
      pe('pointerup', r4.top + r4.height*0.75);
      await w(260);
      var after = curWS().cols.map(function(c){return c.t;});

      /* 5. 拖完顺序要和页面上的 DOM 一致 */
      var domKeys = [].map.call(document.querySelectorAll('.cc-list.cols .cc-row'),function(r){return r.getAttribute('data-k');});
      var dataKeys = curWS().cols.map(function(c){return c.k;});

      return { W:${W},
        hasBandSelect: hasBand, hd: hdTxt.join('/'),
        kids: visKids, gridCols: nCols, alignOk: visKids === nCols,
        dragVisible: !!(db && db.width > 6 && db.height > 10),
        dragCursor: drag ? getComputedStyle(drag).cursor : '',
        hasDelBtn: !!del,
        before: before.join(','), after: after.join(','),
        reordered: before.join(',') !== after.join(','),
        domMatchesData: domKeys.join(',') === dataKeys.join(','),
        rowsNow: document.querySelectorAll('.cc-list.cols .cc-row').length,
        over: document.documentElement.scrollWidth > window.innerWidth + 1
      };})()`);
    console.log(JSON.stringify(r));
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, 'drag-' + W + '.png'), Buffer.from(shot.data, 'base64'));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
