/* 列编辑器表头与行是否逐格对齐：按真实 x 坐标比，不数子节点
   node .qa/check_align.js */
const path = require('path'); const { spawn } = require('child_process');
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
const PORT = 9200 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-al-' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  for (const W of [1440, 1100, 1024, 768, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(700);
    const r = await js(`(async function(){ var w=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
      setRole('admin'); switchWS(0); go('schema'); await w(320);
      function vis(el){ var b=el.getBoundingClientRect(); return b.width>0 && getComputedStyle(el).display!=='none'; }
      var out={W:${W}};
      [['cols','.cc-list.cols'],['dims','.cc-list.dims']].forEach(function(pair){
        var box=document.querySelector(pair[1]);
        if(!box){ out[pair[0]]='没有这块'; return; }
        var hd=box.querySelector('.cc-hd');
        var row=box.querySelector('.cc-row');
        if(!hd||!row){ out[pair[0]]='没有表头或行'; return; }
        /* 量 left **和 right**：只比 left 会把右对齐的格子误报成错位。
           「权重」后面那格是百分号（表头空占位宽 12、行里宽 16），它贴着输入框右边，
           右对齐 → left 天然差 5px，但 right 只差 1px（跟其他格的全局偏移一样）。
           用户看到的是百分号紧跟在输入框后，没毛病；报 5px 是判据在说假话。
           判据：left 或 right **有一边**对上就算对齐；真错位的话两边都会错，
           所以这条不会因为放宽而漏掉真的问题。
           注意这段是注入到浏览器里求值的**模板字符串内部**，正文里不能出现反引号，
           否则模板会提前结束——本轮真栽过：注释里写了个带反引号的百分号，
           报错却是 "Cannot read properties of undefined (reading 'value')"，
           看起来像 CDP 通信坏了，实际是表达式语法错、整条 evaluate 没返回 result。 */
        var pk=function(el){ return [].filter.call(el.children, vis).map(function(x){
          var b=x.getBoundingClientRect();
          return { l:Math.round(b.left), r:Math.round(b.right) };
        }); };
        var hk=pk(hd), rk=pk(row);
        var diffs=[]; var n=Math.min(hk.length,rk.length);
        for(var i=0;i<n;i++){
          var dl=Math.abs(hk[i].l-rk[i].l), dr=Math.abs(hk[i].r-rk[i].r);
          if(dl>2 && dr>2) diffs.push(i+':L'+dl+'/R'+dr);
        }
        /* 窄屏（≤390）下表头整块 display:none，这是设计——列编辑器在手机上换成卡片式，
           不是没渲染。这种情况 hdN=0、sameN=false 都是预期的，标出来免得看的人以为坏了。
           「元素不在 DOM 里」和「在但被隐藏」是两件事，这里明确报后者。 */
        var hdHidden = getComputedStyle(hd).display === 'none';
        out[pair[0]]={ hdN:hk.length, rowN:rk.length, sameN:hk.length===rk.length,
                       hdHidden:hdHidden, bad:diffs.slice(0,4) };
      });
      out.over = document.documentElement.scrollWidth > window.innerWidth + 1;
      return out;})()`);
    console.log(JSON.stringify(r));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
