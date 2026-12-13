/* v41 截图：① 侧栏层级（含二级项缩进）② 新建评测弹窗 ③ 新建后落到表设计
   ④ 首页四步流程 ⑤ 模板页
   为什么必须真浏览器：缩进是靠 padding-left + ::before 画的细线，
   jsdom 拿不到几何；弹窗卡片是 <button> 里的 flex 列，间距对不对也只有真渲染才看得到。 */
const path = require('path'); const { spawn } = require('child_process');
const http = require('http'); const ws = require('ws'); const fs = require('fs');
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
const OUT = path.join(__dirname, 'shots'); if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);
const PORT = 9700 + Math.floor(Math.random() * 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(EXE, ['--headless','--disable-gpu','--no-sandbox','--remote-debugging-port='+PORT,
  '--user-data-dir='+path.join(require('os').tmpdir(),'qa-v41-'+PORT),'--force-device-scale-factor=1','about:blank'],{stdio:'ignore'});
const get = p => new Promise((res,rej)=>http.get({host:'127.0.0.1',port:PORT,path:p},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res(JSON.parse(b)));}).on('error',rej));

(async () => {
  let tabs=null;
  for(let i=0;i<60;i++){ try{ tabs=await get('/json/list'); break; }catch(e){ await sleep(120); } }
  const sock = new ws(tabs.find(t=>t.type==='page').webSocketDebuggerUrl,{perMessageDeflate:false});
  let id=0; const Q=new Map();
  const send=(m,p)=>new Promise(r=>{const i=++id;Q.set(i,r);sock.send(JSON.stringify({id:i,method:m,params:p||{}}));});
  await new Promise(r=>sock.on('open',r));
  sock.on('message',m=>{const o=JSON.parse(m);if(o.id&&Q.has(o.id)){Q.get(o.id)(o.result||o);Q.delete(o.id);}});
  await send('Page.enable'); await send('Runtime.enable');
  const js = async e => {
    const r = await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception && r.exceptionDetails.exception.description);
    return r.result.value;
  };
  const url='file:///'+FILE.replace(/\\/g,'/').replace(/^\/+/, '');
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format:'png', captureBeyondViewport:false });
    fs.writeFileSync(path.join(OUT, name+'.png'), Buffer.from(r.data,'base64'));
    console.log('  saved', name+'.png');
  };

  const geo = [];
  for (const [W,H] of [[1440,900],[390,780],[320,700]]) {
    await send('Emulation.setDeviceMetricsOverride',{width:W,height:H,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url}); await sleep(750);

    /* ① 侧栏：二级项是否真的缩进、编号是否递增。
       必须先打开一个任务：v42 起 4 步流程只在任务作用域内渲染，
       没打开任务时侧栏本来就该只有入口、没有任何编号。
       （不加这句的话，go('report') 会被守卫弹回列表，
         量到的是一份"没有流程组"的侧栏，然后误报"编号不是 1-4"。） */
    /* 窄屏下侧栏是抽屉，默认 translateX(-104%) 收在屏幕外。
       实测 320/390：sbLeft=-216 sbRight=-8 —— 整块不在视口里。
       在这种状态下量缩进，量到的是"看不见的东西"：
       靠 left 相减碰巧还能得出 24px，但那是相对量，证明不了它真的缩进去了。
       所以先打开抽屉。注意 .sb 上有 transition:transform .22s，
       加完 class 立刻量会落在**过渡起点**（还是 -216）——
       第一次改就是这么被自己骗的，非拆成两步：先开、等过渡、再量。 */
    await js(`(function(){
      setRole('admin');
      state.runOpen = true; state.run = 0; state.ws = RUNS[0].wsIdx;
      go('report');
      openSb();
      return true;
    })()`);
    await sleep(320);
    const nav = await js(`(function(){
      var R=function(e){return e.getBoundingClientRect();};
      /* 文字左缘：用 Range 圈住 span 里的文本，取第一个矩形。
         不能拿 span 的盒左缘 —— 那是 padding 之后的位置，
         跟"字的左边"不是一回事（一级项前面还有 15px 徽章把字推开）。 */
      var textLeft=function(el){
        var sp=el.querySelector('span'); if(!sp) return null;
        var rg=document.createRange(); rg.selectNodeContents(sp);
        var rs=rg.getClientRects(); if(!rs.length) return null;
        return Math.round(rs[0].left);
      };
      var items=[].map.call(document.querySelectorAll('#nav .nav-i'), function(e){
        var n=e.querySelector('.nav-n');
        var cs=getComputedStyle(e);
        return { t:e.textContent.replace(/\\s+/g,' ').trim().slice(0,18),
                 num:n?+n.textContent:0,
                 sub:e.classList.contains('nav-sub'),
                 left:Math.round(R(e).left + (parseFloat(cs.paddingLeft)||0)),
                 padL:Math.round(parseFloat(cs.paddingLeft)||0),
                 txt: textLeft(e),
                 w:Math.round(R(e).width) };
      });
      var sbEl=document.getElementById('sb');
      var sbR=sbEl?R(sbEl):null;
      var nums=items.filter(function(i){return i.num;}).map(function(i){return i.num;});
      var sc=document.querySelector('.nav-scope');
      var out={ items:items, nums:nums,
               scope: sc?sc.textContent.replace(/\\s+/g,' ').trim().slice(0,30):'',
               /* 抽屉打开后侧栏是否真进了视口 —— 不进就没资格谈缩进 */
               sbLeft: sbR?Math.round(sbR.left):null,
               sbRight: sbR?Math.round(sbR.right):null,
               over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      /* 量完就收起，别把后面弹窗那组的截图弄脏（菜单会盖住页面） */
      closeSb();
      return out;
    })()`);
    geo.push({W, tag:'nav', nav});
    await shot(`v41_${W}_nav`);

    /* ② 新建评测弹窗
       先故意弹一句 toast 再开弹窗，复现「提示已经挂在屏幕上」的时序——
       吸底栏正上方就是 toast 的位置，不收掉的话它会压住「开始设计」下半截。 */
    await js(`go('runs'); toast('已切回管理员视角：配置与报告可见'); openNew();`); await sleep(260);
    /* 除了"开弹窗前已有 toast"，还要测"弹窗开着时又来一条 toast"。
       这两个是不同的防线：
         · openNew 里的 clearToast() 管前者；
         · toast() 里的守卫管后者。
       只测前者的话，把 toast() 的守卫删掉照样全绿——v41 第一次就是这么被骗的，
       因为 clearToast() 已经把现场清干净了，守卫根本没被执行到。 */
    await js(`toast('弹窗开着时不该出现');`); await sleep(120);
    const dlg = await js(`(function(){
      var R=function(e){return e.getBoundingClientRect();};
      var cards=[].map.call(document.querySelectorAll('.npick-c'), function(e){
        return { w:Math.round(R(e).width), h:Math.round(R(e).height),
                 on:e.classList.contains('on'),
                 lines:Math.round((R(e.querySelector('.npick-d')).height)/18) };
      });
      var inp=document.getElementById('newName');
      var btn=[].filter.call(document.querySelectorAll('.nnew-foot .btn'),function(b){return /开始设计/.test(b.textContent);})[0];
      var d=document.getElementById('dlg');
      var foot=document.querySelector('.nnew-foot');
      var blank=document.querySelector('.npick-blank');
      /* 卡片数是「TPLS 里非 blank 的个数」，别写死 3：
         加了「从空白开始」之后，写死的 3 会让这条一直红，
         而改代码去凑 3 又会让空白入口消失——两头都是错的。 */
      var tplCount=TPLS.filter(function(t){return !t.blank;}).length;
      /* 关键：不滚动就量。弹窗里唯一的出口如果首屏看不到，
         用户得先猜到"要滚一下"才能继续——这个状态视为不可用。 */
      return { cards:cards, name:inp?inp.value:'(missing)',
               tplCount:tplCount, hasTplCard:cards.length===tplCount,
               blankFound:!!blank,
               /* 期望宽度 = 弹窗内容区宽 - 左右内边距。
                  内边距宽屏 22、窄屏 16，**不能写死 32**——
                  这条我第一次就是写死 32，宽屏下差了 12px 报假警。 */
               blankW: blank?Math.round(R(blank).width):0,
               blankWant: Math.round(d.clientWidth
                 - parseFloat(getComputedStyle(d).paddingLeft)
                 - parseFloat(getComputedStyle(d).paddingRight)),
               blankH: blank?Math.round(R(blank).height):0,
               blankTxt: blank?blank.textContent.replace(/\\s+/g,' ').trim().slice(0,40):'',
               nameVisible: inp? (R(inp).width>40 && R(inp).height>20):false,
               btnFound: !!btn, btnW: btn?Math.round(R(btn).width):0,
               dlgOver: Math.round(R(d).right - window.innerWidth),
               dlgScroll: d.scrollHeight - d.clientHeight,
               scrollTop: Math.round(d.scrollTop),
               btnInView: btn ? (R(btn).top>=0 && R(btn).bottom<=window.innerHeight
                                 && R(btn).left>=0 && R(btn).right<=window.innerWidth) : false,
               btnBottom: btn ? Math.round(R(btn).bottom) : -1,
               footW: foot ? Math.round(R(foot).width) : 0,
               dlgW: Math.round(R(d).width),
               /* 参照物要用内容区宽（clientWidth），不能用边框盒。
                 弹窗自己会滚，滚动条占掉的那 15px 是负边距永远吃不进去的——
                  320 下 dlgW=285 而 clientWidth=270，底栏宽 270 才是对的。
                 拿 285 当参照会得出一条"没吃满"的假报警（这次就是）。 */
               dlgClientW: d.clientWidth,
               dlgScrollbar: d.offsetWidth - d.clientWidth,
               /* 按钮组贴右：折行后 space-between 会让它落到左边 */
               btnRightGap: btn ? Math.round(R(d).right - 16 - R(btn).right) : -1,
               vh: window.innerHeight,
               toastOn: !!document.querySelector('.toast.on') };
    })()`);
    geo.push({W, tag:'dialog', dlg});
    await shot(`v41_${W}_newdialog`);

    /* ③ 真的建一条，看落到哪一页 */
    const made = await js(`(function(){
      var n0=RUNS.length, w0=WS.length;
      state.newName='截图验证任务';
      doCreateRun();
      var r=RUNS[state.run], w=WS[r.wsIdx];
      return { runsDelta: RUNS.length-n0, wsDelta: WS.length-w0,
               page: state.page, runOpen: state.runOpen,
               cols: w?w.cols.length:0, dims: w?(DIM_DEF[w.id]||[]).length:0,
               scale: w?w.scale:'', rows: w?w.rows.length:-1,
               name: r?r.n:'', over: document.documentElement.scrollWidth-document.documentElement.clientWidth };
    })()`);
    geo.push({W, tag:'created', made});
    await shot(`v41_${W}_afterschema`);

    /* ④ 首页四步流程 */
    await js(`go('overview');`); await sleep(220);
    const ov = await js(`(function(){
      var R=function(e){return e.getBoundingClientRect();};
      var fs=[].filter.call(document.querySelectorAll('.fl'),function(e){return getComputedStyle(e).display!=='none';});
      return { n:fs.length, over: document.documentElement.scrollWidth-document.documentElement.clientWidth,
               lead:(document.querySelector('.ov-lead')||{}).textContent.replace(/\\s+/g,' ').trim().slice(0,90),
               outs:[].map.call(document.querySelectorAll('.fl-out'),function(e){return e.textContent.replace('产出：','');}) };
    })()`);
    geo.push({W, tag:'overview', ov});
    await shot(`v41_${W}_overview`);

    /* ⑤ 模板页三张卡 */
    await js(`go('templates');`); await sleep(220);
    await shot(`v41_${W}_templates`);

    /* 清掉刚才建的那条，别影响下一档 */
    await js(`(function(){
      while(RUNS.length>6) RUNS.pop();
      while(WS.length>3) WS.pop();
      state.run=0; state.runOpen=false; state.ws=0;
    })()`);
  }
  chrome.kill();

  /* —— 判读 —— */
  let bad=0;
  for (const g of geo){
    if (g.tag==='nav'){
      const notes=[];
      if (g.nav.over>1) notes.push('侧栏溢出 '+g.nav.over+'px');
      const subs=g.nav.items.filter(i=>i.sub), l1=g.nav.items.filter(i=>!i.sub);
      if (!subs.length) notes.push('没有二级项');
      /* 先确认侧栏真在视口里。没进视口就量缩进 = 量看不见的东西，
         哪怕数字对了也不能当证据（v42 就是在这里量到 left=-172 的）。 */
      if (g.nav.sbLeft === null || g.nav.sbLeft < 0 || g.nav.sbRight <= 0)
        notes.push(`侧栏没进视口（left=${g.nav.sbLeft} right=${g.nav.sbRight}），缩进无法验证`);
      if (subs.length && l1.length){
        /* 缩进就用 padding-left 差量 —— 这是实现方式，也是唯一不受
           抽屉平移影响的量。left 相减在平移后同样成立，但读起来会以为是 bug。 */
        const subPad=subs[0].padL, l1Pad=l1[0].padL;
        if (!(subPad > l1Pad))
          notes.push(`二级项没有缩进（padding-left ${subPad} vs 一级 ${l1Pad}）`);
        /* --- 两条分工，别写成重复的 ---
           · padding 差 = 0：抓"压根没设缩进"；
           · 文字左缘差 < 8px：抓"设了但眼睛看不出"。
           为什么不把"padding 差太小"也报出来：那是冗余的。
           一级徽章 15px、二级 13px，两者差 2px 固定，
           所以「文字左缘差 ≈ padding 差 − 2」，两个阈值只差 2px 的灵敏度。
           内存里那条「排在同一列不缩进仍是第五个一级菜单」，
           真正要看的是**文字起点**，所以最终判据放在文字左缘上。 */
        const baseTxt=Math.max(...l1.map(i=>i.txt||0));
        subs.forEach(s=>{
          if (s.txt==null) return;
          const d=s.txt-baseTxt;
          if (d < 8) notes.push(`二级「${s.t}」文字只右移 ${d}px，看着不像下级（一级在 x=${baseTxt}）`);
        });
        /* 缩进后还得装得下字：二级项文字完整宽度不能超过项宽 */
        subs.forEach(s=>{ if (s.w && s.w < 60) notes.push(`二级项「${s.t}」只剩 ${s.w}px`); });
      }
      const n=g.nav.nums;
      const sorted=n.slice().sort((a,b)=>a-b);
      if (n.join(',')!==sorted.join(',')) notes.push('编号非递增：'+n.join(' → '));
      if (new Set(n).size!==n.length) notes.push('编号有重复：'+n.join(','));
      if (n.join(',')!==[1,2,3,4].join(',')) notes.push('编号不是 1-4：'+n.join(','));
      /* 打开任务后必须有一条作用域标题，否则「我在哪个任务里」不知道 */
      if (!g.nav.scope) notes.push('侧栏没有任务作用域标题（← 评测任务 / 任务名）');
      const st=notes.length?'BAD':'OK'; if(notes.length)bad++;
      console.log(`${String(g.W).padEnd(5)} 侧栏 ${st}  一级=${l1.length} 二级=${subs.length} 编号=[${n.join(',')}]`);
      if (g.nav.scope) console.log(`             作用域="${g.nav.scope}"  侧栏 left=${g.nav.sbLeft} right=${g.nav.sbRight}`);
      subs.forEach(s=>console.log(`             └ ${s.t}  padL=${s.padL} 文字x=${s.txt} left=${s.left} w=${s.w}`));
      notes.forEach(x=>console.log('        · '+x));
    }
    if (g.tag==='dialog'){
      const notes=[];
      const c=g.dlg.cards;
      /* 数量跟 TPLS 里的非空白模板对齐，不写死 3 */
      if (!g.dlg.hasTplCard)
        notes.push(`模板卡 ${c.length} 张，TPLS 里非空白的有 ${g.dlg.tplCount} 张`);
      if (c.some(x=>x.h<64)) notes.push('有卡片被压得太矮（'+c.map(x=>x.h).join('/')+'）');
      if (c.filter(x=>x.on).length>1) notes.push(c.filter(x=>x.on).length+' 张卡同时高亮');
      /* —— 「从空白开始」必须存在，且是独立一行 ——
         它是「不要模板」这个动作的唯一入口。混进模板栅格会排成 3+1、
         而且比别的卡高，看着像坏了，所以查它是不是单独一行。 */
      if (!g.dlg.blankFound) notes.push('弹窗里没有「从空白开始」入口');
      else {
        if (!/空白/.test(g.dlg.blankTxt)) notes.push(`空白入口文案不对：${g.dlg.blankTxt}`);
        if (Math.abs(g.dlg.blankW - g.dlg.blankWant) > 2)
          notes.push(`空白入口宽 ${g.dlg.blankW}，应铺满一行 ${g.dlg.blankWant}`);
      }
      if (!g.dlg.nameVisible) notes.push('名字输入框不可见或尺寸不对');
      if (!g.dlg.btnFound) notes.push('找不到「开始设计」按钮');
      if (g.dlg.dlgOver>1) notes.push('弹窗超出视口右边 '+g.dlg.dlgOver+'px');
      /* —— 弹窗唯一的出口必须在首屏 ——
         这一条查的是"不滚动就能看到并点到"，不是"滚一下也能到"。
         320×700 上一版实测 btnBottom=742 > 视口 700，虽然能滚出来，
         但用户看到的是一个不知道该怎么结束的弹窗。 */
      if (!g.dlg.btnInView)
        notes.push(`「开始设计」首屏不可见（底边 ${g.dlg.btnBottom}，视口 ${g.dlg.vh}）`);
      if (g.dlg.scrollTop!==0) notes.push('量之前弹窗被滚过（scrollTop='+g.dlg.scrollTop+'），这条不算数');
      /* 底栏白底要铺满弹窗的**内容区**宽度。
         参照是 clientWidth 而不是边框盒：弹窗自己会滚，滚动条那 15px
         负边距吃不进去，拿边框盒当参照会误报（v41 就被自己的断言骗了一次）。 */
      if (Math.abs(g.dlg.footW - g.dlg.dlgClientW) > 2)
        notes.push(`底栏宽 ${g.dlg.footW} ≠ 弹窗内容宽 ${g.dlg.dlgClientW}（负边距没吃满；滚动条 ${g.dlg.dlgScrollbar}px 不算）`);
      /* 按钮组贴右：折行后 space-between 失效，主按钮会跑到左边 */
      if (g.dlg.btnRightGap > 30)
        notes.push(`主按钮离右边 ${g.dlg.btnRightGap}px（应贴右，≤30）`);
      /* 弹窗开着时不该有 toast 压在出口上 */
      if (g.dlg.toastOn) notes.push('弹窗开着但 toast 还在显示，会压住底部按钮');
      const st=notes.length?'BAD':'OK'; if(notes.length)bad++;
      console.log(`${String(g.W).padEnd(5)} 弹窗 ${st}  卡高=[${c.map(x=>x.h).join(',')}] 卡宽=[${c.map(x=>x.w).join(',')}] 名="${g.dlg.name}" 按钮宽=${g.dlg.btnW}`);
      console.log(`             出口 底边=${g.dlg.btnBottom} 视口内=${g.dlg.btnInView} 距右=${g.dlg.btnRightGap} 底栏=${g.dlg.footW}/${g.dlg.dlgClientW}(滚${g.dlg.dlgScrollbar}) toast=${g.dlg.toastOn}`);
      console.log(`             空白起点 ${g.dlg.blankFound?'有':'无'} 宽=${g.dlg.blankW}/${g.dlg.blankWant} "${g.dlg.blankTxt}"`);
      notes.forEach(x=>console.log('        · '+x));
    }
    if (g.tag==='created'){
      const m=g.made, notes=[];
      if (m.runsDelta!==1) notes.push('任务数 +'+m.runsDelta+'（应 +1）');
      if (m.wsDelta!==1) notes.push('表数 +'+m.wsDelta+'（应 +1）');
      if (m.page!=='schema') notes.push('落在 '+m.page+'，不是 schema');
      if (!m.runOpen) notes.push('runOpen=false');
      if (m.rows!==0) notes.push('新表有 '+m.rows+' 行（应为 0）');
      if (m.over>1) notes.push('溢出 '+m.over+'px');
      const st=notes.length?'BAD':'OK'; if(notes.length)bad++;
      console.log(`${String(g.W).padEnd(5)} 新建 ${st}  任务+${m.runsDelta} 表+${m.wsDelta} 页=${m.page} 列=${m.cols} 维=${m.dims} 行=${m.rows} 量纲=${m.scale}`);
      notes.forEach(x=>console.log('        · '+x));
    }
    if (g.tag==='overview'){
      const o=g.ov, notes=[];
      if (o.n!==4) notes.push('流程卡 '+o.n+' 张（应为 4）');
      if (o.outs.length!==4) notes.push('产出文案 '+o.outs.length+' 条');
      if (o.over>1) notes.push('溢出 '+o.over+'px');
      const st=notes.length?'BAD':'OK'; if(notes.length)bad++;
      console.log(`${String(g.W).padEnd(5)} 首页 ${st}  流程卡=${o.n}  产出=${o.outs.join(' / ')}`);
      console.log(`             顶部说：${o.lead}`);
      notes.forEach(x=>console.log('        · '+x));
    }
  }
  console.log(bad? `\n${bad} 处有问题` : '\n三档全 OK');
  process.exit(bad?1:0);
})().catch(e=>{console.error(e);try{chrome.kill();}catch(_){};process.exit(1);});
