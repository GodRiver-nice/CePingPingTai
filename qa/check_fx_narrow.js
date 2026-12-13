/* 专注模式在窄屏（手机/平板）下是否还能用：细条会不会撑破、表格会不会被压没
   node .qa/check_fx_narrow.js */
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
const PORT = 9700 + Math.floor(Math.random() * 80);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-fxn-' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  /* 手机竖屏 320/390、平板 768、笔记本窄窗 1024 */
  for (const [W, H] of [[320, 720], [390, 844], [768, 1024], [1024, 768]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(650);
    const r = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      state.run=0;state.runOpen=true;state.ws=RUNS[0].wsIdx;; go('annotate'); await w(280);
      setRole('admin'); state.run=0;state.runOpen=true;state.ws=RUNS[0].wsIdx;; go('annotate'); await w(200);
      enterFocus(); await w(360);
      var R=function(s){var e=document.querySelector(s);if(!e)return null;var b=e.getBoundingClientRect();
        return {w:Math.round(b.width),h:Math.round(b.height),r:Math.round(b.right),b:Math.round(b.bottom)};};
      var bar=document.querySelector('.fxbar');
      /* 细条内部有没有东西顶出去 */
      var spill=[];
      if(bar){ Array.prototype.forEach.call(bar.children,function(el){
        var bb=el.getBoundingClientRect();
        if(bb.right>window.innerWidth+1) spill.push((el.className||el.tagName)+' +'+Math.round(bb.right-window.innerWidth));
      }); }
      var o={
        W:${W}, H:${H},
        fxbar:R('.fxbar'),
        barScrollW: bar?bar.scrollWidth:0,
        spill:spill,
        atwrap:R('.atwrap'),
        docW:document.documentElement.scrollWidth,
        winW:window.innerWidth,
        over:document.documentElement.scrollWidth>window.innerWidth+1,
        exitVisible: (function(){var e=document.querySelector('.fx-exit');if(!e)return false;
          var b=e.getBoundingClientRect();return b.right<=window.innerWidth+1&&b.width>0;})(),
        /* 表格是不是至少还有一条完整 case 的高度 */
        rowsVisible: (function(){var t=document.querySelector('.at tbody tr.rmain');
          if(!t)return 0;return Math.floor(document.querySelector('.atwrap').clientHeight/t.getBoundingClientRect().height);})()
      };
      exitFocus(); await w(220);
      return o;})()`);
    console.log(JSON.stringify(r));
    /* 截图必须在还处于专注态时拍：上面已经 exitFocus 了，重新进去一次 */
    await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      setRole(${JSON.stringify('admin')}); state.run=0;state.runOpen=true;state.ws=RUNS[0].wsIdx;; go('annotate'); await w(200);
      enterFocus(); await w(320);
      document.querySelectorAll('.toast').forEach(function(t){t.remove();});
      return 1;})()`);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, 'fxn-' + W + '.png'), Buffer.from(shot.data, 'base64'));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
