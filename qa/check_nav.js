/* v40 真浏览器核对：任务条 + 侧栏分组 + 列表当前行。
   为什么必须真浏览器：任务条是 flex-wrap 横排，折成几行、任务名有没有被省略号截掉、
   任务条有没有超出版心右边界 —— 这些 jsdom 全量不出来。 */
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
const PORT = 9500 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-nav' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b)));
}).on('error', rej));

(async () => {
  let tabs = null;
  for (let i = 0; i < 60; i++) { try { tabs = await get('/json/list'); break; } catch (e) { await sleep(120); } }
  const sock = new ws(tabs.find(t => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0; const Q = new Map();
  const send = (m, p) => new Promise(r => { const i = ++id; Q.set(i, r); sock.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  await new Promise(r => sock.on('open', r));
  sock.on('message', m => { const o = JSON.parse(m); if (o.id && Q.has(o.id)) { Q.get(o.id)(o.result || o); Q.delete(o.id); } });
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && r.exceptionDetails.exception.description);
    return r.result.value;
  };
  const url = 'file:///' + FILE.replace(/\\/g, '/').replace(/^\/+/, '');

  const results = [];
  for (const [W, H] of [[1440, 900], [1024, 768], [768, 900], [390, 780], [320, 700]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(650);
    const o = await js(`(function(){
      setRole('admin');
      RUNS.forEach(function(r){ r.blind=false; });
      openRun(3);                        /* 进 Agent 退款链路：annotate */
      var bar = document.querySelector('.runbar');
      var main = document.getElementById('main');
      var R = function(e){ return e ? e.getBoundingClientRect() : null; };
      var mb = R(main), bb = R(bar);
      /* 子项底边去重 → 折了几行。用 bottom 不用 top：字号不同基线会差 1~2px */
      /* 分隔线 .rb-sep 是 1px 高的小竖线，底边天然和别人不同；
         它不算「一行内容」。同理 .rb-prog 进度条是 5px。把这些排除，
         否则永远测出好几行 —— 第一版就是这么误报的。 */
      var kids = bar ? [].filter.call(bar.children, function(c){
        if (getComputedStyle(c).display === 'none') return false;
        if (c.classList.contains('rb-sep')) return false;
        return true;
      }) : [];
      /* 数折行不能用「子项底边去重」：同一行里 align-items:center 会把
         不同高度的元素垂直居中，底边天然不一样（进度条 5px、文字 18px）。
         正确的判法是看容器自己长高了没有：单行时高度固定，
         一旦折行高度就成倍增长。用「每条内容行约 22px」倒算行数。 */
      var contentH = bar ? R(bar).height - 16 /* 上下 padding 8+8 */ : 0;
      var rows1 = bar ? Math.max(1, Math.round(contentH / 22)) : 0;
      var backEl = bar && bar.querySelector('.rb-back');
      var nameEl = bar && bar.querySelector('.rb-name');
      /* 任务名是否被省略号截掉：截了说明侧栏/窄屏下名字读不全 */
      var nameTrunc = nameEl ? (nameEl.scrollWidth > nameEl.clientWidth + 1) : false;
      return {
        barH: bar ? Math.round(bb.height) : 0,
        barRows: rows1,
        barOver: bar ? Math.round(bb.right - mb.right) : 0,
        /* 两者是否在同一视觉行：用垂直区间是否有交集判断，
           不用 top 相等 —— 按钮有边框、文字没有，top 天然差 1~2px */
        sameRow: (backEl && nameEl) ? !(R(backEl).bottom <= R(nameEl).top || R(nameEl).bottom <= R(backEl).top) : null,
        nameTrunc: nameTrunc,
        nameW: nameEl ? Math.round(R(nameEl).width) : 0,
        pageOver: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        navGroups: [].map.call(document.querySelectorAll('#nav .nav-g'), function(e){ return e.textContent.trim(); }),
        navItems: document.querySelectorAll('#nav .nav-i').length,
        /* v42：侧栏任务名不再是一个 74px 的小标签（.nav-run），
           改由作用域标题独占一行（.nav-scope-n）。两者都靠 ellipsis 兜断，
           所以「有没有被截掉」这项检查照旧有意义，只是换了容器。 */
        navRun: (document.querySelector('#nav .nav-scope-n') || {}).textContent || '',
        navRunTrunc: (function(){ var e = document.querySelector('#nav .nav-scope-n'); return e ? e.scrollWidth > e.clientWidth + 1 : false; })(),
        /* v43：分组标题已删，改成数真正该有的东西——带编号的步骤。
           .nav-g-flow 这个类不存在了，继续数它只会恒为 0 然后永远报错。 */
        navSteps: document.querySelectorAll('#nav .nav-n').length,
        /* 进了任务之后，这些词不该在侧栏里出现 */
        navGlobalLeak: ['从这里开始','评测模板'].filter(function(x){
          var el = document.getElementById('nav');
          return el && el.textContent.indexOf(x) >= 0;
        })
      };
    })()`);

    /* annotate → report → badcase 三页的任务条高度与条数（同一任务，勾应一致） */
    const perPage = {};
    for (const p of ['annotate', 'report', 'badcase']) {
      perPage[p] = await js(`(function(){
        go('${p}');
        var bar = document.querySelector('.runbar');
        var rail = [].map.call(document.querySelectorAll('.rail-i'), function(e){
          return (e.classList.contains('done') ? 'd' : (e.classList.contains('on') ? 'o' : '-')); }).join('');
        return { h: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
                 txt: (bar ? bar.textContent : '').replace(/\\s+/g,' ').trim().slice(0, 46),
                 rail: rail,
                 over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      })()`);
    }

    /* 列表页的当前行 */
    const list = await js(`(function(){
      state.page='runs'; render();
      var tr = document.querySelector('.tbl tbody tr.run-cur');
      if(!tr) return { found:false };
      var td = tr.children[0];
      return { found:true, flag: !!td.querySelector('.curflag'),
               rowH: Math.round(tr.getBoundingClientRect().height),
               nameTxt: td.textContent.replace(/\\s+/g,' ').trim().slice(0,24),
               btnTxt: (tr.lastElementChild.querySelector('button')||{}).textContent || '',
               over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    })()`);

    results.push({ W, ...o, perPage, list });
  }
  await browser_close();
  function browser_close(){ try { chrome.kill(); } catch(e){} }

  let bad = 0;
  for (const r of results) {
    const notes = [];
    if (r.pageOver > 1) notes.push('页面横向溢出 ' + r.pageOver + 'px');
    if (r.barOver > 1) notes.push('任务条超出主区右边 ' + r.barOver + 'px');
    if (r.barRows > 2) notes.push('任务条折成 ' + r.barRows + ' 行');
    if (r.sameRow === false)
      notes.push('返回按钮与任务名不在同一行');
    if (r.perPage.annotate.h !== r.perPage.report.h || r.perPage.report.h !== r.perPage.badcase.h)
      notes.push('三页任务条高度不一致：' + ['annotate','report','badcase'].map(p=>r.perPage[p].h).join('/'));
    if (r.perPage.report.over > 1) notes.push('报告页溢出 ' + r.perPage.report.over + 'px');
    if (r.list.found && !r.list.flag) notes.push('「当前」标记不在任务名那格');
    /* v42 起流程只在任务里出现；v43 起**连分组标题也去掉了**
       （任务名就是区块标题，再挂一行「这个任务的 4 步」是多余的第三层容器）。
       所以不能再数 .nav-g-flow —— 那个类已经不存在，数出来恒为 0，
       会让这条永远报错；反过来如果留着旧逻辑去"修"代码加回标题，等于把
       刚砍掉的冗余又装回去。改成数真正该有的东西：带编号的步骤。 */
    if (r.navSteps !== 4) notes.push('打开任务后带编号的步骤是 ' + r.navSteps + ' 个，应为 4');
    if (!r.navRun) notes.push('打开任务后侧栏没有作用域标题的任务名');
    /* 进了任务，全局入口必须不在（v43）。不查的话「全局入口一直显示」也能全绿 */
    if (r.navGlobalLeak.length) notes.push('进了任务还摆着全局入口：' + r.navGlobalLeak.join('/'));
    /* 同一任务在三个任务内页面上，「非当前页那些格」的勾必须一致。
       以前写 slice(0,3) 是因为五步时前三格正好都不被高亮；
       四步后「标注」是第 3 格，进 annotate 页它就是 o（高亮）不是 d，
       硬截前 3 格会把「高亮差异」误当成「打勾差异」。
       改成按位比：**任一边**是 o 就跳过那一位——o 是「你正在这一页」，
       不是「这一步做没做完」，两边本来就不该一样。 */
    const same = (a, b) => a.length === b.length &&
      a.split('').every((ch, i) => ch === 'o' || b[i] === 'o' || ch === b[i]);
    const h1 = r.perPage.annotate.rail, h2 = r.perPage.report.rail, h3 = r.perPage.badcase.rail;
    if (!(same(h1, h2) && same(h2, h3))) notes.push('非当前页的勾随页面变了：' + [h1, h2, h3].join(' / '));

    const st = notes.length ? 'BAD' : 'OK';
    if (notes.length) bad++;
    console.log(`${String(r.W).padEnd(5)} ${st.padEnd(4)} 条高=${r.barH} 行数=${r.barRows} 名宽=${r.nameW}${r.nameTrunc?'(截)':''} 分组=[${r.navGroups.join(',')}] 入口=${r.navItems}`);
    console.log(`        侧栏作用域=${r.navRun?('"'+r.navRun+'"'+(r.navRunTrunc?'(截)':'')):'(无)'} 步骤=${r.navSteps} 全局入口泄漏=${r.navGlobalLeak.length}  列表当前行=${r.list.found?(r.list.nameTxt+' / 按钮"'+r.list.btnTxt+'"'):'!!未标出'}`);
    console.log(`        rail a/r/b = ${r.perPage.annotate.rail} / ${r.perPage.report.rail} / ${r.perPage.badcase.rail}`);
    notes.forEach(n => console.log('        · ' + n));
  }
  console.log(bad ? `\n${bad} 档有问题` : '\n五档全 OK');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); try{chrome.kill();}catch(_){}; process.exit(1); });
