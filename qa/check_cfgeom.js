/* 判定配置块与 AI 关闭态在窄屏下的几何检查（真浏览器）
   node .qa/check_cfgeom.js
   只查用户看得见的三件事：
   ① 有没有横向溢出（顶出屏幕）
   ② 输入框里的地址有没有被截断（220px 那次的教训）
   ③ 分段控件在窄屏折行后，按钮有没有互相压住 / 文字被切 */
const path = require('path'), { spawn } = require('child_process');
const http = require('http'), ws = require('ws');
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
const PORT = 9700 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-cg-' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));

let fails = 0;
const t = (n, f) => { let r; try { r = f(); } catch (e) { r = '抛错：' + e.message; }
  if (r === true) console.log('✓ ' + n); else { fails++; console.log('✗ ' + n + '  → ' + r); } };

(async () => {
  let tabs = null;
  for (let i = 0; i < 80; i++) { try { tabs = await get('/json/list'); break; } catch (e) { await sleep(120); } }
  const sock = new ws(tabs.find(t => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0; const Q = new Map();
  const send = (m, p) => new Promise(r => { const i = ++id; Q.set(i, r); sock.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  await new Promise(r => sock.on('open', r));
  sock.on('message', m => { const o = JSON.parse(m); if (o.id && Q.has(o.id)) { Q.get(o.id)(o.result || o); Q.delete(o.id); } });
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || 'fail');
    return r.result.value;
  };
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');

  for (const W of [1440, 1024, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: W < 500 });
    await send('Page.navigate', { url }); await sleep(780);
    await js(`localStorage.clear(); 1`);
    await send('Page.navigate', { url }); await sleep(780);
    /* 窄屏侧栏是抽屉，整块在视口外；先关掉抽屉再量，否则量的是看不见的东西 */
    await js(`state.runOpen=true; openRun(0); setJudgeCfg('enabled', true); go('schema'); 1`);
    await sleep(420);

    const g = await js(`(function(){
      var card = document.querySelector('.card:has(.jc-top)');
      if (!card) return { err: '找不到判定配置块' };
      var r = card.getBoundingClientRect();
      var page = { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
      /* 输入框：文字是否超出可视宽度。scrollWidth > clientWidth 就是被截了。
         **容差要 2px 不是 1px**：输入框有 1px 边框，实测 390 下两端都是 298，
         差 0 却因为容差写成 +1 被算成"298 > 298"→ 误报。
         判据宁可用"明显大于"，因为真要截断时差值是几十像素
         （实测 220px 宽时 scrollWidth 297 vs clientWidth 218，差 79）。
         注意：这段注释在**模板字符串里面**，不能出现反引号 —— 会让模板提前闭合，
         报出来的是 "1 is not a function" 这种完全指不到位置的错。 */
      var ep = card.querySelector('.jc-txt.wide') || card.querySelector('.jc-txt');
      var epClipped = ep ? (ep.scrollWidth > ep.clientWidth + 2) : null;
      /* 分段控件里的按钮：文字有没有溢出按钮本身 */
      var segBad = [];
      [].slice.call(card.querySelectorAll('.jc-seg button')).forEach(function(b){
        if (b.scrollWidth > b.clientWidth + 1) segBad.push(b.textContent.trim());
      });
      /* 控件区：**查"内容有没有被裁"，而不是"高度是否相等"。**
         第一版写"各行高度一致"，实测 24/27/28/30 四种 —— 那是控件类型的
         固有差（数字框 / 文本输入框 / 带按钮的输入框 / 分段控件），
         要求它们等高等于要求不同控件长成一模一样，这条断言永远红且无意义。
         第二版改成"高度不超 40"，反向验证 #3 又抓不住：给 .jc-c 加
         height:18px + overflow:hidden 后，**高度反而更小**（18 < 40），
         断言照样绿，而 9 个控件区的内容全被切掉了 6px。
         真正的判据是 scrollHeight > clientHeight —— 内容装不下才叫裁。
         这个量不管你把高度改大还是改小、改成定值还是 auto，都成立。 */
      var cs = [].slice.call(card.querySelectorAll('.jc-c'));
      var clipped = cs.filter(function(e){ return e.scrollHeight > e.clientHeight + 1; })
        .map(function(e){ return (e.scrollHeight - e.clientHeight) + 'px'; });
      var tall = cs.map(function(e){ return Math.round(e.getBoundingClientRect().height); })
        .filter(function(h){ return h > 40; });
      /* 按钮右缘是否对齐（右对齐的格子，任一边对上即算对齐） */
      var rights = [].slice.call(card.querySelectorAll('.jc-c')).map(function(e){
        return Math.round(e.getBoundingClientRect().right); });
      var rmin = Math.min.apply(null, rights), rmax = Math.max.apply(null, rights);
      return {
        err: null,
        cardW: Math.round(r.width),
        hOver: page.sw > page.cw + 1, sw: page.sw, cw: page.cw,
        epClipped: epClipped, epScrollW: ep ? ep.scrollWidth : null, epClientW: ep ? ep.clientWidth : null,
        segBad: segBad, rowHeights: tall, clipped: clipped, clippedN: clipped.length,
        rightSpread: rmax - rmin,
        segCount: card.querySelectorAll('.jc-seg').length
      };
    })()`);

    t('[' + W + '] 判定配置块存在', () => !g.err || g.err);
    t('[' + W + '] 页面没有横向溢出', () => (!g.hOver) || ('scrollWidth ' + g.sw + ' > clientWidth ' + g.cw));
    t('[' + W + '] API 地址在输入框里没被截断（完整路径可见）',
      () => (g.epClipped === false) || ('scrollWidth ' + g.epScrollW + ' > clientWidth ' + g.epClientW
        + '，被截了。地址的路径部分是最关键的信息'));
    t('[' + W + '] 分段控件的按钮文字没被切（每个按钮自己装得下）',
      () => (g.segBad.length === 0) || ('这些按钮文字溢出：' + JSON.stringify(g.segBad)));
    t('[' + W + '] 控件区内容没被裁（scrollHeight 不超过 clientHeight）',
      () => (g.clippedN === 0) || (g.clippedN + ' 个控件区的内容被切掉了：' + JSON.stringify(g.clipped)
        + '。高度给死 / 折行都会这样，量 scrollHeight 才看得出来'));
    t('[' + W + '] 控件区没有哪一行被挤成两行（单行高度不超 40px）',
      () => (g.rowHeights.length === 0) || ('这些行高得异常：' + JSON.stringify(g.rowHeights)));
    t('[' + W + '] 右侧控件整体右对齐（左右任一边对上即算对齐）',
      () => (g.rightSpread <= 2) || ('右缘最大差 ' + g.rightSpread + 'px'));
    t('[' + W + '] 页面上确实有多组分段控件（不是只渲染了总开关一组）',
      () => (g.segCount >= 5) || ('只有 ' + g.segCount + ' 组'));
  }

  console.log('\n=== ' + (fails ? ('失败 ' + fails + ' 项') : '全部通过') + ' ===');
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); console.log(e.stack); process.exit(1); });
