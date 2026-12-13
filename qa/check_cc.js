/* 量窄屏列编辑器 / 关键控件实际宽度：宽度 <60 基本就是一字一行了 */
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
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-cw-' + PORT), 'about:blank'], { stdio: 'ignore' });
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
  for (const W of [320, 375, 414, 560]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: W < 900 });
    await send('Page.navigate', { url }); await sleep(650);
    const r = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      go('schema'); await w(250);
      function wOf(sel){ var e=document.querySelector(sel); return e?Math.round(e.getBoundingClientRect().width):null; }
      function minOf(sel){ var es=[].slice.call(document.querySelectorAll(sel));
        if(!es.length) return null;
        return Math.round(Math.min.apply(null, es.map(function(e){return e.getBoundingClientRect().width;}))); }
      return {
        ccIn: minOf('.cc-list .cc-in'),
        ccSel: minOf('.cc-list .cc-sel'),
        ccBand: minOf('.cc-list .cc-band'),
        ccRow: wOf('.cc-list .cc-row'),
        tooNarrow: [].slice.call(document.querySelectorAll('.cc-list .cc-in,.cc-list .cc-sel,.cc-list .cc-band'))
          .filter(function(e){ return e.getBoundingClientRect().width < 58; }).length,
        total: document.querySelectorAll('.cc-list .cc-row').length
      };
    })()`);
    console.log(W, JSON.stringify(r));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
