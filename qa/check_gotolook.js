/* 跳回标注台的真效果：目标行是否真的在视口里、是否真的变成高亮色
   （jsdom 只有结构，没有布局和颜色，必须真浏览器）
   node .qa/check_gotolook.js */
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
const FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..', '评测平台Demo.html');
const PORT = 9800 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-gl-' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));

let fails = 0;
const t = (name, fn) => {
  let r; try { r = fn(); } catch (e) { r = '抛错：' + e.message; }
  if (r === true) console.log('✓ ' + name);
  else { fails++; console.log('✗ ' + name + '  → ' + r); }
};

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

  for (const W of [1440, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 760, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(800);
    console.log('\n--- W=' + W + ' ---');

    /* 跳到一个行号靠后的样本，才测得出"滚动"这一步 */
    const r = await js(`(function(){
      setRole('admin');
      var rows = WS[0].rows || [];
      if (rows.length < 3) return {err:'行数不足'};
      var target = rows[rows.length - 1].id;      /* 最后一行：不滚就一定在视口外 */
      /* 先把页面滚到底，制造"跳过去之前不在那儿" */
      window.scrollTo(0, 0);
      gotoCaseRun(0, target);
      var el = document.getElementById('row-' + target);
      if (!el) return {target:target, err:'页面上没有这一行'};
      var b = el.getBoundingClientRect();
      var td = el.querySelector('td');
      var cs = td ? getComputedStyle(td) : null;
      return {target:target, page:state.page, active:state.active,
              top:Math.round(b.top), bottom:Math.round(b.bottom), vh:window.innerHeight,
              inView: b.top >= 0 && b.bottom <= window.innerHeight,
              bg: cs ? cs.backgroundColor : null,
              shadow: cs ? cs.boxShadow : null,
              hasFlash: el.classList.contains('row-flash')};
    })()`);
    console.log(JSON.stringify(r));
    if (r.err) { console.log('✗ ' + r.err); fails++; continue; }

    t(`[${W}] 落在标注台`, () => r.page === 'annotate' || `落在 ${r.page}`);
    t(`[${W}] 目标行在视口内（不是"跳了但没看到"）`, () => {
      if (r.inView) return true;
      /* 行比视口还高时要求 top 在视口内即可 */
      return (r.top >= 0 && r.top < r.vh) || `行 top=${r.top} bottom=${r.bottom} 视口高=${r.vh}`;
    });
    t(`[${W}] 目标行有可见的标记（不是只有 class）`, () => {
      /* 设计改过：不再刷整行背景（那会把图片/按钮/输入框一起染黄），
         改成上下描边 + 左侧竖条。所以这里查 box-shadow 里有没有那个橙色。
         #E8A33D = rgb(232, 163, 61) */
      const s = (r.shadow || '').toLowerCase();
      return /rgb\(232,\s*163,\s*61\)/.test(s) || `目标行没有描边标记，box-shadow=${s || '(空)'}`;
    });
    t(`[${W}] 目标行没有被整片染色（单元格底色保持不变）`, () => {
      /* 这条是防回退的：上一版用 background!important 给整行上色，
         截图里图片和按钮全变米黄。现在必须是透明/原有底色。
         rgba(0, 0, 0, 0) 和 transparent 都算"没染色"。 */
      const bg = (r.bg || '').toLowerCase();
      return bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent' || bg === ''
        || `单元格被染色了：${bg}`;
    });
    t(`[${W}] 高亮 class 挂上了`, () => r.hasFlash || '没有 row-flash');
  }

  console.log('\n' + (fails ? `${fails} 项失败` : '全部通过'));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
