/* 维度块状单选：点选是否真改了数据、收起是否生效、窄屏是否可读 */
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
const PORT = 9900 + Math.floor(Math.random() * 80);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-dbi-' + PORT), 'about:blank'], { stdio: 'ignore' });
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
  const out = {};

  for (const W of [1440, 900, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: W < 900 });
    await send('Page.navigate', { url }); await sleep(680);
    out[W] = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      go('annotate'); await w(280);
      var o = { W:${W} };

      /* 1. 块结构：红星 / 维度名 / 权重 / 三项选项 */
      var b0 = document.querySelector('.dvb-blk');
      o.hasStar = !!(b0 && b0.querySelector('.rq'));
      o.starTxt = b0 ? (b0.querySelector('.rq')||{}).textContent : null;
      o.dimName = b0 ? (b0.querySelector('.nm')||{}).textContent : null;
      o.weight  = b0 ? (b0.querySelector('.wt')||{}).textContent : null;
      o.nOpt    = b0 ? b0.querySelectorAll('.dvb-opt').length : 0;
      o.optTxt  = b0 ? [].slice.call(b0.querySelectorAll('.dvb-opt span')).map(function(e){return e.textContent;}) : [];
      o.nBlocks = document.querySelectorAll('.dvb-blk').length;
      o.whoLine = (document.querySelector('.dvb-who')||{}).textContent || null;

      /* 2. 点第一块的第 3 项（比基线差），看数据有没有真的变 */
      var row = curWS().rows[0];
      var before = row.dims[0].g;
      var opt = b0.querySelectorAll('.dvb-opt')[2];
      if (opt) opt.click();
      await w(200);
      var r2 = curWS().rows[0];
      o.click = { before: before, after: r2.dims[0].g, touched: !!r2.dims[0].t,
                  onClass: !!(document.querySelector('.dvb-blk .dvb-opt.on')) };

      /* 3. 收起 / 展开 */
      var btn = document.querySelector('.thfold');
      o.foldBtn = btn ? btn.textContent : null;
      if (btn) btn.click();
      await w(220);
      o.afterFold = { nBlocks: document.querySelectorAll('.dvb-blk').length,
                      nFlat: document.querySelectorAll('.dvf-i').length,
                      btn: (document.querySelector('.thfold')||{}).textContent,
                      rowH: document.querySelector('.at tbody tr.rmain') ?
                        Math.round(document.querySelector('.at tbody tr.rmain').getBoundingClientRect().height) : null };
      /* 展开回去 */
      var btn2 = document.querySelector('.thfold');
      if (btn2) btn2.click(); await w(200);
      o.backToBlocks = document.querySelectorAll('.dvb-blk').length;

      o.over = document.documentElement.scrollWidth > window.innerWidth + 1;
      return o;
    })()`);
    if (W === 390) {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(path.join(__dirname, 'shots', 'dimblock-' + W + '.png'), Buffer.from(shot.data, 'base64'));
    }
  }
  console.log(JSON.stringify(out, null, 1));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
