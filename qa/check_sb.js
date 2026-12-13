/* 真实浏览器交互验证：窄屏抽屉开合 / 手机顶栏标题 / 宽屏侧栏常驻 */
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const ws = require('ws');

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
const PORT = 9500 + Math.floor(Math.random() * 200);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-ix-' + PORT), 'about:blank'], { stdio: 'ignore' });

const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b)));
}).on('error', rej));

(async () => {
  let tabs = null;
  for (let i = 0; i < 60; i++) { try { tabs = await get('/json/list'); break; } catch (e) { await sleep(120); } }
  const sock = new ws(tabs.find(t => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0; const waiting = new Map();
  const send = (m, p) => new Promise(res => { const i = ++id; waiting.set(i, res); sock.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  await new Promise(r => sock.on('open', r));
  sock.on('message', m => { const o = JSON.parse(m); if (o.id && waiting.has(o.id)) { waiting.get(o.id)(o.result || o); waiting.delete(o.id); } });
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && r.exceptionDetails.exception.description);
    return r.result.value;
  };
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');
  const out = [];

  for (const W of [390, 900, 1280]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 844, deviceScaleFactor: 1, mobile: W < 900 });
    await send('Page.navigate', { url });
    await sleep(650);
    const r = await js(`(async function(){
      var wait=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      var sb=document.getElementById('sb'), mt=document.getElementById('mtop');
      var cs=getComputedStyle(sb), cm=getComputedStyle(mt);
      var o={ W:${W},
        mtTop: cm.display!=='none',
        sbPos: cs.position,
        mtopText: (document.getElementById('mtopT')||{}).textContent,
        sbLeftBefore: Math.round(sb.getBoundingClientRect().left),
        sbWidth: Math.round(sb.getBoundingClientRect().width)
      };
      // 打开抽屉（等过渡结束再量）
      toggleSb();
      await wait(320);
      o.sbLeftOpen = Math.round(sb.getBoundingClientRect().left);
      o.maskOn = document.getElementById('sbMask').classList.contains('on');
      // 点菜单里的页：应该自动收起
      go('runs');
      await wait(320);
      o.sbLeftAfterGo = Math.round(sb.getBoundingClientRect().left);
      o.maskAfterGo = document.getElementById('sbMask').classList.contains('on');
      o.mtopAfterGo = (document.getElementById('mtopT')||{}).textContent;
      // 内容宽度
      o.mainW = Math.round(document.getElementById('main').getBoundingClientRect().width);
      o.docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      return o;
    })()`);
    out.push(r);
  }
  console.log(JSON.stringify(out, null, 1));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
