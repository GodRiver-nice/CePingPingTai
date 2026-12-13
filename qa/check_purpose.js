/* 说明栏（purpose）的真几何：jsdom 量不了，这里在真浏览器里量。

   ===========================================================================
   **这组断言在 v47 改过判据 —— 改动原因要记住，别再改回去。**
   ---------------------------------------------------------------------------
   v46 的形态：一张白卡片（左边一条 3px 蓝色竖条），内部 flex 三栏：
       这一步在做什么 | 做完得到什么 | 下一步（固定 190px，可点）
   当时的断言测的是这个形态本身：
       · 三栏 = 3 个 flex 子项
       · 第三栏 190px
       · 两栏版（回归集）两栏近似等宽
       · 没有残留的竖直分隔线

   v47 为什么改：**这块卡片是"每条页面上最抢眼的东西"之一**。
   用户在 v46 的反馈是"每个页面都加了很厚的内容，看不出重点"。
   说明栏的边框 + 左边蓝条 + 三栏分栏线，会让它读起来像一个"必须读完才能操作"的区块，
   而它实际只是一句附注。所以 v47 把它降成一行灰字（无边框、无底色、无分栏），
   规则细节留在页面上，但不再抢主内容的注意力。
   （设计在 .qa/_v47.css 的 `#main .purpose` 那一段，注释里有完整理由。）

   **所以"三栏 / 190px / 两栏等宽"这三条的前提已经不存在了 ——
     断言要跟着设计改，不能把三栏加回来让旧断言通过。**
   （这条纪律在本项目已经踩过：v46 把回归集卡片换成摘要表，
     旧断言查 `.bc-card`，当时就是改断言而不是加回卡片。）

   改后的断言守的是新形态**真正会坏的地方**：
     1. 它不能再抢注意力：无背景、无边框、无圆角、无左侧竖条
     2. 它不能把页头撑高：桌面端高度 ≤ 90px（改前实测 76-78px 是一张卡）
     3. 它不能横向溢出（行内流最容易犯）
     4. 「下一步」如果还有，必须是真链接、而且要点得动（这条保留了原意图）
     5. 它必须在所有带说明栏的页面一致（不能只改了三个页、漏了另外几个）
   ===========================================================================
   node .qa/check_purpose.js [文件] */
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
/* 默认跑主文件。传参可改跑副本（v47 合并前必须在副本上验）：
     node .qa/check_purpose.js .qa/_preview_v47.html */
const FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..', '评测平台Demo.html');
const PORT = 9600 + Math.floor(Math.random() * 90);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-pp-' + PORT), 'about:blank'], { stdio: 'ignore' });
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
  let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));

let fails = 0;
const t = (name, fn) => {
  let r; try { r = fn(); } catch (e) { r = '抛错：' + e.message; }
  if (r === true) console.log('✓ ' + name);
  else { fails++; console.log('✗ ' + name + '  → ' + r); }
};

/* 带说明栏的页面。「一致」那条要遍历这一组。 */
const PU_PAGES = ['runs', 'templates', 'regsets', 'annotate', 'report', 'badcase'];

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

  const probe = async (page, W) => {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(700);
    return js(`(function(){
      setRole('admin');
      /* 任务内页要真的打开过一个任务，才有说明栏 */
      try { state.runOpen=true; openRun(0); } catch(e){}
      state.page='${page}';
      if ('${page}'==='regsets'){ state.runOpen=false; state.regView='task'; }
      render();
      var pu=document.querySelector('#main .purpose');
      if(!pu) return {err:'没有说明栏'};
      var cs=getComputedStyle(pu), b=pu.getBoundingClientRect();
      var kids=[].map.call(pu.children,function(c){
        var cb=c.getBoundingClientRect();
        return {w:Math.round(cb.width), isNext:c.classList.contains('pnext'),
                txt:(c.textContent||'').replace(/\\s+/g,' ').trim().slice(0,30)};
      });
      /* 「下一步」可点性：有 .pnext 就必须带 onclick 或包在可点的祖先里 */
      var nx=pu.querySelector('.pnext');
      return {
        page:'${page}',
        H:Math.round(b.height),
        fs:cs.fontSize, mw:cs.maxWidth,
        bg:cs.backgroundColor, bw:cs.borderTopWidth, br:cs.borderTopLeftRadius,
        blw:cs.borderLeftWidth, blc:cs.borderLeftColor,
        disp:cs.display,
        puOver:pu.scrollWidth>pu.clientWidth+1,
        kids:kids,
        nextCount:kids.filter(function(k){return k.isNext}).length,
        nextClickable: nx ? (!!nx.getAttribute('onclick') || !!nx.closest('[onclick]')) : null,
        nextText: nx ? (nx.textContent||'').replace(/\\s+/g,' ').trim() : ''
      };
    })()`);
  };

  /* 桌面端与窄屏各跑一遍。390 那条只查"不溢出"和"不变回卡片"：
     窄屏天然会折行、高度必然变大，拿 90px 去要求它等于要求内容被裁掉。 */
  for (const W of [1440, 1024, 390]) {
    console.log('\n--- W=' + W + ' ---');

    const a = await probe('regsets', W);
    const b = await probe('runs', W);
    console.log('regsets', JSON.stringify(a));
    console.log('runs    ', JSON.stringify(b));

    /* —— 1. 不能再抢注意力 ——
       这是 v47 改这块的**唯一目的**。判据必须落在用户看得见的东西上：
       背景色是不是透明、有没有边框、有没有圆角、左边有没有那条 3px 竖条。 */
    t(`[${W}] 说明栏已经不是一张卡片（背景透明）`, () => {
      const bg = (a.bg || '').replace(/\s/g, '');
      return bg === 'rgba(0,0,0,0)' || bg === 'transparent' || bg === '' || `backgroundColor=${a.bg}`;
    });
    t(`[${W}] 说明栏没有边框`, () => {
      const top = parseFloat(a.bw) || 0;
      return top === 0 || `border-top=${a.bw}`;
    });
    t(`[${W}] 说明栏没有圆角`, () => {
      const r = parseFloat(a.br) || 0;
      return r === 0 || `radius=${a.br}`;
    });
    t(`[${W}] 说明栏左边没有那条 3px 竖条`, () => {
      /* 原来 .purpose 有 border-left:3px solid 强调色。
         它不是"边框"，是"这块很重要"的信号 —— 降级必须一起去掉。 */
      const lw = parseFloat(a.blw) || 0;
      return lw === 0 || `border-left=${a.blw}`;
    });

    /* —— 2. 不能把页头撑高 ——
       桌面端改前是一张 76-78px 的卡。改后是一行字，留 90px 上限。
       窄屏不查高度（会折行），只查不溢出。

       **只有"高度上限"是不够的 —— 反向验证当场证明了这一点。**
       破坏项 E 把说明栏字号改成 20px（比正文 15px 还大，它就会重新变成
       页面上最抢眼的东西 —— 正是 v47 要消除的那个病），
       结果 0 项报警：因为字号变大只让高度从 35px 涨到 70px，
       仍然在 90px 以内。**上限判据对"字变大但行数变少"完全无感。**
       所以高度之外必须再钉字号：它的字号档位不能超过正文级。
       （改后实测 11px；正文 15px（--fs-3）；给它留到 13px 都算合理余量，
         20px 必须报。） */
    if (W > 400) {
      t(`[${W}] 说明栏高度 ≤ 90px（不再是一块厚卡片）`,
        () => a.H <= 90 || `实际 ${a.H}px`);
      t(`[${W}] 说明栏字号不超过 13px（不会比正文还大）`, () => {
        const fs = parseFloat(a.fs) || 0;
        return fs <= 13 || `font-size=${a.fs}（正文是 15px）`;
      });
    }

    /* —— 3. 不能横向溢出 ——
       行内流最容易犯：文字不断句、长英文不折、padding 撑破容器。 */
    t(`[${W}] 说明栏没有横向溢出`, () => !a.puOver || 'scrollWidth > clientWidth');
    t(`[${W}] 评测任务说明栏也没有横向溢出`, () => !b.puOver || 'scrollWidth > clientWidth');

    /* —— 4. 「下一步」如果还有，必须点得动 ——
       这是原断言里唯一还要保留的意图：
       v43 曾经把 `purpose(..., '准备发版', 'runs')` 画在回归集页上，
       页头出现一个箭头指向「评测任务」，用户以为点它才是流程往下走。
       现在允许"没有第三栏"（更彻底），但**不许出现一个点不动的箭头**。 */
    [['regsets', a], ['runs', b]].forEach(([nm, x]) => {
      if (x.nextCount === 0) return;                  /* 没有第三栏 = 合格 */
      t(`[${W}] ${nm} 的「下一步」真的能点`, () => x.nextClickable === true,
        `有 .pnext 但点不动：${x.nextText}`);
    });

    /* —— 5. 分组一致 ——
       这条断言原来是「所有带说明栏的页面形态一致」，因为 v47 一律压成一行字。
       **2026-11-27 用户改了口径**：「首页-从这里开始、上传数据页面、评测报告页
       不用改动」，并且明确选了「三页连视觉一起回到 v46」。

       于是判据必须跟着设计改，而且要**钉两头**，只钉一头就会放过错误：
         · 改过的页（runs / templates / regsets / badcase / schema）→ 必须是行内，不许是卡片
         · 没改的页（report）→ **必须还是卡片**，不许被地基顺手改了
       第二头是我第一版漏的：如果把 report 从列表里删掉，
       将来谁不小心让地基作用到 report 上，这条永远不会报。
       **删掉一条检查不是"这条不需要了"，是"这个错误从此没人守"。** */
    const CHANGED = ['runs', 'templates', 'regsets', 'badcase', 'annotate'];
    const UNCHANGED = ['report'];
    const badChanged = [], badUnchanged = [];
    for (const p of PU_PAGES) {
      const x = await probe(p, W);
      if (x.err) continue;                            /* 这一页没有说明栏，不归这条管 */
      if (CHANGED.indexOf(p) >= 0) {
        const bgOk = ['rgba(0,0,0,0)', 'transparent', ''].indexOf((x.bg || '').replace(/\s/g, '')) >= 0;
        const bwOk = (parseFloat(x.bw) || 0) === 0;
        if (!bgOk || !bwOk) badChanged.push(`${p}(bg=${x.bg},bw=${x.bw})`);
      }
    }
    t(`[${W}] 改过的页里说明栏都是行内，没有哪个还是卡片`,
      () => !badChanged.length || '还是卡片：' + badChanged.join(' / '));

    for (const p of UNCHANGED) {
      const x = await probe(p, W);
      if (x.err) continue;
      const bg = (x.bg || '').replace(/\s/g, '');
      const isCard = bg !== '' && bg !== 'transparent' && bg !== 'rgba(0,0,0,0)'
        && (parseFloat(x.bw) || 0) > 0;
      if (!isCard) badUnchanged.push(`${p}(bg=${x.bg},bw=${x.bw})`);
    }
    t(`[${W}] 决定不改的页（report）说明栏仍是 v46 的卡片`,
      () => !badUnchanged.length || '被一起改了：' + badUnchanged.join(' / '));
  }

  console.log('\n' + (fails ? `${fails} 项失败` : '全部通过'));
  sock.close(); chrome.kill(); setTimeout(() => process.exit(fails ? 1 : 0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
