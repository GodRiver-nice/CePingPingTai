/* 步 5 真浏览器核对：报告页按量纲分叉后在真排版下的样子。
   为什么要另外跑一遍真浏览器：
     · 切片表是 width:calc(100% + 36px) 的负外边距表，jsdom 不做布局，量不出溢出
     · 指标卡是 auto-fit 栅格，390 下会不会挤成 1 列 3 行只有真排版知道
     · 维度矩阵是 80px+1fr+54px+44px 的四列栅格，窄屏下右两列会不会压住名字
   不只看「有没有溢出」，还要量三张表在这些宽度下的卡片高度与列数。 */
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
const PORT = 9400 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + path.join(require('os').tmpdir(), 'qa-rp' + PORT), 'about:blank'], { stdio: 'ignore' });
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

  for (const [W, H] of [[1440, 900], [1024, 768], [390, 780]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await sleep(700);

    const out = {};
    for (const [name, idx] of [['img', 0], ['agent', 1], ['struct', 2]]) {
      out[name] = await js(`(function(){
        setRole('admin');
        RUNS.forEach(function(r){r.blind=false;});
        state.verdict={};
        switchWS(${idx});
        /* v40 加了守卫：没选任务时 go('report') 会被拦回任务列表，
           于是这里量到的是列表页，全部指标卡都空着。
           先按这张表的第一个任务选中它，再进报告。 */
        var ri = 0; for (var q=0;q<RUNS.length;q++){ if (RUNS[q].wsIdx === ${idx}) { ri=q; break; } }
        state.run = ri; state.runOpen = true; state.ws = ${idx};
        go('report');
        var main=document.getElementById('main');
        var secs=[].map.call(document.querySelectorAll('.card.sec'),function(x){return x;});
        function find(t){for(var i=0;i<secs.length;i++){var h=secs[i].querySelector('.sec-h');if(h&&h.textContent.replace(/\\?$/,'').trim()===t)return secs[i];}return null;}

        /* 指标卡的列数：按第一行有几个 top 相同的卡倒算 */
        var mets=[].map.call(document.querySelectorAll('.met'),function(x){return Math.round(x.getBoundingClientRect().top);});
        var metRows=[]; mets.forEach(function(tp){ if(metRows.indexOf(tp)<0) metRows.push(tp); });
        var metCols=0; if(metRows.length){ metCols=mets.filter(function(x){return x===metRows[0];}).length; }

        /* 切片表：真排版下有没有被切掉（scrollWidth > clientWidth 说明要横向滚动）
           必须精确定位到「切片层」那张卡里的表。
           原来写 document.querySelector('.tblwrap') / ('.tbl') 取第一个，
           是"页面上第一张表"—— 报告页有好几张 .tbl（AI 判定质量卡里的
           按模型拆表就排在切片表前面），取第一个会量到别人头上：
           实测 sliceHead 三张表全变成「裁判模型」，横向滚动也量错了表。
           「量之前先问：这东西是不是我要量的那个」。 */
        var sliceCard = [].filter.call(document.querySelectorAll('.card.sec'), function(c){
          var h = c.querySelector('.sec-h');
          return h && h.textContent.trim() === '切片层';
        })[0];
        var tw = sliceCard ? sliceCard.querySelector('.tblwrap') : null;
        var tbl = sliceCard ? sliceCard.querySelector('.tbl') : null;
        var sliceOver=false, sliceScroll=0;
        if(tw && tbl){ sliceOver = tbl.scrollWidth > tw.clientWidth + 2; sliceScroll = tbl.scrollWidth - tw.clientWidth; }

        /* 维度矩阵：右两列有没有压到名字上（名字右边界 与 条形左边界的比较） */
        var mxrows=[].map.call(document.querySelectorAll('.mx-row'),function(r){
          var nm=r.children[0].getBoundingClientRect();
          var bar=r.children[1].getBoundingClientRect();
          return {nmR:Math.round(nm.right), barL:Math.round(bar.left), over:nm.right > bar.left+1, w:Math.round(r.getBoundingClientRect().width)};
        });
        var mxBad=mxrows.filter(function(x){return x.over;}).length;

        /* 每行高度必须一致：名称列太窄会折行，那一行就比别人高，矩阵看着像错位 */
        var mxH=mxrows.map(function(x){return x.h;});
        var mxRowH=[];
        [].forEach.call(document.querySelectorAll('.mx-row'),function(r){
          mxRowH.push(Math.round(r.getBoundingClientRect().height));
        });
        var mxUneven = mxRowH.filter(function(h){return h!==mxRowH[0];}).length;
        /* 右两列不能有内容被截断 */
        var mxClip=0;
        [].forEach.call(document.querySelectorAll('.mx-w,.mx-d'),function(x){
          if(x.scrollWidth>x.clientWidth+1) mxClip++;
        });

        /* 指标卡里的值有没有被换行挤断 */
        var metV=[].map.call(document.querySelectorAll('.met-v'),function(x){
          var r=x.getBoundingClientRect();
          return {t:x.textContent.trim(), over: x.scrollWidth > x.clientWidth + 2};
        });
        var metClip=metV.filter(function(x){return x.over;}).length;

        /* 文案改过一次：「查看这份数据的」→「查看本次任务的」。
           选择器不改就一直取到空串，bcBtn 恒为 ''，下游那条断言
           "按钮文案与落点不符" 永远不成立 —— 等于没检查。 */
        var bc=[].find.call(document.querySelectorAll('.card.sec .btn'),function(b){return /查看本次任务的|查看这份数据的/.test(b.textContent);});
        var caseCards=document.querySelectorAll('.cases-grid .cc').length;
        var caseH=[].map.call(document.querySelectorAll('.cases-grid .cc'),function(x){return Math.round(x.getBoundingClientRect().height);});

        return {
          metLabels:[].map.call(document.querySelectorAll('.met-l'),function(x){return x.textContent.trim();}),
          metCols:metCols,
          metClip:metClip,
          distTitle:(document.querySelector('.stack') ? (function(){
            var d=[].find.call(secs,function(x){return /分布/.test(x.querySelector('.sec-h').textContent);});
            return d?d.querySelector('.sec-h').textContent.trim():'';
          })() : ''),
          sliceHead:(sliceCard && sliceCard.querySelector('.tbl thead th')||{}).textContent||'',
          sliceOver:sliceOver, sliceScroll:sliceScroll,
          mxRows:mxrows.length, mxBad:mxBad, mxUneven:mxUneven, mxClip:mxClip,
          hasGbars:!!document.querySelector('.gbars'),
          hasProc:/终态与过程分开看/.test(main.textContent||''),
          bcBtn: bc?bc.textContent.trim():'',
          caseCards:caseCards, caseH:caseH,
          hScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
          textLen: (main.textContent||'').length
        };})()`);
    }

    const bad = [];
    for (const k of ['img', 'agent', 'struct']) {
      const o = out[k];
      if (o.hScroll) bad.push(k + ': 页面横向溢出');
      if (o.metClip) bad.push(k + ': 指标卡数字被挤断 ' + o.metClip + ' 个');
      if (o.metCols === 0) bad.push(k + ': 指标卡没排出来');
      if (o.mxBad) bad.push(k + ': 维度矩阵名字被右列压住 ' + o.mxBad + ' 行');
      if (o.mxUneven) bad.push(k + ': 维度矩阵行高不一致 ' + o.mxUneven + ' 行（名称折行）');
      if (o.mxClip) bad.push(k + ': 维度矩阵右侧有 ' + o.mxClip + ' 个值被截断');
      if (!o.caseCards) bad.push(k + ': 样本层没有卡片');
      if (o.textLen < 600) bad.push(k + ': 正文过短(' + o.textLen + ')，可能渲染失败');
      if (o.sliceOver && W >= 1024) bad.push(k + ': 切片表在宽屏还要横向滚动 ' + o.sliceScroll + 'px');
    }
    if (out.agent.hasGbars) bad.push('agent: 仍在画维度分对比');
    if (!out.agent.hasProc) bad.push('agent: 没有过程/终态分开看');
    if (!out.struct.hasGbars) bad.push('struct: 没画维度分对比');
    if (out.img.sliceHead !== '提示词类型') bad.push('img 切片表头=' + out.img.sliceHead);
    if (out.agent.sliceHead !== '步数分档') bad.push('agent 切片表头=' + out.agent.sliceHead);
    if (out.struct.sliceHead !== '票面类型') bad.push('struct 切片表头=' + out.struct.sliceHead);

    console.log(JSON.stringify({ W, out, result: bad.length ? bad.join(' / ') : 'OK' }));
  }
  sock.close(); chrome.kill(); setTimeout(() => process.exit(0), 200);
})().catch(e => { console.log('ERR', e.message); chrome.kill(); process.exit(1); });
