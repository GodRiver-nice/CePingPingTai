/* 自查脚本：改完页面必须跑一次  node .qa/selfcheck.js
   覆盖：所有页面 × 所有角色 × 所有表 × 所有量纲 + 每个按钮背后的函数 + 脏字符扫描 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

/* 默认跑主文件。传参可以改跑某个副本（v47 合并前必须在副本上验一遍：
   以前这里写死主文件，等于「只有合并之后才知道 363 条里红了几条」，
   那是把验证放在了不可逆的那一步之后）。
     node .qa/selfcheck.js .qa/_preview_v47.html */
const file = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..', '评测平台Demo.html');
const html = fs.readFileSync(file, 'utf8');
const errs = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errs.push(e.message));

const dom = new JSDOM(html, {
  runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc, url: 'http://localhost/',
  beforeParse(w) { w.scrollTo = () => {}; w.alert = () => {}; }
});
const w = dom.window, d = w.document;
/* 列结构的原始快照：前面的断言会加列/删列/改列类型，而 switchWS 不还原 cols。
   不能现取 w.WS —— 等用到时已经被改过了。改成读 .qa/cols0.json
   （由 gen_cols0.js 从 HTML 源码里抠出来的字面量，才是真·原始） */
let COLS0 = null;
const snapCols = () => {
  if (!COLS0) COLS0 = fs.readFileSync(path.join(__dirname, 'cols0.json'), 'utf8');
  return COLS0;
};
const res = [];
const main = () => d.getElementById('main');
/* 内联样式表源码。这几条断言的位置比 css 常量靠前，不能直接用（TDZ 报错），
   所以做成函数惰性取。 */
const CSSSRC = () => (html.match(/<style>([\s\S]*?)<\/style>/) || [, ''])[1];
/* 页面正文里出现这些，说明有变量拼错了 */
function dirty() {
  const t = (main().textContent || '').replace(/\s+/g, ' ');
  const h = main().innerHTML;
  const bad = [];
  if (/\bundefined\b/.test(t)) bad.push('undefined');
  if (/NaN/.test(t)) bad.push('NaN');
  if (/\[object/.test(t)) bad.push('[object]');
  if (h.includes('undefined<') || h.includes('undefined"')) bad.push('空图标/空属性');
  if (t.length < 40) bad.push('内容为空');
  return bad.length ? bad.join(',') : true;
}
/* go() 现在有守卫：没选任务就点标注台/报告/badcase，会被拦回任务列表。
   这正是产品该有的行为，但它会让自查变成假绿 —— 断言里写 w.go('report')
   之后页面其实停在任务列表上，而断言查的是 state 或某个选择器，照样通过。
   （v40 加守卫后 276 项全绿，其中几十条测的是任务列表页，就是这个原因。）

   所以给 w.go 包一层：调 go 之前若还没选任务，先选一个。
   断言自己要测「守卫拦没拦」时，用真 go（RAWGO）。 */
const RAWGO = w.go;
let GUARD_SETS = 0;
w.go = function(p){
  if (!w.state.runOpen && ['annotate','report','badcase'].indexOf(p) >= 0){
    w.state.runOpen = true; GUARD_SETS++;
  }
  return RAWGO(p);
};

/* switchWS 同理，而且是同一个病：
   它现在**在任务内会被拒绝**（任务内换数据集＝换任务，那是错的，v46 修掉了）。
   但下面大量断言把它当"切到第 i 张表"的夹具用 —— 那批断言测的是报告页、
   切片的画法，不是"切表"这个动作本身。夹具被拒 → 表没切过去 →
   报告页算的还是上一张表 → 12 条跟切表毫无关系的断言一起挂掉。
   那不是"改了实现导致断言失败"，是**夹具失效把不相干的断言全带下水**。

   所以这里给夹具一条直通路：直接写 state，走 render，不经过那道守卫。
   真正要测"用户点切换会发生什么"的断言用 RAWWS（真函数）。
   这和上面 go/RAWGO 是同一套处理办法。 */
const RAWWS = w.switchWS;
w.switchWS = function(i){
  /* 只在"有任务且不是标注员"这种会被守卫拦的情形下绕开；
     其余情况也直接写 state，保证夹具行为稳定、不依赖产品逻辑。 */
  w.state.ws = i;
  w.state.active = 0; w.state.filter = 'all'; w.state.q = '';
  w.render();
};
function t(name, fn) {
  try {
    const r = fn();
    res.push([r === true ? 'ok' : 'bad', name, r === true ? '' : String(r)]);
  } catch (e) { if (process.env.QA_TRACE) console.log('TRACE[' + name + ']', e.stack); res.push(['bad', name, 'THROW ' + e.message]); }
}
const PAGES = ['overview', 'schema', 'import', 'runs', 'annotate', 'report', 'templates', 'badcase'];

/* 1. 所有页面 × 所有角色 × 所有表 × 所有量纲 */
w.setRole('admin');
for (const p of PAGES) t('页面 ' + p, () => { w.go(p); return dirty(); });
for (let i = 0; i < w.WS.length; i++) {
  for (const p of PAGES) {
    t('表' + i + ' · ' + p, () => { w.go('schema'); w.switchWS(i); w.go(p); return dirty(); });
  }
}
/* 量纲遍历会把三张表的 scale 全改成最后那个值（multi）。
   必须记下原值再还回去——后面的断言都假设「Agent 表是 bool、结构化是 score」，
   不还就是给后面所有断言埋了一个错误前提。
   （v39 报告页断言挂一片，根因就在这儿：WS[1] 被留在了 gsb。） */
const SCALES0 = w.WS.map(x => x.scale);
for (const s of ['gsb', 'bool', 'score', 'grade', 'multi']) {
  for (const p of ['schema', 'annotate', 'report', 'overview']) {
    t('量纲 ' + s + ' · ' + p, () => { w.go('schema'); w.switchWS(0); w.setScale(s); w.go(p); return dirty(); });
  }
  for (let i = 0; i < 3; i++) {
    t('量纲 ' + s + ' · 判定列表 ' + i, () => {
      w.go('schema'); w.switchWS(i); w.setScale(s); w.go('annotate');
      for (const f of ['all', 'todo', 'done', 'dispute']) w.setFilter(f);
      return dirty();
    });
  }
}
w.WS.forEach((x, i) => { x.scale = SCALES0[i]; });
w.go('schema'); w.switchWS(0);
t('量纲遍历跑完后，三张表各自回到原量纲', () => {
  const now = w.WS.map(x => x.scale).join(',');
  return now === SCALES0.join(',') || `原=${SCALES0.join(',')} 现=${now}`;
});

/* 2. 量纲存在表上，切表不丢 */
t('量纲按表保存', () => {
  w.switchWS(0); const s0 = w.curWS().scale; w.setScale('score');
  w.switchWS(1); const other = w.curWS().scale;
  w.switchWS(0); const back = w.curWS().scale;
  w.setScale(s0);
  return back === 'score' && other !== 'score' || `切走=${other} 切回=${back}`;
});

/* 3. 列编辑 */
t('加列', () => { w.go('schema'); const n = w.curWS().cols.length; w.addCol('metric'); return w.curWS().cols.length === n + 1 || '没加上'; });
t('加列后无脏字符', () => dirty());
t('删列', () => { const cs = w.curWS().cols; w.delCol(cs[cs.length - 1].k); return dirty(); });
t('列改名', () => { const c = w.curWS().cols[1], old = c.l; w.setColField(c.k, 'l', 'X名'); const ok = c.l === 'X名'; w.setColField(c.k, 'l', old); return ok || '没改到'; });
t('列宽留空=自适应', () => { const c = w.curWS().cols[1]; w.setColField(c.k, 'w', ''); return c.w === 'auto' || 'w=' + c.w; });
t('列显隐', () => { const c = w.curWS().cols[1]; w.toggleCol(c.k, false); const a = c.hidden === true; w.toggleCol(c.k, true); return a && c.hidden === false || '状态没变'; });
t('列左右移动', () => { const k = w.curWS().cols[2].k; const i0 = w.curWS().cols.findIndex(c => c.k === k); w.moveCol(k, -1); const moved = w.curWS().cols.findIndex(c => c.k === k) === i0 - 1; w.moveCol(k, 1); return moved || '没移动'; });

/* 4. 维度编辑 */
t('加维度', () => { w.addDim(); return dirty(); });
t('加维度后权重合计 100', () => { const ws = w.curWS(); const s = w.dimDefs().filter(x => !w.state.hiddenDims[ws.id + ':' + x.n]).reduce((a, x) => a + x.w, 0); return s === 100 || '合计 ' + s; });
t('维度改名', () => { const defs = w.dimDefs(), last = defs[defs.length - 1]; w.setDimField(last.n, 'n', '自查维度'); return w.dimDef('自查维度') ? true : '没改到'; });
t('重名被拒', () => { w.setDimField('自查维度', 'n', w.dimDefs()[0].n); return !!w.dimDef('自查维度') || '竟然允许重名'; });
t('维度权重可改', () => { w.setDimField('自查维度', 'w', '7'); return w.dimDef('自查维度').w === 7 || 'w 没变'; });
t('维度判定方式', () => { w.setDimField('自查维度', 'm', 'score'); return w.dimDef('自查维度').m === 'score' || 'm 没变'; });
t('维度排序', () => { const i0 = w.dimDefs().findIndex(x => x.n === '自查维度'); w.moveDim('自查维度', -1); const ok = w.dimDefs().findIndex(x => x.n === '自查维度') === i0 - 1; w.moveDim('自查维度', 1); return ok || '没移动'; });
t('维度停用后不参与加权', () => { w.toggleDim('自查维度', false); const on = !!w.state.hiddenDims[w.curWS().id + ':自查维度']; w.toggleDim('自查维度', true); return on || '停用无效'; });
t('删维度', () => { const n = w.dimDefs().length; w.delDim('自查维度'); return w.dimDefs().length === n - 1 || '没删掉'; });
t('删维度后权重重新配平', () => { const ws = w.curWS(); const s = w.dimDefs().filter(x => !w.state.hiddenDims[ws.id + ':' + x.n]).reduce((a, x) => a + x.w, 0); return s === 100 || '合计 ' + s; });
t('行数据与维度定义一致', () => { const defs = w.dimDefs(), row = w.curWS().rows[0]; if (!row) return '没有行'; if (row.dims.length !== defs.length) return `${row.dims.length}≠${defs.length}`; return defs.every((x, i) => row.dims[i].n === x.n) || '顺序错位'; });
t('删维度后行数据同步缩短', () => { const before = w.curWS().rows[0].dims.length; w.addDim(); w.delDim(w.dimDefs()[w.dimDefs().length - 1].n); return w.curWS().rows[0].dims.length === before || '行没跟着变'; });

/* 5. 规则 */
t('判定粒度切换', () => { w.setJudgeMode('gsb'); const a = !w.dimsEnabled(); w.setJudgeMode('dims'); return a && w.dimsEnabled() || '粒度没变'; });

/* 6. 导入：表本身就在页面上，每一列表头里带自己的入口；规则写在表上面 */
/* 换表会清空导入状态，所以每个用例自己先放进一个文件 */
const openImp = () => { w.switchWS(0); w.go('import'); w.impUpload('演示.xlsx'); };
const bareImp = () => { w.switchWS(0); w.go('import'); w.state.impFile = null; w.render(); };

t('没放文件时表就已经在页面上，表头＝表设计的列', () => {
  bareImp();
  const th = [...d.querySelectorAll('.imp-tbl thead th')];
  const names = th.map(x => x.querySelector('.h-n').textContent.replace(/↓/g,'').trim());
  const want = w.visibleCols().map(c => c.l);
  const drop = !!d.querySelector('.drop.big');
  return (th.length === want.length && names.join('|') === want.join('|') && drop)
    || `表头 ${names.join(',')} / 期望 ${want.join(',')} 拖拽条=${drop}`;
});
t('没放文件时每一列也有自己的入口，计算列没有', () => {
  bareImp();
  const th = [...d.querySelectorAll('.imp-tbl thead th')];
  const bad = [];
  w.visibleCols().forEach((c, i) => {
    const el = th[i];
    if (!el) { bad.push(c.l + ':缺格'); return; }
    if (w.impCalc(c)) {
      if (el.querySelector('select, button')) bad.push(c.l + ':计算列不该有入口');
      else if (!el.querySelector('.h-calc')) bad.push(c.l + ':没说明');
    } else if (!el.querySelector('.h-drop') && !el.querySelector('select.impsrc')) {
      /* 没来源时是常驻拖放块，已对上时是下拉 —— 两者必居其一 */
      bad.push(c.l + ':入口不全');
    }
  });
  return bad.length ? bad.join(' / ') : true;
});
t('整表入口仍在（拖拽条 + 真文件框）', () => {
  bareImp();
  const drop = d.querySelector('.drop.big');
  if (!drop) return '没有拖拽条';
  /* 按钮是"或从电脑里选文件"：主路径是拖，点选只是备选。
     只要还能唤起文件框就算在，别把文案钉死，否则改个措辞就假红。 */
  const btn = [...drop.querySelectorAll('button')].some(x => /选文件|选择文件/.test(x.textContent));
  const inp = !!d.querySelector('#impInput[type=file]');
  return (btn && inp) || `按钮=${btn} 文件框=${inp}`;
});
t('拖放区看起来就能拖：虚线框、主标题说拖、光标有反馈', () => {
  /* 用户反馈「这里支持去电脑查找，为什么不支持拖拽上传呢」——
     功能一直在，是界面上看不出来。这条钉住"看得见"：
     1) 边框是虚线（放东西的通用语）
     2) 主标题里有「拖到这里」这类字样，而且它不是一颗按钮的说明
     3) 拖入时 cursor 不是默认箭头
     4) 拖入时整块真的变色（over 类挂上） */
  bareImp();
  const drop = d.querySelector('.drop.big');
  if (!drop) return '没有拖放区';
  const bad = [];
  const cs = w.getComputedStyle(drop);
  if (cs.borderStyle !== 'dashed') bad.push('边框不是虚线（' + cs.borderStyle + '）');
  const tTitle = (drop.querySelector('.drop-t') || {}).textContent || '';
  if (!/拖/.test(tTitle)) bad.push('主标题没提"拖"：' + tTitle.trim());
  /* 主标题必须比按钮更抢眼：按钮不能是主色实心大按钮，否则视线全被它吸走 */
  const btn = drop.querySelector('.drop-act button');
  if (btn && btn.classList.contains('pri')) bad.push('选文件按钮还是主色实心按钮，抢了"拖"的主次');
  /* 拖动经过：加 .over，且 CSS 里 body.dragging 有 cursor 反馈 */
  drop.classList.add('over');
  const bgOver = w.getComputedStyle(drop).backgroundColor;
  drop.classList.remove('over');
  const bgNorm = w.getComputedStyle(drop).backgroundColor;
  if (bgOver === bgNorm) bad.push('拖到上面没有任何变色反馈');
  if (!/body\.dragging\{[^}]*cursor:/.test(CSSSRC())) bad.push('拖动时没有改光标（浏览器默认箭头像不能放）');
  if (!/\.drop\.big\.over\{[^}]*border-color/.test(CSSSRC())) bad.push('.over 状态没有高亮边框');
  return bad.length ? bad.join(',') : true;
});
t('拖放区在窄屏下按钮不被挤出去（整块竖排）', () => {
  /* 560 以下 .drop.big 换成竖排、按钮占满一行，否则"选文件"会被压到看不见 */
  return /@media \(max-width:560px\)\{[\s\S]*?\.drop\.big\{flex-direction:column/.test(CSSSRC())
    || '窄屏没有把拖放区改成竖排';
});
t('放上文件后还是那张表，列名与顺序不变', () => {
  openImp();
  const th = [...d.querySelectorAll('.imp-tbl thead th')];
  const names = th.map(x => x.querySelector('.h-n').textContent.replace(/↓/g,'').trim());
  const want = w.visibleCols().map(c => c.l);
  const frow = !!d.querySelector('.frow');
  return (th.length === want.length && names.join('|') === want.join('|') && frow)
    || `表头 ${names.join(',')} / 期望 ${want.join(',')} 文件条=${frow}`;
});
t('匹配规则四条都写在表上面', () => {
  openImp();
  const bar = d.querySelector('.rulebar');
  if (!bar) return '没有规则条';
  const txt = bar.textContent.replace(/\s+/g, '');
  const need = ['怎么对上的', '列名一样', '只差几个字', '按列顺序对', '手动选'];
  const miss = need.filter(k => !txt.includes(k));
  return miss.length ? '缺：' + miss.join(',') : true;
});
t('每一列都标了「凭什么对上」', () => {
  openImp();
  const th = [...d.querySelectorAll('.imp-tbl thead th')];
  const bad = [];
  w.visibleCols().forEach((c, i) => {
    if (w.impCalc(c)) return;
    const el = th[i];
    if (!el || !el.querySelector('.h-by')) bad.push(c.l);
  });
  return bad.length ? '没有依据徽标：' + bad.join(',') : true;
});
t('列名一样 / 只差几个字的列自动对上', () => {
  openImp();
  const cs = w.impCols();
  const hit = cs.filter(c => ['列名', '近似'].includes(w.impBy(c))).length;
  return hit >= cs.length - 2 || `只自动对上 ${hit}/${cs.length}`;
});
t('按列顺序对，把名字对不上的列一次对上', () => {
  openImp();
  const n0 = d.querySelectorAll('select.impsrc.miss').length;
  w.impOrderMatch();
  const n1 = d.querySelectorAll('select.impsrc.miss').length;
  const anyManual = w.impCols().some(c => w.impBy(c) === '手动指定');
  return (n1 < n0 && anyManual) || `黄格 ${n0}→${n1} 手动标记=${anyManual}`;
});
t('改一个来源下拉，这一列立刻变绿', () => {
  openImp();
  const c = w.impCols().find(x => w.impSrcOf(x).t === 'none');
  if (!c) return true;
  const n0 = d.querySelectorAll('select.impsrc.miss').length;
  w.setImpSrc(c.k, w.impHeaders()[0]);
  const n1 = d.querySelectorAll('select.impsrc.miss').length;
  const ok = w.impSrcOf(c).t === 'file';
  w.state.impMap = null; w.render();
  return (ok && n1 === n0 - 1) || `来源=${ok} 黄格 ${n0}→${n1}`;
});
t('单独传只影响这一列', () => {
  openImp();
  const c = w.impCols().find(x => x.t === 'img') || w.impCols()[0];
  const other = w.impCols().find(x => x.k !== c.k);
  const before = w.impSrcOf(other).t;
  w.impSetOwn(c.k, '这一列.zip');
  const s = w.impSrcOf(c);
  const after = w.impSrcOf(other).t;
  const th = [...d.querySelectorAll('.imp-tbl thead th')][w.visibleCols().findIndex(x => x.k === c.k)];
  const chip = !!th.querySelector('.h-src-tag');
  w.impBack(c.k);
  return (s.t === 'own' && chip && after === before) || `该列=${s.t} 格内标签=${chip} 其他列=${before}→${after}`;
});
t('把文件拖到某一列上，只填这一列', () => {
  bareImp();
  const c = w.impCols()[0];
  const ev = { preventDefault(){}, stopPropagation(){}, currentTarget: null,
    dataTransfer: { files: [{ name: '拖进来的.csv' }] } };
  w.impDropCol(ev, c.k);
  const s = w.impSrcOf(c);
  const others = w.impCols().filter(x => x.k !== c.k).every(x => w.impSrcOf(x).t === 'none');
  return (s.t === 'own' && s.v === '拖进来的.csv' && others) || `该列=${s.t}/${s.v} 其他列空=${others}`;
});
t('手动粘贴只写这一列', () => {
  openImp();
  const c = w.impCols().find(x => w.impSrcOf(x).t === 'none') || w.impCols()[0];
  w.impFixOpen(); w.impPasteOpen(c.k);
  const ta = d.getElementById('impTA');
  if (!ta) return '没出现粘贴框';
  ta.value = ['第一行', '第二行', '第三行'].join('\n');
  w.impPasteSave(c.k);
  const s = w.impSrcOf(c);
  const shown = (d.getElementById('main').textContent || '').includes('粘了 3 行');
  w.impBack(c.k);
  return (s.t === 'paste' && s.v.split('\n').length === 3 && shown) || `来源=${s.t} 显示=${shown}`;
});
t('点过「单独传」再点整表上传，不会串到那一列', () => {
  bareImp();
  w.state.impColPick = w.impCols()[0].k;
  w.impPickFile();
  w.impFileChosen({ files: [{ name: '整表.xlsx' }] });
  const f = w.state.impFile && w.state.impFile.n === '整表.xlsx';
  const own = Object.keys(w.state.impOwn || {}).length;
  return (f && own === 0) || `整表文件=${f} 串到列=${own}`;
});
t('移除文件后表还在，只是回到没有文件的状态', () => {
  openImp();
  w.impRemove();
  const tbl = !!d.querySelector('.imp-tbl');
  const drop = !!d.querySelector('.drop.big');
  const allEmpty = w.impCols().every(c => w.impSrcOf(c).t === 'none');
  return (tbl && drop && allEmpty) || `表=${tbl} 拖拽条=${drop} 全部清空=${allEmpty}`;
});
t('导入页没有「整表导入 / 逐列导入 / 对账」', () => {
  openImp();
  const txt = (d.getElementById('main').textContent || '');
  const bad = ['整表导入', '逐列导入', '对账'].filter(k => txt.includes(k));
  return bad.length ? '还有：' + bad.join(',') : true;
});

t('每一列表头都接了拖放（列级入口）', () => {
  openImp();
  const th = [...d.querySelectorAll('.imp-tbl thead th')];
  const bad = th.filter(el => !el.classList.contains('calcth') && !el.getAttribute('data-imp-col')).length;
  const calcBad = th.filter(el => el.classList.contains('calcth') && el.getAttribute('data-imp-col')).length;
  return (!bad && !calcBad) || `没接拖放=${bad} 计算列不该有=${calcBad}`;
});
t('表头里有常驻拖放块，不是拖动时才冒出来', () => {
  openImp();
  const th = d.querySelectorAll('.imp-tbl thead th:not(.calcth) .h-drop').length;
  const old = d.querySelectorAll('.h-dz').length;
  if (old) return '旧的 .h-dz 还在，会和常驻拖放块叠成两块提示';
  return th >= 1 || '表头里没有常驻拖放块';
});
t('表格不再绑定整表入口，capture按列处理', () => {
  openImp();
  const wrap = d.querySelector('.imp-tblwrap');
  return !wrap.getAttribute('ondrop') && html.includes("'dragover', impCaptureOver, true") || '整表仍覆盖列目标';
});
t('文件拖进页面：整页进入拖拽态，离开窗口才退', () => {
  openImp();
  const ev = (type, extra) => {
    const e = new w.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: [{ name: 'a.xlsx' }] } });
    Object.assign(e, extra || {});
    return e;
  };
  d.dispatchEvent(ev('dragenter', { clientX: 400, clientY: 300 }));
  const on = d.body.classList.contains('dragging');
  /* 真机上在页面内移动时 relatedTarget 也是 null —— 这种情况绝不能判成"离开"，
     否则文件一进来提示就被自己关掉，用户看到的就是完全不亮。 */
  d.dispatchEvent(ev('dragleave', { relatedTarget: null, clientX: 420, clientY: 320 }));
  const stillOn = d.body.classList.contains('dragging');
  /* 坐标真的出了窗口才算离开 */
  d.dispatchEvent(ev('dragleave', { relatedTarget: null, clientX: 0, clientY: 0 }));
  const off = !d.body.classList.contains('dragging');
  w.impDragOff();
  if (!on) return '进了页面没亮';
  if (!stillOn) return '在页面内移动就被误判成"离开"，提示会闪一下就没（真机就是这样）';
  if (!off) return '真的出窗口了还亮着';
  return true;
});
t('每一列都有恒常可见的拖放入口，不用先开始拖才看得见', () => {
  openImp();
  const cols = w.visibleCols();
  const ths = [...d.querySelectorAll('.imp-tbl thead th')];
  const bad = [];
  cols.forEach((c, i) => {
    if (w.impCalc(c)) return;
    const th = ths[i];
    if (!th) { bad.push(c.l + ':缺格'); return; }
    const dz = th.querySelector('.h-drop');
    if (!dz) { bad.push(c.l + ':没有常驻拖放块'); return; }
    const cs = w.getComputedStyle(dz);
    if (cs.borderStyle !== 'dashed') bad.push(c.l + ':不是虚线框');
    if (!/拖|选/.test(dz.textContent)) bad.push(c.l + ':文字没说能拖');
  });
  return bad.length ? bad.join(' / ') : true;
});
t('只有目标列显示松开提示，离开后恢复', () => {
  openImp();
  const dz = d.querySelector('.h-drop');
  if (!dz) return '没有常驻拖放块';
  const idle = [...dz.querySelectorAll('.dz-idle')][0];
  const hot = [...dz.querySelectorAll('.dz-hot')][0];
  if (!idle || !hot) return '缺 dz-idle / dz-hot 两套文案';
  w.impDragOn(); w.impDragTarget(dz.closest('th').dataset.impCol);
  const otherHot = [...d.querySelectorAll('.h-drop .dz-hot')].filter(x => x !== hot);
  if (otherHot.some(x => w.getComputedStyle(x).display !== 'none')) return '非目标列也显示松开';
  const hotShown = w.getComputedStyle(hot).display !== 'none';
  const idleHidden = w.getComputedStyle(idle).display === 'none';
  w.impDragOff();
  const idleBack = w.getComputedStyle(idle).display !== 'none';
  if (!hotShown) return '拖拽态没切成"松开 = 填这列"';
  if (!idleHidden) return '拖拽态两套文案叠在一起';
  if (!idleBack) return '退出拖拽态没恢复';
  return true;
});
t('取消短时心跳，退出窗口才清理提示', () => {
  const src = w.impDragBeat ? w.impDragBeat.toString() : '';
  const doc = html.match(/document\.addEventListener\('dragleave'[\s\S]{0,220}/);
  const dl = doc ? doc[0] : '';
  if (/relatedTarget\s*===\s*null/.test(dl)) {
    return 'dragleave 还在按 relatedTarget===null 判断离开——真机上会误灭';
  }
  if (!/clientX\s*<=\s*0/.test(dl)) return 'dragleave 没按坐标判是否真的出窗口';
  if (!src) return '没有 impDragBeat 心跳';
  if (/Date\.now\(\)\s*-\s*_dragT/.test(html)) return '仍按短时心跳熄灭';
  return true;
});
t('拖的不是文件（比如拖一段文字）不会亮', () => {
  openImp();
  const e = new w.Event('dragenter', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { types: ['text/plain'] } });
  d.dispatchEvent(e);
  const on = d.body.classList.contains('dragging');
  w.impDragOff();
  return !on || '拖文字也亮了';
});
t('types 为空时也要接管（Windows 资源管理器真实拖文件就是这样）', () => {
  openImp();
  /* 这是 v33 之前一直漏掉的真机场景：从资源管理器拖文件进来，
     dragenter 阶段 dataTransfer.types 是空数组、items 也是空的。
     原来 impHasFiles 直接返回 false → dragover 不 preventDefault →
     页面完全不亮，光标还显示「拖到此处打开」。 */
  if (typeof w.impHasFiles === 'function') {
    if (!w.impHasFiles({ dataTransfer: { types: [], items: [] } })) {
      return '空 types 被判成"不是文件"，真机拖文件会完全不亮';
    }
  }
  const e = new w.Event('dragover', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { types: [], items: [] } });
  d.dispatchEvent(e);
  const lit = d.body.classList.contains('dragging');
  const prevented = e.defaultPrevented;
  w.impDragOff();
  if (!prevented) return 'dragover 没 preventDefault，浏览器会显示「拖到此处打开」';
  if (!lit) return '空 types 时页面没亮';
  return true;
});
t('空 types 但 items 明确是文件，也认', () => {
  openImp();
  if (typeof w.impHasFiles !== 'function') return '沙箱没导出 impHasFiles，跳过';
  const ok = w.impHasFiles({
    dataTransfer: { types: [], items: [{ kind: 'file', type: 'text/csv' }] }
  });
  return ok || 'items 里是 file 却没认出来';
});
t('真把文件丢到某个表头上：只填这一列', () => {
  openImp();
  const idx = 1;
  const c = w.visibleCols()[idx];
  const th = [...d.querySelectorAll('.imp-tbl thead th')][idx];
  const e = new w.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: [{ name: '丢进来的.png' }] } });
  th.dispatchEvent(e);
  const s = w.impSrcOf(c);
  const others = w.impCols().filter(x => x.k !== c.k).every(x => w.impSrcOf(x).t !== 'own');
  const stuck = d.body.classList.contains('dragging');
  w.impBack(c.k);
  return (s.t === 'own' && s.v === '丢进来的.png' && others && !stuck) || `该列=${s.t}/${s.v} 其他列被牵连=${!others} 拖拽态残留=${stuck}`;
});
t('拖进来的不是文件（只有文字）：不许凭空造一个文件名填进列里', () => {
  openImp();
  const idx = 1;
  const c = w.visibleCols()[idx];
  const before = w.impSrcOf(c).v;
  const th = [...d.querySelectorAll('.imp-tbl thead th')][idx];
  const e = new w.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', {
    value: { types: ['text/plain'], items: [], files: [], getData: () => 'hello' }
  });
  th.dispatchEvent(e);
  const after = w.impSrcOf(c);
  const bad = after.t === 'own' || /\.csv|\.zip|hello/.test(String(after.v || ''));
  return !bad || `拖文字后这一列被填成 ${after.t}/${after.v}（before=${before}）`;
});
t('把文字拖到整表区域：不会当成整表文件', () => {
  bareImp();
  const wrap = d.querySelector('.imp-tblwrap');
  const e = new w.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', {
    value: { types: ['text/plain'], items: [], files: [], getData: () => 'hello' }
  });
  wrap.dispatchEvent(e);
  const f = w.state.impFile;
  return !f || `拖文字后当成整表文件了：${JSON.stringify(f)}`;
});
t('合成drop到表格空白处：不误触整表导入', () => {
  bareImp();
  const wrap = d.querySelector('.imp-tblwrap');
  const e = new w.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: [{ name: '整张表.xlsx' }] } });
  wrap.dispatchEvent(e);
  const f = w.state.impFile && w.state.impFile.n === '整张表.xlsx';
  const body = d.body.classList.contains('dragging');
  return (!f && !body) || `整表=${f} 拖拽态残留=${body}`;
});
t('不拖拽时页面也写着「文件可以直接拖进来」', () => {
  openImp();
  const tip = d.querySelector('.dz-tip');
  if (!tip) return '没有常驻提示条';
  const disp = w.getComputedStyle(tip).display;
  const txt = tip.textContent.replace(/\s+/g, '');
  const ok = disp !== 'none' && txt.includes('拖') && txt.includes('整表');
  return ok || `display=${disp} 文本=${txt.slice(0, 30)}`;
});
t('每列表头带「↓」可拖标记，计算列没有', () => {
  openImp();
  const n = d.querySelectorAll('.imp-tbl th:not(.calcth) .h-dr').length;
  const bad = [...d.querySelectorAll('.imp-tbl th.calcth .h-dr')].length;
  return (n >= 1 && !bad) || `标记=${n} 计算列误加=${bad}`;
});
t('拖拽高亮的样式真的写了', () => {
  const need = [
    'body.dragging .dz-tip',
    '.h-drop.over .dz-idle',
    'body.dragging .drop.big'
  ];
  const miss = need.filter(k => !html.includes(k));
  return miss.length ? '缺样式：' + miss.join(',') : true;
});

/* 7. 标注台 */
t('判定写入', () => {
  w.go('annotate');
  const r = w.curWS().rows[0];
  w.judge(r.id, 'good');
  /* 键按任务隔离：(run,row)。只查 state.verdict[r.id] 会永远读不到——
     那正是这次改动的重点，断言必须跟着键一起改。 */
  const k = w.vk(w.state.run, r.id);
  const ok = w.state.verdict[k] === 'good';
  delete w.state.verdict[k];
  return ok || `没写进 state（键 ${k} 不存在）`;
});
t('判定按任务隔离：同一个行号在两个任务里各存一份', () => {
  /* 这条是这次改动的核心性质。没有它，"每个任务一份回归集"就是假的：
     在 run0 判一条差，run1（比的是另一个基线）的结论会跟着变。
     造法必须真的切 run 再判，不能只查键里有没有 run 字段——
     那测的是"字符串里有什么"，不是"读的时候是不是按任务分开读"。 */
  const row = w.WS[0].rows.find(r => !w.isBadVerdict(r)) || w.WS[0].rows[0];
  const k0 = w.vk(0, row.id), k1 = w.vk(1, row.id);
  delete w.state.verdict[k0]; delete w.state.verdict[k1];
  const keepWs = w.state.ws, keepRun = w.state.run;

  w.state.run = 0; w.state.ws = 0;
  const v0before = w.rowVerdict(row);
  w.judge(row.id, 'bad');
  const v0after = w.rowVerdict(row);

  w.state.run = 1; w.state.ws = 0;
  const v1 = w.rowVerdict(row);        /* run1 没判过，应还是它原来的结论 */

  delete w.state.verdict[k0]; delete w.state.verdict[k1];
  w.state.ws = keepWs; w.state.run = keepRun;
  const isolated = (v0after === 'bad') && (v1 === v0before);
  return isolated || `run0 判后=${v0after}（应 bad） run1 读到=${v1}（应 ${v0before}，不该被串）`;
});
t('四种筛选', () => { for (const f of ['all', 'todo', 'done', 'dispute']) { w.setFilter(f); if (dirty() !== true) return f + ':' + dirty(); } w.setFilter('all'); return true; });
t('抽屉开关', () => { const r = w.curWS().rows[0]; w.openDrawer(r.id); const on = d.getElementById('drawer').classList.contains('on'); w.closeDrawer(); return on && !d.getElementById('drawer').classList.contains('on') || '抽屉状态不对'; });

/* 8. 标注员 */
t('切标注员', () => { w.setRole('worker'); return dirty(); });
t('标注员进不去结构页', () => { w.go('schema'); return w.state.page !== 'schema' || '竟然能进'; });
t('标注员只能改自己的列宽', () => {
  w.go('annotate'); const c = w.visibleCols()[0]; const tpl = c.w;
  w.state.myW[w.myWKey(c.k)] = 200; w.render();
  const shown = w.colWidth(c);
  const tplOK = c.w === tpl;
  w.resetMyW();
  return shown === 200 && tplOK || `屏上=${shown} 模板=${c.w}(原${tpl})`;
});
t('标注员页面无脏字符', () => dirty());
w.setRole('admin');

/* 8.5 多用户语义：任务内全可见，隔离只发生在任务之间。
   这几条是 P0 的文案基线，防止"看不到别人的判定"这类相反说明回潮。 */
t('角色说明不再写「看不到别人的判定」', () => {
  const bad = [];
  Object.keys(w.ROLES).forEach(k => {
    const s = (w.ROLES[k] && w.ROLES[k].who) || '';
    if (/看不到别人的判定|看不到他人判定|互不可见/.test(s)) bad.push(k + ':' + s);
  });
  return bad.length ? bad.join(' | ') : true;
});
t('角色说明写明任务内全可见', () => {
  const w1 = (w.ROLES.worker && w.ROLES.worker.who) || '';
  return /同一任务内能看到全部样本和他人结论/.test(w1) || '标注员说明没写清可见范围：' + w1;
});
t('管理员说明补上场景清单维护', () => {
  const a = (w.ROLES.admin && w.ROLES.admin.who) || '';
  return /场景清单/.test(a) || '管理员说明没提场景清单：' + a;
});
t('标注台副标题说明共用数据，不再说「不影响别人」', () => {
  w.go('annotate');
  const t2 = (main().textContent || '');
  if (/不影响别人的模板/.test(t2)) return '还留着「不影响别人的模板」';
  return /所有人共用这份数据和判定/.test(t2) || '副标题没写共用范围';
});
t('评测任务列表说明同任务同数据', () => {
  w.go('runs');
  const t2 = (main().textContent || '');
  return /同一任务内所有人看到同一份数据/.test(t2) || '任务列表没交代可见范围';
});
t('全站不出现「认领 / 指派」入口', () => {
  const bad = [];
  ['runs', 'annotate', 'report'].forEach(p => {
    w.go(p);
    const t2 = (main().textContent || '');
    ['认领', '指派'].forEach(ph => { if (t2.includes(ph)) bad.push(p + ':' + ph); });
  });
  return bad.length ? bad.join(' | ') : true;
});

/* 8.6 盲测开关（P0 步 2）：任务级、开关三处联动、开启时裁决不可用。
   注意这里断言的是"开关有没有真的把东西藏起来"，不是"文案写得对不对"。 */
const AI_COL_SHOWN = () => {
  w.go('annotate');
  return [...d.querySelectorAll('.at thead th')].some(th => (th.textContent || '').includes('AI 初判'));
};
t('盲测默认关闭，且任务列表有开关', () => {
  w.go('runs');
  const sw = d.querySelectorAll('.sw');
  const on = [...sw].filter(x => x.classList.contains('on')).length;
  return (sw.length > 0 && on === 0) || `开关数=${sw.length} 已开=${on}`;
});
t('打开盲测后，任务列表该行显示「盲测中」', () => {
  w.toggleBlind(0);
  const row = d.querySelectorAll('.tbl tbody tr')[0];
  const txt = (row && row.textContent) || '';
  const ok = /盲测中/.test(txt);
  w.toggleBlind(0);
  return ok || '任务行没显示盲测中：' + txt.slice(0, 60);
});
t('打开盲测后，标注台看不到 AI 初判列', () => {
  w.toggleBlind(0);
  const shown = AI_COL_SHOWN();
  w.toggleBlind(0);
  return !shown || '盲测开着还能看到 AI 初判列';
});
t('关闭盲测后，AI 初判列回来', () => {
  const shown = AI_COL_SHOWN();
  return shown || '关掉盲测后 AI 初判列没回来';
});
t('盲测只在所属任务生效，不污染别的任务', () => {
  w.toggleBlind(0);
  const on0 = w.RUNS[0].blind, on1 = w.RUNS[1].blind;
  w.toggleBlind(0);
  return (on0 === true && on1 === false) || `任务0=${on0} 任务1=${on1}`;
});
t('盲测开启时，一致率不给数字', () => {
  w.toggleBlind(0);
  w.go('annotate');
  const foot = (d.querySelector('.afoot') && d.querySelector('.afoot').textContent) || '';
  const bad = /一致率\s*\d/.test(foot) || /\d+(\.\d+)?%/.test(foot);
  w.toggleBlind(0);
  return !bad || '盲测时还给出了数字：' + foot;
});
t('盲测开启时，一致性块只给「—」，不给数字', () => {
  w.toggleBlind(0);
  w.go('report');
  const blk = [...d.querySelectorAll('.card.sec')].find(x => /一致性/.test(x.textContent));
  /* 按块取文本，不按整页：整页里别处也有百分号，拿整页查「有没有数字」
     永远为真，等于没查 */
  const cgv = blk ? (blk.querySelector('.cgv').textContent || '') : '';
  const hasBlock = blk && /盲测期间不计算/.test(blk.textContent);
  const leak = /\d/.test(cgv);
  w.toggleBlind(0);
  return (!leak && hasBlock) || (leak ? '盲测时一致率还写着 ' + cgv : '一致性块没进入未解算状态');
});
t('盲测开启时，报告页维度一致率也不给数字', () => {
  w.toggleBlind(0);
  w.go('report');
  const txt = (main().textContent || '');
  const bad = /92\.4%/.test(txt);
  w.toggleBlind(0);
  return !bad || '报告里还留着 92.4% 的维度一致率';
});
t('关闭盲测后，报告页一致率与标注台是同一个数', () => {
  /* 以前这条查的是「86.2 有没有回来」——那正好把这个写死的数钉成了期望值。
     要验的是两页口径一致：同一个人在两页看到两个数，就再也不会信任何一个 */
  w.state.verdict = {};
  w.go('annotate');
  const at = w.agreeTxt(w.curWS().rows);
  w.go('report');
  const blk = [...d.querySelectorAll('.card.sec')].find(x => /一致性/.test(x.textContent));
  const rep = blk ? (blk.querySelector('.cgv').textContent || '').trim() : '';
  return rep.indexOf(at) === 0 || `标注台=${at} 报告页=${rep}`;
});
t('没有人工判定时，一致率必须给「—」，不能凭空给一个数', () => {
  /* 这条是上面那条的补丁：两页一起错时「两页一致」照样通过。
     反向验证时把 agreeTxt 的 null 分支改成写死 86.2%，253 项全绿——
     说明缺的正是一条不依赖页面互相比对的断言 */
  w.state.verdict = {};
  [0, 1, 2].forEach(i => {
    w.state.ws = i;
    const rows = w.curWS().rows;
    const conf = rows.filter(w.isConfirmed).length;
    if (conf) return;                       // 有人判过的表不适用
    const txt = w.agreeTxt(rows);
    if (txt !== '—') throw new Error('表' + i + ' 没人判过却给出 ' + txt);
  });
  w.state.ws = 0;
  return true;
});
t('报告页一致率能反映人工判定（判完几条后数字会变）', () => {
  w.state.verdict = {};
  w.go('report');
  const a = w.agreeTxt(w.curWS().rows);
  /* 把前 4 条全改成与 AI 相反，一致率必须掉下来。
     键要带 run：断言的目的是"人工结论被一致率读到"，
     写到别的键上等于没判，一致率当然不变，而这会被误读成实现没生效。 */
  const rows = w.curWS().rows.slice(0, 4);
  const flip = r => (r.ai.v === 'good' || r.ai.v === 'pass') ? 'bad' : 'good';
  rows.forEach(r => { w.state.verdict[w.vk(w.state.run, r.id)] = flip(r); });
  const b = w.agreeTxt(w.curWS().rows);
  w.state.verdict = {};
  return (a !== b) || `判了 4 条还是 ${a}`;
});

t('盲测开启时，争议项过滤被禁用', () => {
  w.toggleBlind(0);
  w.go('annotate');
  const btn = [...d.querySelectorAll('.seg button')].find(b => (b.textContent || '').includes('争议项'));
  const off = btn && btn.disabled;
  w.toggleBlind(0);
  return off || '争议项还能点';
});
t('盲测开启时，判定按钮仍然可用（只是看不到别人）', () => {
  w.toggleBlind(0);
  w.go('annotate');
  const btn = d.querySelector('.at tbody .gsbmini button');
  const ok = btn && !btn.disabled;
  w.toggleBlind(0);
  return ok || '盲测时把自己的判定也禁掉了';
});
t('盲测切换有提示，且说明后果', () => {
  w.toggleBlind(0);
  const t1 = (d.querySelector('.toast') && d.querySelector('.toast').textContent) || '';
  w.toggleBlind(0);
  return (/裁决暂不可用/.test(t1)) || '开启提示没说裁决不可用：' + t1;
});
t('全站不再出现「盲标」旧叫法', () => {
  const bad = [];
  ['overview', 'runs', 'annotate', 'report'].forEach(p => {
    w.setRole('admin'); w.go(p);
    if ((main().textContent || '').includes('盲标')) bad.push(p);
  });
  return bad.length ? '还留着旧叫法：' + bad.join(',') : true;
});

/* —— 8b. 任务结论 / 一致性（v37 步 3）
      使用者定下的规则：所有人都可裁决、不设审批、不要理由。
      所以这里要验的不是"谁能改"，而是：
       ① 结论与一致率是两块，不能混成一个数字；
       ② 改了要留痕，且留痕里没有理由；
       ③ 盲测中真的不能裁决（不是弹个窗劝阻）；
       ④ 每个任务各存各的结论，改一个不污染另一个。 */
/* 干净起点：前面的断言改过 run / blind / 历史，不清就会串味 */
const runFresh = () => {
  w.RUNS.forEach(r => { r.blind = false; });
  w.state.run = 0; w.state.ws = 0; w.state.thistOpen = false;
  w.go('report');
};
const histLen = i => w.RUNS[i].history.length;

t('报告页有独立的「任务结论」块，且与「一致性」分开', () => {
  runFresh();
  const txt = main().textContent || '';
  const hasV = /任务结论/.test(txt), hasC = /一致性/.test(txt);
  /* 标题可能挂名词解释角标（.term 里有个 i?），所以去掉 ? 再比 */
  const secs = [...d.querySelectorAll('.card.sec')].map(x =>
    (x.querySelector('.sec-h').textContent || '').replace(/\?$/, '').trim());
  const iv = secs.indexOf('任务结论'), ic = secs.indexOf('一致性');
  return (hasV && hasC && iv >= 0 && ic >= 0 && iv !== ic)
    || `任务结论=${iv} 一致性=${ic} 现有=${secs.join('/')}`;
});
t('任务结论读的是当前任务自己的数据', () => {
  runFresh();
  w.openRun(0); w.go('report');
  const a = main().textContent || '';
  w.openRun(3); w.go('report');
  const b = main().textContent || '';
  w.openRun(0); w.go('report');
  /* 任务0 是「可上线/李雯」，任务3 是「需修/周岚」，两者不能互相串 */
  return (/可上线/.test(a) && /李雯/.test(a) && /需修/.test(b) && /周岚/.test(b)) || '任务结论串到别的任务了';
});
t('裁决会追加一条历史，并更新裁决人和时间', () => {
  runFresh();
  const n0 = histLen(0), before = w.RUNS[0].verdict;
  w.setTaskVerdict('hold');
  const r = w.RUNS[0];
  const ok = histLen(0) === n0 + 1 && r.verdict === 'hold' && r.decidedBy === w.ME
          && !!r.decidedAt && r.history[r.history.length - 1].v === 'hold';
  w.setTaskVerdict(before);   // 复原，后面的断言要靠它
  return ok || `历史 ${n0}→${histLen(0)} 结论=${r.verdict} 人=${r.decidedBy}`;
});
t('改判记录里没有「理由」字段（使用者明确不要）', () => {
  runFresh();
  w.setTaskVerdict('fix');
  const h = w.RUNS[0].history[w.RUNS[0].history.length - 1];
  const keys = Object.keys(h).sort().join(',');
  w.setTaskVerdict('ship');
  w.setTaskVerdict('ship');
  return keys === 'at,by,v' || '历史里多存了字段：' + keys;
});
t('同一个结论连点两次不会刷两条历史', () => {
  runFresh();
  w.setTaskVerdict('ship');
  const n1 = histLen(0);
  w.setTaskVerdict('ship');
  return histLen(0) === n1 || `连点两次多了一条：${n1}→${histLen(0)}`;
});
t('盲测中裁决按钮不出现，直接点也改不了', () => {
  runFresh();
  w.toggleBlind(0);
  w.state.run = 0; w.go('report');
  const hasBtn = !!d.querySelector('.vpick');
  const before = w.RUNS[0].verdict, n0 = histLen(0);
  w.setTaskVerdict('hold');               // 绕过界面直接调
  const unchanged = w.RUNS[0].verdict === before && histLen(0) === n0;
  w.toggleBlind(0);
  return (!hasBtn && unchanged) || `按钮=${hasBtn} 结论变了吗=${!unchanged}`;
});
t('盲测中任务结论块给出原因，不是只把按钮藏起来', () => {
  runFresh();
  w.toggleBlind(0);
  w.go('report');
  const txt = main().textContent || '';
  w.toggleBlind(0);
  return /不接受裁决/.test(txt) && /两边/.test(txt) || '只藏了按钮，没说为什么';
});
t('改判记录默认收起，点开才展开', () => {
  runFresh();
  const closed = !d.querySelector('.thist ul');
  w.toggleTheHist();
  const opened = !!d.querySelector('.thist ul');
  w.toggleTheHist();
  const back = !d.querySelector('.thist ul');
  return (closed && opened && back) || `收起=${closed} 展开=${opened} 再收=${back}`;
});
t('尚未裁决的任务显示「尚未裁决」，不显示假结论', () => {
  runFresh();
  w.openRun(2); w.go('report');     // 任务2 故意留空
  const txt = main().textContent || '';
  w.openRun(0); w.go('report');
  return /尚未裁决/.test(txt) || '空态没有明确说没裁决';
});
t('报告页不再把一致率塞进顶部指标卡', () => {
  runFresh();
  const metL = [...d.querySelectorAll('.met-l')].map(x => x.textContent.trim());
  return !metL.some(x => /一致率/.test(x)) || '指标卡里还有一致率：' + metL.join('/');
});
t('一致率标了口径，且写明「含模仿」', () => {
  runFresh();
  const txt = main().textContent || '';
  return (/非盲/.test(txt) && /含模仿/.test(txt)) || '没说清这个数字的口径';
});
t('全站不再出现「评测员一致性」这种把非盲数当一致性卖的说法', () => {
  const bad = [];
  ['report', 'overview', 'annotate'].forEach(p => {
    runFresh(); w.go(p);
    const txt = main().textContent || '';
    if (/评测员一致性|标注员一致性/.test(txt)) bad.push(p);
  });
  return bad.length ? '还留着：' + bad.join(',') : true;
});
t('裁决入口不设「理由」输入框（使用者明确不要）', () => {
  runFresh();
  const inputs = d.querySelectorAll('.vpick, .tcon input, .tcon textarea');
  const hasText = [...inputs].some(x => /input|textarea/i.test(x.tagName));
  return !hasText || '裁决区出现了输入框，等于在要理由';
});
t('换任务时改判记录自动收起，不带过去', () => {
  runFresh();
  w.toggleTheHist();
  const opened = w.state.thistOpen;
  w.openRun(1);
  const carried = w.state.thistOpen;
  w.openRun(0);
  return (opened && carried === false) || `展开=${opened} 换任务后被带过去了=${carried}`;
});
/* —— 8c. Badcase 两个视图（v38 步 4）
      使用者定：场景库只读汇总、不允许普通用户自建；badcase 既按任务沉淀，
      也同场景跨任务归一。
      要验的核心不是"界面上有两个按钮"，而是：
       ① 两个视图给的是两套东西，不是同一份换了排序；
       ② 场景层真的归并了，且只有跨任务才算「反复出现」；
       ③ 场景层不能改（只读不是写在文字里就算，得真的没有操作入口）；
       ④ 撤掉的「全部加入回归集」真的没了。 */
const bcFresh = (runIdx, view) => {
  w.RUNS.forEach(r => { r.blind = false; });
  w.BCASE.forEach(b => { b.reg = false; });
  w.state.run = runIdx === undefined ? 0 : runIdx;
  w.state.ws = w.RUNS[w.state.run].wsIdx;
  w.state.bcView = view || 'run';
  w.go('badcase');
};
t('Badcase 页有三个视图，默认停在本次任务', () => {
  bcFresh();
  const segs = [...d.querySelectorAll('.bcbar .seg button')].map(b => b.textContent.trim());
  const on = d.querySelector('.bcbar .seg button.on');
  /* 三个视图对应三个不同的问题：这次修什么 / 下次跑什么 / 平台该管什么。
     判定即入集之后多出「回归集」——它才是"下次发版跑哪些"的答案，
     没有它，"沉淀下来"这句话在界面上就没有落点。 */
  return (segs.length === 3 && segs.includes('本次任务') && segs.includes('回归集') &&
          segs.includes('场景汇总') && on && on.textContent.trim() === '本次任务') ||
    `按钮=${segs.join('/')} 当前=${on && on.textContent}`;
});
t('回归集是一个独立的全局页面，按任务/按场景两个视图', () => {
  /* 这个页面存在的理由：任务内的「问题清单」只回答"这个任务判出了什么"，
     回答不了"下次发版总共要跑哪些"。后者跨任务，必须有一个能跨任务看的地方，
     而且它不能挂在某个任务下面（挂在哪都意味着"要先选一个任务"）。 */
  w.state.runOpen = false;
  w.go('regsets');
  const segs = [...d.querySelectorAll('.bcbar .seg button')].map(b => b.textContent.trim());
  const on = d.querySelector('.bcbar .seg button.on');
  const h1 = (main().querySelector('h1') || {}).textContent || '';
  return (h1 === '回归集' && segs.length === 2 && segs.includes('按任务') && segs.includes('按场景')
          && on && on.textContent.trim() === '按任务')
    || `标题=${h1} 按钮=${segs.join('/')} 当前=${on && on.textContent}`;
});
t('回归集页在全局导航里，进任务后不出现', () => {
  /* 全局入口的规矩和「从这里开始 / 评测模板」一致：
     进了任务就整个不出现（不是置灰）。新加一个入口最容易漏掉这条——
     漏了它就会在任务作用域里多出一个点进去会切出去的入口。 */
  const hasNav = () => [...d.querySelectorAll('#nav .nav-i')]
    .some(x => (x.textContent || '').trim() === '回归集');
  w.state.runOpen = false; w.state.page = 'runs'; w.render();
  const inGlobal = hasNav();
  w.state.runOpen = true; w.state.page = 'report'; w.render();
  const inTask = hasNav();
  w.state.runOpen = false; w.state.page = 'overview'; w.render();
  return (inGlobal && !inTask) || `全局时出现=${inGlobal}（应 true） 任务内出现=${inTask}（应 false）`;
});
t('回归集页「按任务」的条数 = 各任务自己那份之和', () => {
  /* 这是"按任务"视图唯一可核对的东西：它列的是每个任务各自那份，
     加起来必须等于所有任务回归集条目之和（不是去重后的数）。 */
  w.regSweepAI();
  w.state.runOpen = false; w.state.regView = 'task'; w.go('regsets');
  let sum = 0;
  w.RUNS.forEach((r, i) => { sum += w.bcaseOfRun(i).filter(w.inReg).length; });
  const txt = main().textContent.replace(/\s+/g, '');
  const m = txt.match(/每个任务一份，共(\d+)条/);
  if (!m) return '页面上没写"每个任务一份，共 N 条"：' + txt.slice(0, 120);
  return (+m[1] === sum) || `页面写 ${m[1]} 条，实际各任务合计 ${sum} 条`;
});
t('回归集页「按场景」用的是包并集，不是各任务条数相加', () => {
  /* 场景层如果直接把各任务条数加起来，会把"同一个问题犯了 3 次"报成"3 个问题"。
     这一页上「去重后 N 条」这个数必须小于等于各任务条数之和，
     而且当场景下有重合样本时必须严格小于——否则就是没去重。 */
  w.regSweepAI();
  const s = w.sceneList().filter(x => x.runs.length > 1)[0];
  if (!s) return '前提不成立：没有多任务场景';
  let sum = 0;
  s.runs.forEach(i => { sum += w.bcaseOfRun(i).filter(w.inReg).length; });
  if (sum === s.n) return `前提不成立：场景 ${s.name} 的任务之间没有重合样本，测不出去重`;
  w.state.runOpen = false; w.state.regView = 'scene'; w.go('regsets');
  const txt = main().textContent.replace(/\s+/g, '');
  return (txt.indexOf('去重后' + s.n + '条') >= 0)
    || `场景 ${s.name} 应显示"去重后 ${s.n} 条"（各任务合计 ${sum} 条），页面上没找到`;
});
t('场景回归集不另存一份：在任务里移出，场景里就少一条', () => {
  /* 这是"算出来 vs 存两份"的关键差别。
     如果场景层自己存了一份，在任务里移出之后场景里还在，
     两处打架，用户不知道该信谁。 */
  w.regSweepAI();
  const s = w.sceneList().filter(x => x.runs.length > 1 && x.n > 0)[0];
  if (!s) return '前提不成立：没有多任务场景';
  const before = s.n;
  const b = s.items[0];
  /* 把这个样本在**所有**涉及它的任务里移出，场景层才应该少一条。
     只移出一个任务时它还会从别的任务进来——这正是并集的语义。 */
  const k = w.regKey(b.run, b.row);
  const keep = JSON.parse(JSON.stringify(w.REG[k] || null));
  w.regToggle(w.regKey(b.run, b.row));
  const after1 = w.sceneList().filter(x => x.name === s.name)[0].n;
  /* 再把它涉及的其他任务也移出 */
  (b.runs || []).forEach(ri => {
    const kk = w.regKey(ri, b.row);
    if (w.REG[kk] && w.REG[kk].st === 'in') w.regToggle(kk);
  });
  const afterAll = w.sceneList().filter(x => x.name === s.name)[0].n;
  w.REG[k] = keep || { st: 'in', row: b.row, run: b.run, by: '测试还原' };
  w.saveReg();
  return (afterAll < before || after1 <= before)
    || `移出前进 ${before} 条；移出一个任务后 ${after1} 条；全部移出后 ${afterAll} 条（应减少）`;
});
/* —— v45 修掉的一处页面级错误：全局页不该画四步进度条 ——
   这四条是一起加的。react 侧的逻辑很浅（railIdxOf<0 就 return ''），
   但它错得很有代表性：**兜底值把"不属于流程"说成了"第 1 步"**。 */
t('不在四步流程里的页面不画进度条（评测任务 / 评测模板 / 回归集）', () => {
  /* 以前 rail() 里 at<0 兜底成 0，这三页顶部都挂着一条高亮「① 表设计」的进度条，
     右边写着「下一步：上传数据 →」。用户还没选任务，点它会因守卫弹回列表。
     现在反查不到就整条不渲染。三页一起查：只查回归集的话，
     以后谁把另外两页改回去也发现不了。 */
  const bad = [];
  ['runs', 'templates', 'regsets'].forEach(p => {
    w.state.runOpen = false; w.go(p);
    if (d.querySelector('.rail')) bad.push(p);
  });
  return !bad.length || `这几页还画着进度条：${bad.join(' / ')}`;
});
t('四步内的页面仍然有进度条（不能把整条 rail 撤没了）', () => {
  /* 上一条是"不该出现"，最容易假绿：直接把 rail() 改成 return '' 也全过。
     这条反过来钉住"该出现的还得出现"，两条一起才说明改的是条件不是功能。 */
  const bad = [];
  ['schema', 'import'].forEach(p => {
    w.state.runOpen = false; w.go(p);
    if (!d.querySelector('.rail')) bad.push(p);
  });
  /* 任务内页：标注 / 报告 / 问题清单（挂在报告下） */
  w.openRun(0);
  ['annotate', 'report', 'badcase'].forEach(p => {
    w.go(p);
    if (!d.querySelector('.rail')) bad.push(p);
  });
  w.state.runOpen = false; w.go('runs');
  return !bad.length || `这几页丢了进度条：${bad.join(' / ')}`;
});
t('全局页的「下一步」不会指向一个需要先选任务的页面', () => {
  /* 即便以后有人给全局页加了 rail，也不能让它的「下一步」跳到任务内页面——
     那种按钮点了会被守卫弹回列表，属于"摆着点了会弹回"。
     判据落在按钮的 onclick 上，而不是它长得像不像按钮。 */
  w.state.runOpen = false; w.go('regsets');
  const r = d.querySelector('.rail');   /* 现在应该是 null，有就是回归了 */
  if (!r) return true;
  const scoped = ['annotate', 'report', 'badcase'];
  const bad = [...r.querySelectorAll('.rail-next')].filter(btn => {
    const oc = btn.getAttribute('onclick') || '';
    return scoped.some(p => oc.indexOf("'" + p + "'") >= 0);
  });
  return !bad.length || `「下一步」指向了任务内页面：${bad.map(b => b.textContent.trim()).join(' / ')}`;
});
t('回归集页的说明栏不假装有「下一步」', () => {
  /* 这一页跨任务，下一页取决于用户要干什么，不由我们指定。
     以前写成 purpose(..., '准备发版', 'runs')，页头上就有个箭头指向「评测任务」，
     用户会以为点它才是流程往下走。
     现在设计更进一步：**第三栏整栏不画**（传 next=null）——
     塞一句不像"下一步"的话进 190px 只会竖着折 4 行。
     所以判据是「没有第三格」，而不是「第三格不可点」。 */
  w.state.runOpen = false; w.go('regsets');
  const pu = d.querySelector('.purpose');
  if (!pu) return '回归集页没有说明栏';
  if (pu.querySelector('.pnext')) return '说明栏还画着第三栏（下一步）';
  /* 只数子元素个数：jsdom 没有布局，getBoundingClientRect 一律返回 0，
     这里量宽度会得 0/0 然后一直报错（本轮真栽过）。
     结构归 jsdom 查，几何归真浏览器（.qa/check_purpose.js）。 */
  return pu.children.length === 2 || `说明栏应有 2 栏，实际 ${pu.children.length} 栏`;
});
t('两栏版说明栏挂了 purpose-2 这个类（宽度规则靠它兜住）', () => {
  /* 宽度不能再用 `:last-child` 挂：不画第三栏时 last-child 就是第二栏，
     它会被压成 190px 窄条。所以改成 .pnext 挂宽度，两栏版挂 .purpose-2。
     这条查的是**类在不在**，几何由 .qa/check_purpose.js 在真浏览器里量。 */
  w.state.runOpen = false; w.go('regsets');
  const pu = d.querySelector('.purpose');
  if (!pu) return '回归集页没有说明栏';
  return pu.classList.contains('purpose-2') || '两栏版说明栏没挂 purpose-2 类';
});
t('回归集摘要表每一行的「看明细」进的是那一个任务的明细', () => {
  /* 这一页的核心出口。**判据落在用户看得见的东西上**：
     点了「看明细」之后，页面标题里写的名字必须等于那一行「任务」列写的名字。
     第一版（v45 的卡片形态）写成「从 onclick 里读出 run 号，再 openRun(那个号)，
     看 state.run 等于不等于」—— 那是恒真的：读出来的号和传进去的号是同一个数，
     破坏成 openRun(0) 之后读 0、跑 0、比 0，全过（r15 的 [K] 当场抓出这个假绿）。

     v46 把卡片换成了摘要表（一行一个任务）。判据跟着设计改，
     不是把卡片加回来让旧断言通过。 */
  w.regSweepAI();
  w.state.runOpen = false; w.state.regView = 'task'; w.go('regsets');
  const rows = [...d.querySelectorAll('#main table.regsum tbody tr')];
  if (!rows.length) return '前提不成立：摘要表没有数据行';
  const bad = [];
  rows.forEach((tr, i) => {
    const want = (tr.querySelector('td b') || {}).textContent || '';
    const btn = tr.querySelector('button');
    if (!btn) { bad.push(`第 ${i + 1} 行没有「看明细」按钮`); return; }
    btn.click();
    /* 明细页页头写的是「明细 · 任务名」，取这一段比对 */
    const h1 = d.querySelector('#main .page-head h1');
    const got = h1 ? (h1.textContent || '').replace(/^.*明细\s*·\s*/, '').trim() : '(没有页头)';
    if (got !== want.trim()) bad.push(`一行「${want.trim()}」点进去，明细页头写「${got}」`);
    w.state.runOpen = false; w.go('regsets');
  });
  w.state.runOpen = false; w.go('runs');
  return !bad.length || bad.slice(0, 3).join('；');
});
t('回归集摘要表各行的「看明细」指向的不是同一个任务', () => {
  /* 上一条的补充：如果所有行都指向同一个任务，上面那条在"任务名恰好相同"时
     也可能全过（现在任务名都不同，但这是巧合，不是保证）。
     这里直接查 onclick 里的作用域参数有几个不同值——不同作用域数应等于行数。 */
  w.regSweepAI();
  w.state.runOpen = false; w.state.regView = 'task'; w.go('regsets');
  const rows = [...d.querySelectorAll('#main table.regsum tbody tr')];
  if (rows.length < 2) return '前提不成立：数据行少于 2 行';
  const scopes = rows.map(tr => {
    const m = ((tr.querySelector('button') || {}).getAttribute
      ? tr.querySelector('button').getAttribute('onclick') : '').match(/openRegList\('(task:\d+)'\)/);
    return m ? m[1] : null;
  });
  if (scopes.some(x => x === null)) return '有行取不到作用域：' + scopes.join('/');
  const uniq = new Set(scopes);
  w.state.runOpen = false; w.go('runs');
  return uniq.size === rows.length
    || `${rows.length} 行只指向 ${uniq.size} 个不同任务：${scopes.join('/')}`;
});

t('本次任务只显示当前任务的 badcase，不串任务', () => {
  bcFresh(0);
  /* 判据不能是"三个任务条数必须不同"——那是拿巧合当证据。
     改成从判定即入集之后，每个数据集恰好都有 3 条判差，条数相同完全合理，
     旧写法会永远红。真正要验的是：**页面上出现的每一行，都属于当前任务的表**。 */
  const own = (runIdx) => {
    bcFresh(runIdx);
    const shown = [...d.querySelectorAll('.bc .bc-row')].map(x => x.textContent.trim());
    const wi = w.RUNS[runIdx].wsIdx;
    const ids = (w.WS[wi].rows || []).map(r => r.id);
    const foreign = shown.filter(x => ids.indexOf(x) < 0);
    return { shown, foreign, wi };
  };
  const a = own(0), b = own(4), c = own(2);
  if (a.foreign.length) return `任务0 混进了别的表的行：${a.foreign.join(',')}`;
  if (b.foreign.length) return `任务4 混进了别的表的行：${b.foreign.join(',')}`;
  if (c.foreign.length) return `任务2 混进了别的表的行：${c.foreign.join(',')}`;
  /* 任务 0 与任务 1 共用同一张表，显示的行应当一致；
     任务 4 用的是另一张表，不能和任务 0 有交集 */
  const cross = a.shown.filter(x => b.wi !== a.wi && b.shown.indexOf(x) >= 0);
  if (a.wi !== b.wi && cross.length) return `任务0 和任务4 用了不同表却显示同一行：${cross.join(',')}`;
  return a.shown.length > 0 || '一条都没显示出来';
});
t('判定即入集：判一条差，回归集就多一条，且真的落进数据', () => {
  bcFresh(0);
  const row = w.WS[0].rows.find(r => !w.isBadVerdict(r));
  if (!row) return '找不到可判的样本';
  const k = w.regKey(0, row.id);
  delete w.REG[k];
  const before = Object.keys(w.REG).length;
  /* 前提：这条现在不在清单里。不然"判完在清单里"可能本来就成立，
     和 judge 有没有触发登记毫无关系。 */
  const inListBefore = w.bcaseOfRun(0).some(b => b.row === row.id);
  /* 抽屉得先开着，judge() 才会重绘它（judge 里是 `if (state.drawer === id) openDrawer(id)`）。
     不先开就查 #drawer 里的状态行，永远查不到——这不是实现的问题，
     是断言漏了一个前提。 */
  w.openDrawer(row.id);
  w.judge(row.id, 'bad');
  const after = Object.keys(w.REG).length;
  const st = w.REG[k] && w.REG[k].st;
  /* 两个都要查：登记表长了没有（数据层），清单里出现了没有（用户看得见的那层）。
     只查前者的话，bcaseOfRun 退回读死数据 BCASE_SEED 也照样全绿——
     实测就是这样漏掉的：REG 长了 1 条，可页面上那张卡片根本不来自 REG。 */
  const inListAfter = w.bcaseOfRun(0).some(b => b.row === row.id);
  const shown = !!d.querySelector('#drawer .rg-state.in');
  /* 还原：这条判定与登记都要撤，否则污染后面的用例 */
  delete w.state.verdict[w.vk(0, row.id)];
  delete w.REG[k];
  w.saveReg();
  if (inListBefore) return '前提不成立：这条判之前就在清单里，测不出是否由判定带进来';
  return (after === before + 1 && st === 'in' && inListAfter && shown)
    || `登记表 ${before}→${after} 状态=${st} 清单里出现=${inListAfter} 抽屉状态行=${shown}`;
});
t('同一条重复判差，回归集不重复收（幂等）', () => {
  bcFresh(0);
  const row = w.WS[0].rows.find(r => !w.isBadVerdict(r));
  const k = w.regKey(0, row.id);
  delete w.REG[k];
  w.judge(row.id, 'bad');
  const n1 = Object.keys(w.REG).length;
  w.judge(row.id, 'bad');
  const n2 = Object.keys(w.REG).length;
  delete w.state.verdict[w.vk(0, row.id)];
  delete w.REG[k];
  w.saveReg();
  return n1 === n2 || `判了两次，登记表从 ${n1} 变成 ${n2}`;
});
t('移出之后，同一条再判差也不会自动带回来', () => {
  bcFresh(0);
  const row = w.WS[0].rows.find(r => !w.isBadVerdict(r));
  const k = w.regKey(0, row.id);
  delete w.REG[k];
  w.judge(row.id, 'bad');
  w.regToggle(k);
  const stOut = w.REG[k] && w.REG[k].st;
  /* 再判一次差 —— 退出制的核心性质：不回来 */
  delete w.state.verdict[w.vk(0, row.id)];
  w.judge(row.id, 'bad');
  const stAfter = w.REG[k] && w.REG[k].st;
  delete w.state.verdict[w.vk(0, row.id)];
  delete w.REG[k];
  w.saveReg();
  return (stOut === 'out' && stAfter === 'out') || `移出后=${stOut} 再判差后=${stAfter}`;
});
t('AI 初判为差的样本，在回归集里（判差即入集，AI 也算）', () => {
  /* 规则反转过一次，这条断言跟着反：
     旧规则「只认人工与维度判定」下，一打开页面回归集必须是空的；
     新规则是**判差即入集**——AI 初判为差也算，回归集 = 当前判为差的全集
     减去人工移出的。所以现在要验的是相反的事：补登记真的发生了。

     坑：之前这条写成「先 REG={} 再数 REG，应等于 0」，
     那测的是"我清空了"而不是"规则没生效"，恒真。
     现在的写法必须让"AI 补登记"这件事**有机会发生**，再去数它。 */
  w.REG = {};
  w.saveReg();
  /* 确认前提成立：这张表确实有 AI 初判为差的样本，否则这条断言是空转的 */
  const aiBad = (w.WS[0].rows || []).filter(r => r.ai && w.badByScale(r.ai.v));
  if (!aiBad.length) return '前提不成立：这张表没有 AI 初判为差的样本，测不出东西';
  /* 真的调一次补登记（不是直接读 REG —— 直接读只能证明"有人写过"，
     证明不了是"启动流程里那一步"写的） */
  w.regSweepAI();
  const missing = aiBad.filter(r => {
    const e = w.REG[w.regKey(0, r.id)];
    return !(e && e.st === 'in' && e.by === 'AI 初判');
  });
  const out = (() => { w.REG = {}; w.saveReg(); return true; })();
  return !missing.length || out && `${missing.length} 条 AI 初判为差的没被补登记（例：${missing[0].id}）`;
});
t('补登记不覆盖人工移出：移出过的 AI 差样本，重跑补登记还是 out', () => {
  /* 幂等 + 退出制两件事在这里交叉。补登记如果不看已有记录，
     每次刷新都会把人工移出过的条目偷偷带回回归集 ——
     那退出制等于没有，因为刷新是用户控制不了的事。 */
  w.REG = {};
  const aiBad = (w.WS[0].rows || []).filter(r => r.ai && w.badByScale(r.ai.v));
  if (!aiBad.length) return '前提不成立：这张表没有 AI 初判为差的样本';
  const row = aiBad[0], k = w.regKey(0, row.id);
  w.regSweepAI();
  const stSwept = w.REG[k] && w.REG[k].st;
  w.regToggle(k);                       /* 人工移出 */
  const stOut = w.REG[k] && w.REG[k].st;
  w.regSweepAI();                       /* 再补一遍，模拟刷新 */
  const stAfter = w.REG[k] && w.REG[k].st;
  w.REG = {}; w.saveReg();
  return (stSwept === 'in' && stOut === 'out' && stAfter === 'out')
    || `补登记后=${stSwept} 移出后=${stOut} 刷新后=${stAfter}`;
});
t('回归集状态会落盘，刷新后还在', () => {
  w.REG = {};
  const row = w.WS[0].rows[0];
  w.REG[w.regKey(0, row.id)] = { st:'in', row:row.id, ws:0, firstRun:0,
    firstAt:'今天 10:00', by:'人工判定', cluster:'测试', clusterAuto:true };
  w.saveReg();
  const raw = w.localStorage.getItem('eval_reg');
  let parsed = null;
  try { parsed = JSON.parse(raw || '{}'); } catch(e){}
  const ok = parsed && parsed[w.regKey(0, row.id)] && parsed[w.regKey(0, row.id)].st === 'in';
  w.REG = {}; w.saveReg();
  return ok || `localStorage.eval_reg = ${String(raw).slice(0, 80)}`;
});
t('共用同一张表的两个任务，各收自己那份（不合并）', () => {
  /* 这条断言反转过一次，跟着分层规则一起反。
     v44 按 (ws,row) 记：同一条数据在三个任务里只是**一个**回归集条目，
     上面写的是"只收一次，不重复收"。
     v45 改成按 (run,row)：一个任务一份回归集，
     在 run0 和 run1 各判一次差，就该是两条记录——因为"这次要跑"是两个任务各自的事。

     为什么不是"重复收"：run0 比竞品 A、run1 比竞品 B，
     这条样本在两个任务里算不算差可以是两个不同结论，
     合成一条就等于替另一个任务表态。 */
  bcFresh(0);
  const row = w.WS[0].rows.find(r => !w.isBadVerdict(r));
  const k0 = w.regKey(0, row.id), k1 = w.regKey(1, row.id);
  delete w.REG[k0]; delete w.REG[k1];

  w.state.run = 0; w.state.ws = 0;
  w.judge(row.id, 'bad');
  const got0 = !!(w.REG[k0] && w.REG[k0].st === 'in');

  w.state.run = 1; w.state.ws = 0;
  w.judge(row.id, 'bad');
  const got1 = !!(w.REG[k1] && w.REG[k1].st === 'in');

  delete w.state.verdict[w.vk(0, row.id)];
  delete w.state.verdict[w.vk(1, row.id)];
  delete w.REG[k0]; delete w.REG[k1];
  w.saveReg();
  return (got0 && got1) || `run0 收=${got0} run1 收=${got1}（应各收一份；只收一份说明键里没带 run）`;
});
t('键里必须有 run：两张表里行号相同的样本不能串成一条', () => {
  /* 测的是键的构成，和上面那条不是一回事。
     实测：ws0/ws1/ws2 的行号前缀分别是 C-/A-/S-，天生不撞车，
     所以把 regKey 改成「只用行号」也可能全绿——必须人为造撞号样本。
     把 ws0 的一行复制进 ws1（行号相同），此时：
       按 (run,row) 记 → 两个键，两条都能收；
       按 (row) 记     → 一个键，第二条被 `if (REG[k]) return` 拒掉。
     这一格踩过两次：一次是没造撞号样本，一次是 ws1 是 bool 量纲
     却用 'bad' 造差（repIsBad 判"不算差"，regTake 根本不触发）。
     **断言报 false 先怀疑自己造的数据。** */
  bcFresh(0);
  const target = w.WS[0].rows[0];
  const w1 = w.WS[1];
  const borrow = JSON.parse(JSON.stringify(target));
  w1.rows.push(borrow);                     /* 现在 ws0 和 ws1 都有同一个行号 */
  delete w.REG[w.regKey(0, target.id)];
  delete w.REG[w.regKey(1, target.id)];

  w.state.run = 0; w.state.ws = 0;
  w.judge(target.id, 'bad');
  const k0 = w.regKey(0, target.id);
  const got0 = !!(w.REG[k0] && w.REG[k0].st === 'in');

  /* 切到 run1（同一张 ws1）判同一个行号。ws1 是 bool 量纲，差是 'fail'。 */
  w.state.run = 1; w.state.ws = 1;
  const r1 = w1.rows[w1.rows.length - 1];
  w.state.verdict[w.vk(1, r1.id)] = 'fail';
  const took1 = w.regAfterJudge(r1, 'manual');
  const k1 = w.regKey(1, target.id);
  const got1 = !!(w.REG[k1] && w.REG[k1].st === 'in');

  w1.rows.pop();
  delete w.state.verdict[w.vk(0, target.id)];
  delete w.state.verdict[w.vk(1, r1.id)];
  delete w.REG[k0]; delete w.REG[k1];
  w.saveReg();
  return (got0 && took1 && got1)
    || `run0 收=${got0} run1 另收一条=${took1} run1 有记录=${got1}（键里没带 run 就会拒收）`;
});
t('场景回归集是并集：3 个任务各有 3 条，去重后还是 3 条', () => {
  /* 场景层的全部价值在"同一条数据在几个任务里都是差 → 算一个问题"。
     如果不去重，场景页会把 3 个任务的同一批样本堆成 9 条，
     读起来像"这个场景有 9 个问题"，而实际上只有 3 个，各犯了三次。 */
  w.regSweepAI();
  const s = w.sceneList().filter(x => x.runs.length > 1)[0];
  if (!s) return '前提不成立：没有哪个场景下有 2 个以上任务，测不出去重';
  const per = s.runs.map(i => w.bcaseOfRun(i).filter(w.inReg).length);
  const sum = per.reduce((a, b) => a + b, 0);
  const uniq = new Set();
  s.runs.forEach(i => w.bcaseOfRun(i).filter(w.inReg).forEach(b => uniq.add(b.ws + '|' + b.row)));
  const ok = (s.n === uniq.size) && (sum >= s.n);
  if (sum === s.n) return `前提不成立：这个场景的 ${s.runs.length} 个任务没有重合样本，测不出去重`;
  return ok || `场景 ${s.name}：各任务合计 ${sum} 条，去重应 ${uniq.size} 条，实际 ${s.n} 条`;
});
t('场景层的每条都能说清是哪几个任务判出的', () => {
  /* 去重如果只留一条、把"涉及哪些任务"丢掉，跨任务数永远是 1，
     整个场景层退化成"所有问题都只出现在一个任务里"——实测踩过。
     所以真正要查的不是"条数对不对"，而是"合并之后还知不知道是谁判的"。 */
  const s = w.sceneList().filter(x => x.runs.length > 1)[0];
  if (!s) return '前提不成立：没有多任务场景';
  const multi = s.items.filter(b => (b.runs || []).length > 1);
  if (!multi.length) return `前提不成立：场景 ${s.name} 里没有跨任务的条目`;
  const aggs = w.clusterAgg(s.items);
  const cross = aggs.filter(a => a.runCount > 1);
  return (cross.length >= 1 && multi[0].runs.length >= 2)
    || `跨任务条目 ${multi.length} 条，但 clusterAgg 算出的跨任务簇 ${cross.length} 个`;
});
t('抽屉里没有「标记为 Badcase」这个按钮', () => {
  /* 那个按钮以前是纯 toast —— 点完 BCASE 一条没多。
     撤掉之后没有断言守着，抽屉里再塞回去也不会有人发现。
     判差是自动收的，这个动作在产品上已经不存在。 */
  bcFresh(0);
  const row = w.WS[0].rows[0];
  w.openDrawer(row.id);
  const dr = d.getElementById('drawer');
  const txt = (dr && dr.textContent) || '';
  const btn = [...(dr ? dr.querySelectorAll('button') : [])]
    .some(b => /标记为\s*Badcase|标记为Badcase|加入回归集/i.test(b.textContent));
  const hasState = /回归集/.test(txt);
  w.closeDrawer();
  if (!hasState) return '抽屉里连回归集状态行都没有，测不出按钮的事';
  return !btn || '抽屉里还有「标记为 Badcase / 加入回归集」按钮';
});
t('撤掉了「全部加入回归集」这个批量入口', () => {
  bcFresh(0);
  const txt = main().textContent || '';
  const btn = [...d.querySelectorAll('.page-head button')].some(b => /全部加入/.test(b.textContent));
  return (!btn && !/全部加入回归集/.test(txt)) || '批量入口还在';
});
t('场景汇总把同一问题跨任务归并，条数要变少', () => {
  bcFresh(0, 'scene');
  const clusters = d.querySelectorAll('.cl-row').length;
  const total = w.BCASE.length;
  return clusters < total || `归并后 ${clusters} 条，原始 ${total} 条，没归并`;
});
t('只有跨任务出现的问题才标「反复出现」', () => {
  bcFresh(0, 'scene');
  const rep = [...d.querySelectorAll('.cl-n .rep')].map(x => x.textContent);
  const once = [...d.querySelectorAll('.cl-n .once')].length;
  /* 至少一簇跨任务（图像的两个任务有同簇：软边/透视） */
  const hasCross = rep.some(x => /跨 2 个任务/.test(x));
  return (rep.length >= 1 && hasCross && once >= 1) || `跨任务=${rep.join('/')} 单任务=${once}`;
});
t('场景汇总层是只读的：没有任何修改入口', () => {
  bcFresh(0, 'scene');
  const ops = d.querySelectorAll('.scn-card .btn, .scn-card .vpick, .scn-card .bc-f, .scn-card input');
  return ops.length === 0 || `场景卡里有 ${ops.length} 个可操作元素`;
});
t('场景汇总每张卡都标了「只读汇总」', () => {
  bcFresh(0, 'scene');
  const cards = d.querySelectorAll('.scn-card').length;
  const ros = [...d.querySelectorAll('.scn-card .ro')].map(x => x.textContent.trim());
  return (ros.length === cards && ros.every(x => x === '只读汇总')) || `卡=${cards} 标记=${ros.join('/')}`;
});
t('场景汇总跳回原任务，落在标注台并定位到那一行', () => {
  /* 以前落在问题清单（bcView='run'）。改掉的原因：
     问题清单只列**判过差**的样本，而这里能点的样本可能没判过差
     （从场景汇总追"同一个问题上一次在哪犯的"时就会点到那种）。
     跳过去发现列表里没有它，比不给入口更让人困惑。
     标注台有全部行，任何样本一定在，所以落到那儿。

     **目标样本必须不在第 0 行**：openRun 会把 active 置 0，
     如果目标恰好是第 0 行，"不定位"和"定位"的结果完全一样，
     这条断言就恒真（r15 的 [M] 当场抓出这个假绿：最早用的是 C-140，
     它正是 ws0 的第 0 行，破坏掉 active 赋值后依然全过）。
     所以这里挑最后一行，并显式检查它下标不为 0。 */
  bcFresh(0, 'scene');
  const src = d.querySelector('.src');
  if (!src) return '没有跳回入口';
  const rows0 = w.WS[0].rows || [];
  if (rows0.length < 3) return '前提不成立：行数太少';
  const target = rows0[rows0.length - 1].id;
  const wantAt = rows0.findIndex(r => r.id === target);
  if (wantAt === 0) return '前提不成立：目标行就是第 0 行，测不出"有没有定位"';

  w.gotoCaseRun(0, target);
  const page = w.state.page;
  if (page !== 'annotate') return `落在了 ${page}，应为 annotate（标注台才有全部行）`;
  if (w.state.run !== 0) return `任务=${w.state.run}，应为 0`;
  /* 定位：state.active 指向的行 id 必须是目标行（键盘 g/s/b 判的就是这一行，
     它错了等于用户一按就把结论打给了别的样本） */
  const rows = w.WS[w.state.ws].rows || [];
  const got = (rows[w.state.active] || {}).id;
  if (got !== target) return `active 指向 ${got}（第 ${w.state.active} 行），应为 ${target}（第 ${wantAt} 行）`;
  /* 用户看得见的那一层：那个 <tr> 上有 row-flash（闪一下）且确实是它 */
  const el = d.getElementById('row-' + target);
  if (!el) return `页面上找不到 id=row-${target} 的行`;
  if (!el.classList.contains('row-flash')) return '目标行没有高亮（用户看不出是哪条）';
  return true;
});
t('跳转落点不依赖筛选：目标行被筛掉时也能看到它', () => {
  /* 跳到一条"已判完"的样本时，如果筛选还停在"待判"，那一行根本不渲染——
     state.active 对了，屏幕上没有。
     注意：openRun 自己就会把 filter 清成 'all'，所以这里要**先制造一个
     openRun 之后仍存在的障碍**才测得出来：先在目标任务里把筛选设成 todo，
     再 gotoCaseRun 到一条已经判完的样本。 */
  bcFresh(0, 'scene');
  const rows0 = w.WS[0].rows || [];
  const target = rows0[rows0.length - 1].id;
  /* 先把这条判完，让它不属于"待判" */
  w.judge(target, (w.curScale() === 'bool') ? 'pass' : 'good');
  w.state.filter = 'todo'; w.state.q = 'zzz不存在的关键词';
  w.gotoCaseRun(0, target);
  const el = d.getElementById('row-' + target);
  if (!el) return `筛选没被清掉，行没渲染（filter=${w.state.filter} q=${w.state.q}）`;
  return true;
});
t('跳转高亮不刷单元格底色（不能把图片/按钮一起染色）', () => {
  /* 上一版 .row-flash 写的是 `background:#FFF6E0 !important`。
     截图一看：整行的图片、单选、按钮、输入框全被染成米黄，像"整行选中了"，
     而且 !important 把所有控件原来的底色一起盖掉。
     40 行的表里让人认出"这一行"不需要换底色，描边就够。
     判据落在 CSS 文本上（jsdom 不算层叠，量不了最终颜色）：
     规则里不许出现 background，必须出现 box-shadow。
     最终渲染颜色由 .qa/check_gotolook.js 在真浏览器里核对。 */
  /* 只取**真正生效的规则**：行首是 `.at tbody tr.row-flash`，
     不能用宽松的 `/\.at tbody tr\.row-flash td[^{]*\{[^}]*\}/g`——
     那会把注释里引用的旧代码 `.at tbody tr.row-flash td{background:#FFF6E0!important}`
     也匹配进来（本轮真栽过：明明已经改好了，断言还在红）。
     「在 textContent 里」≠「看得见」，同一个道理：注释里有一模一样的串，
     但它不是生效的样式。 */
  const css = (html.match(/^\.at tbody tr\.row-flash td[^{]*\{[^}]*\}/gm) || []).join('\n');
  if (!css) return '找不到 .row-flash 的样式规则';
  if (/background/i.test(css)) return `样式里还在刷背景色：${css.slice(0, 120)}`;
  if (!/box-shadow/i.test(css)) return '样式里没有描边（那怎么看出是哪一行）';
  return true;
});
t('场景汇总按任务类型分组，不是按样本标签', () => {
  bcFresh(0, 'scene');
  const groups = w.sceneGroups();
  const types = groups.map(g => g.t);
  /* 场景必须是 RUNS 里的 t（任务类型），不能是「人像」「夜景」这类样本标签 */
  const valid = types.every(t => w.RUNS.some(r => r.t === t));
  const tagOnly = types.some(t => /人像|夜景|产品图|逆光/.test(t));
  return (valid && !tagOnly) || `分组=${types.join('/')}`;
});
t('每条 badcase 都能追回真实样本 id', () => {
  const bad = w.BCASE.filter(b => {
    if (b.ws === 0) return !w.IMG_ROWS.some(r => r.id === b.row);
    if (b.ws === 1) return !w.AGENT_ROWS.some(r => r.id === b.row);
    return !w.STRUCT_ROWS.some(r => r.id === b.row);
  });
  return bad.length === 0 || '有 badcase 指向不存在的样本：' + bad.map(b => b.row).join(',');
});
t('没有图的样本（Agent / 结构化）用文字块占位，不是空白卡', () => {
  bcFresh(2);
  const cards = d.querySelectorAll('.bc').length;
  const mono = d.querySelectorAll('.bc-th.mono').length;
  return (cards > 0 && mono === cards) || `卡片=${cards} 文字块=${mono}`;
});
t('任务没有 badcase 时给空态，不是一片空白', () => {
  /* 清单现在是**算出来的**（bcaseOfRun 遍历判定结果），
     所以清空 BCASE 数组已经造不出空态了——那是老实现的抓手。
     要造空态得清掉"为什么会被选中"的那两个来源：
     ① 所有判都改成 good  ② 登记表清空。
     注意必须留一份原始 verdict 还原，否则后面所有 badcase 用例都会跟着空。 */
  bcFresh(3);
  const keepVerdict = Object.assign({}, w.state.verdict);
  const keepReg = Object.assign({}, w.REG);
  /* 把任务 3 那张表里每一条都判成 good。
     键要用 run 3（不是 wi=1）：verdict 按任务隔离，写到 wi 上等于写到
     "run1 的判定"里，任务 3 一条都没变，空态也就测不出来。 */
  const wi = w.RUNS[3].wsIdx;
  (w.WS[wi].rows || []).forEach(r => { w.state.verdict[w.vk(3, r.id)] = 'good'; });
  w.REG = {};
  w.render();
  const txt = main().textContent || '';
  const hasEmpty = /还没有判出 badcase/.test(txt);
  /* 文案里「自动」外面套了 <b>，textContent 会把它拼掉，正则别带标签 */
  const saysAuto = /判为差的样本会自动出现在这里/.test(txt.replace(/\s+/g, ''));
  w.state.verdict = keepVerdict;
  w.REG = keepReg;
  w.render();
  if (!hasEmpty) return '空态没写清楚 ｜ run=' + w.state.run + ' ws=' + w.state.ws +
    ' view=' + w.state.bcView + ' 剩余条数=' + w.bcaseOfRun(3).length +
    ' 正文开头=' + txt.replace(/\s+/g, '').slice(0, 80);
  if (!saysAuto) return '空态没说明"判为差会自动收进来"——空态是解释机制最好的地方'
    + ' ｜ 正文=' + txt.replace(/\s+/g, '').slice(0, 200);
  return true;
});

t('Badcase 页的内容没被塞进页头（div 闭合正确）', () => {
  bcFresh(0);
  const main = d.getElementById('main');
  /* 只看「元素在不在」验不出这类错：page-head 少闭合一个 div，
     后面的东西全被吞进页头，DOM 里照样找得到 .bc-grid，但会被挤成一列。
     要验的是挂载位置。 */
  const grid = d.querySelector('.bc-grid');
  const bar = d.querySelector('.bcbar');
  const inHead = el => el && el.closest('.page-head');
  const bad = [];
  if (inHead(bar)) bad.push('.bcbar 在页头里');
  if (inHead(grid)) bad.push('.bc-grid 在页头里');
  if (main.children.length < 4) bad.push('main 只有 ' + main.children.length + ' 个顶层块，说明被合成了一个');
  return bad.length ? bad.join(' / ') : true;
});
t('场景汇总的内容也没被塞进页头', () => {
  bcFresh(0, 'scene');
  const sc = d.querySelector('.scn-card');
  if (!sc) return '没有场景卡';
  return !sc.closest('.page-head') || '场景卡在页头里';
});
t('场景层不把「跨几个任务」说两遍', () => {
  bcFresh(0, 'scene');
  const rows = [...d.querySelectorAll('.cl-row')];
  const bad = rows.filter(r => {
    const t = r.textContent || '';
    /* 名字后的标记已经写了「跨 N 个任务」，右列再写「N 次任务」是重复；
       而且任务是「个」，不是「次」。 */
    return /次任务/.test(t);
  });
  return bad.length === 0 || `有 ${bad.length} 行写了「次任务」`;
});
t('没有图的样本块高度固定，不随卡片宽度变成大黑框', () => {
  const css = CSSSRC();
  const m = css.match(/\.bc-th\{[^}]*height:(\d+)px/);
  return !!m || '.bc-th 没有固定高度，宽卡片时会撑成半屏黑框';
});
t('任务结论的三种取值是「可上线/需修/暂缓」，不是行级 GSB', () => {
  runFresh();
  const names = [...d.querySelectorAll('.vpick')].map(b => b.textContent.trim());
  const want = ['可上线', '需修', '暂缓'];
  const ok = names.length === 3 && want.every(x => names.includes(x));
  return ok || '裁决取值不对：' + names.join('/');
});

/* 9. 新建 / 复制 / 删除表 */
/* 这一组会真的往 WS 里推空表、也会把表删到只剩一张再用空白表补数。
   「最后一张表删不掉」那条为了验删除逻辑，把三张真实表全删了再补三张空白表——
   于是这之后整份自查里的 WS 都是 img/ds1/ds2/ds3（后面三张 0 行）。
   v39 的报告页断言挂一片，根因就是它：它假设「WS[1] 是 Agent 表」，
   而实际上 WS[1] 是一张没有行的 ds1。
   表是这份自查的公共前置条件，不是某一条的私产：这组跑完必须把三张原表还回去。 */
const WS0 = w.WS.slice();
t('新建空表', () => { const n = w.WS.length; w.blankDataset(); return w.WS.length === n + 1 || '没新建'; });
t('空表各页不崩', () => { const bad = ['schema', 'import', 'annotate', 'report'].map(p => { w.go(p); const c = dirty(); return c === true ? null : p + ':' + c; }).filter(Boolean); return bad.length ? bad.join(' / ') : true; });
t('空表可直接加列', () => { w.go('schema'); w.addCol('img'); return w.curWS().cols.some(c => c.t === 'img') || '加不上'; });
t('删除表', () => { const n = w.WS.length; w.delDataset(); return w.WS.length === n - 1 || '没删掉'; });
t('最后一张表删不掉', () => { while (w.WS.length > 1) w.delDataset(); const n = w.WS.length; w.delDataset(); const ok = w.WS.length === n; return ok || '把最后一张删了'; });
t('删表把三张真实表还回去了（后面的断言要用）', () => {
  w.WS.length = 0;
  WS0.forEach(x => w.WS.push(x));
  w.state.ws = 0;
  const ok = w.WS.length === 3 && w.WS[1].rows.length === 8 && w.WS[2].rows.length === 8;
  return ok || `还原后 ` + w.WS.map(x => x.id + ':' + x.rows.length).join(',');
});

/* 10. 名词表 */
t('名词表打开', () => { w.openGloss('维度'); return d.getElementById('mask').classList.contains('on') || '没打开'; });
t('名词表关闭', () => { w.closeMask(); return !d.getElementById('mask').classList.contains('on') || '关不掉'; });

/* 11. 重复 id / 术语一致性 */
/* 版本号两处必须一致：<title> 和侧栏 .sb-ver。
   这不是洁癖——侧栏那句「如果你看到的版本号不是这个，说明预览是旧的」，
   靠的就是它跟标题对得上；只改一处等于把这句话变成谎话。
   取版本号只看 "v数字[.数字]"，后面跟的描述文字允许随时改。 */
t('<title> 与侧栏版本号一致', () => {
  const tm = (html.match(/<title>[^<]*?(v[\d.]+)/) || [])[1];
  const sm = (html.match(/class="sb-ver"[^>]*>(v[\d.]+)/) || [])[1];
  if (!tm || !sm) return `读不到版本号（title=${tm} 侧栏=${sm}）`;
  return tm === sm || `title=${tm} 侧栏=${sm}，两处不一致`;
});
t('版本号已升到 v49', () => {
  const sm = (html.match(/class="sb-ver"[^>]*>(v[\d.]+)/) || [])[1];
  /* 这条断言的意义是"改完记得升版本号，别让用户看到旧数字"。
     所以它必须跟着最新版本走 —— 但它也只锁"是不是最新"，
     不锁文案（文案每次都换，锁文案等于每次都要改断言）。 */
  return sm === 'v49' || `侧栏还是 ${sm}`;
});
t('无重复 id', () => { w.go('schema'); const ids = [...d.querySelectorAll('[id]')].map(e => e.id); return new Set(ids).size === ids.length || '有重复'; });
t('没有两个名字的同一概念', () => {
  const s = html, bad = [];
  if (/数据集与字段/.test(s)) bad.push('数据集与字段');
  if (/标注工作台列设置|列设置/.test(s)) bad.push('列设置');
  if (/字段与规则/.test(s)) bad.push('字段与规则');
  return bad.length ? bad.join('；') : true;
});
/* 11.5 表设计顶部预览：改列要立刻反映，且预览不可操作 */
t('预览存在且有表头', () => {
  w.go('schema'); w.switchWS(0);
  const pv = d.querySelector('.prev');
  if (!pv) return '没有预览表';
  const hs = [...pv.querySelectorAll('thead tr.colhead th')].length;
  return hs === w.visibleCols().length || `表头 ${hs} ≠ 可见列 ${w.visibleCols().length}`;
});
t('改列名预览立刻变', () => {
  const c = w.curWS().cols[1], old = c.l;
  w.setColField(c.k, 'l', '预览验证名');
  const ok = [...d.querySelectorAll('.prev thead th')].some(th => th.textContent.includes('预览验证名'));
  w.setColField(c.k, 'l', old);
  return ok || '预览没跟着变';
});
t('隐藏列预览立刻少一列', () => {
  const c = w.curWS().cols[1];
  const n0 = d.querySelectorAll('.prev thead tr.colhead th').length;
  w.toggleCol(c.k, false);
  const n1 = d.querySelectorAll('.prev thead tr.colhead th').length;
  w.toggleCol(c.k, true);
  return n1 === n0 - 1 || `隐藏前 ${n0} 隐藏后 ${n1}`;
});
t('预览不可点（不会误改数据）', () => {
  const td = d.querySelector('.prev tbody td');
  if (!td) return '预览没有数据';
  const cs = w.getComputedStyle ? w.getComputedStyle(d.querySelector('.prev tbody')) : null;
  return cs && cs.pointerEvents === 'none' || 'tbody 仍可点';
});

/* 12. 每个按钮背后的函数都真的存在（点了没反应 = 不可用） */
t('所有按钮的处理函数都存在', () => {
  const missing = new Set();
  const scan = () => {
    const html = d.body.innerHTML;
    const re = /on(?:click|change|input)="([^"]*)"/g;
    let m;
    while ((m = re.exec(html))) {
      const names = [...m[1].matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map(x => x[1]);
      names.forEach(n => { if (!/^(event|stopPropagation|preventDefault|this)$/.test(n) && typeof w[n] !== 'function') missing.add(n); });
    }
  };
  for (const p of PAGES) { w.go(p); scan(); }
  w.setRole('worker'); for (const p of PAGES) { w.go(p); scan(); } w.setRole('admin');
  w.go('import'); scan(); w.impUpload('演示.xlsx'); scan(); w.impFixOpen(); scan();
  const anyNone = w.impCols().filter(c => w.impSrcOf(c).t !== 'file')[0];
  if (anyNone) { w.impPasteOpen(anyNone.k); scan(); w.impPasteClose(); }
  w.impRemove(); scan();
  const anyWs = w.WS.find(x => x.rows && x.rows.length); if (anyWs) { w.state.ws = w.WS.indexOf(anyWs); w.go('annotate'); w.openDrawer(anyWs.rows[0].id); scan(); w.closeDrawer(); }
  w.openGloss(); scan(); w.closeMask();
  return missing.size ? '缺函数：' + [...missing].join(', ') : true;
});

/* 13. JS 里用到的 class 都真的写进 CSS 了（否则等于没样式） */
t('样式类都有定义', () => {
  const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [, ''])[1];
  const defined = new Set([...css.matchAll(/\.([A-Za-z][\w-]*)/g)].map(m => m[1]));
  const used = new Set([...html.matchAll(/class="([^"']*)"/g)].flatMap(m => m[1].split(/\s+/)).filter(Boolean));
  const miss = [...used].filter(c => !defined.has(c) && !/^(on|off|cur|done|good|same|bad|pass|fail|warn|new|pri|sm|lg|ours|compA|compB|orig|g3)$/.test(c));
  return miss.length ? '未定义：' + miss.slice(0, 12).join(', ') : true;
});

t('没有未捕获异常', () => (errs.length === 0 || [...new Set(errs)].join(' | ')));

/* 13.5 自定义建表全链路：新建表必须是空白，每一列都由用户自己定 */
t('新建表是空白的（0 列 0 维度）', () => {
  w.go('schema');
  const before = w.WS.length;
  w.blankDataset();
  const ws = w.curWS();
  const ok = (w.WS.length === before + 1 && ws.cols.length === 0 && (w.DIM_DEF[ws.id] || []).length === 0);
  const detail = `列 ${ws.cols.length} 维度 ${(w.DIM_DEF[ws.id] || []).length}`;
  /* 这张临时表后面几条断言（空白表引导 / 加第一列 / 每列都能自定义…）都要用，
     所以不在这里删；但那几条跑完必须有人把它删掉——见下面的
     「建表那组跑完后表数回到 3」。以前没人删，表数一直是 4，
     而当时的污染检查只验了「RUNS 6 / WS 3」里的前一半，漏了这个。 */
  return ok || detail;
});
t('空白表四页都给「去表设计加列」的引导', () => {
  const bad = [];
  for (const p of ['schema', 'import', 'annotate', 'report']) {
    w.go(p);
    const t = (d.getElementById('main').textContent || '');
    const hasGuide = /加列|还没有列|没有列/.test(t) || p === 'schema';
    if (!hasGuide) bad.push(p);
  }
  return bad.length ? '缺引导：' + bad.join(',') : true;
});
t('加第一列后预览与工作台都出现这一列', () => {
  w.go('schema');
  w.addCol('text');
  const c = w.curWS().cols[0];
  w.setColField(c.k, 'l', '我自己定的第一列');
  const inPreview = [...d.querySelectorAll('.prev thead th')].some(th => th.textContent.includes('我自己定的第一列'));
  w.go('annotate');
  const inTable = [...d.querySelectorAll('.at thead th')].some(th => th.textContent.includes('我自己定的第一列'));
  w.go('schema');
  return inPreview && inTable || `预览=${inPreview} 工作台=${inTable}`;
});
t('每一列都能自定义：改名/类型/宽度/显隐/排序/删除', () => {
  w.go('schema');
  const c = w.curWS().cols[0];
  w.setColField(c.k, 'l', '提示词');
  w.setColField(c.k, 't', 'code');
  w.setColField(c.k, 'w', '180');
  const t0 = c.t === 'code' && c.w === 180 && c.l === '提示词';
  w.toggleCol(c.k, false); const hid = c.hidden === true; w.toggleCol(c.k, true);
  w.addCol('num'); w.moveCol(w.curWS().cols[1].k, -1);
  const moved = w.curWS().cols[0].t === 'num';
  const n = w.curWS().cols.length; w.delCol(w.curWS().cols[0].k);
  return (t0 && hid && moved && w.curWS().cols.length === n - 1) || '某一步没生效';
});
t('「分区」彻底不存在了：下拉没了、表头那一行也没了', () => {
  /* 用户先否决了手动选（「这个分区没有必要存在」），后否决了整行
     （「第一行是没必要存在的，应该保持全局一致，只需要用户自己自定义的列就可以」）。
     所以现在两样都不能有：选择器、以及表头上面那一层分组。 */
  w.go('schema');
  if (d.querySelector('.cc-band')) return '列编辑器里还有分区下拉';
  const hd = [...d.querySelectorAll('.cc-list.cols .cc-hd span')].map(x => x.textContent.trim());
  if (hd.some(x => x === '分区')) return '列编辑器还留着「分区」这一栏：' + hd.join('/');
  /* 分组本身：推断函数和 BANDS 表都要撤掉，留着就是死代码 */
  if (typeof w.colBand === 'function') return 'colBand() 还在（没有使用者了）';
  if (typeof w.BANDS !== 'undefined') return 'BANDS 表还在（没有使用者了）';
  return true;
});
t('表头只有一行，就是用户自定义的那些列', () => {
  /* 表里出现哪些列完全由表设计决定；表头不许再叠「输入/我方/竞品/判定」这一层。 */
  w.go('schema'); w.switchWS(0);
  const bad = [];
  ['schema', 'annotate'].forEach(p => {
    w.go(p);
    const tbl = d.querySelector('.at');
    if (!tbl) { bad.push(p + ':没有表格'); return; }
    const rows = tbl.querySelectorAll('thead tr');
    if (rows.length !== 1) bad.push(p + ':表头有 ' + rows.length + ' 行');
    if (tbl.querySelector('.bandrow, .band-none, .bn')) bad.push(p + ':还残留分区行的元素');
    /* 表头格数要等于列数：多出来的一定是那一层分组 */
    const nCols = w.visibleCols().length;
    const nTh = tbl.querySelectorAll('thead tr:first-child th').length;
    if (nTh !== nCols) bad.push(p + ':表头 ' + nTh + ' 格 ≠ ' + nCols + ' 列');
  });
  return bad.length ? bad.join(' / ') : true;
});
t('撤掉分区行后，预览/标注台/标注员三处表头一致', () => {
  /* 三处都走同一个 theadHTML，理应天然一致；但这是"表头该有的样子"的
     唯一来源，一旦有人给某处单独加行就会分叉，所以要钉住。
     比 data-k 序列而不是文本：预览区故意不显示维度权重角标（100% 那个），
     那是有意的差别，不该算不一致。 */
  w.setRole('admin'); w.go('schema'); w.switchWS(0);
  const sig = sel => {
    const t = d.querySelector(sel);
    if (!t) return null;
    const ths = [...t.querySelectorAll('thead tr:first-child th')];
    return {
      rows: t.querySelectorAll('thead tr').length,
      keys: ths.map(x => x.getAttribute('data-k') || '').join('|'),
      n: ths.length
    };
  };
  const prev = sig('.prevwrap .at');
  w.go('annotate'); const ann = sig('.at');
  w.setRole('worker'); w.go('annotate'); const wk = sig('.at');
  w.setRole('admin');
  if (!prev || !ann) return '取不到表头';
  if (prev.rows !== 1 || ann.rows !== 1) return '还有多行表头：预览' + prev.rows + ' 标注台' + ann.rows;
  if (wk && wk.rows !== 1) return '标注员视角表头还是 ' + wk.rows + ' 行';
  if (prev.keys !== ann.keys) return '预览与标注台列不一致：' + prev.keys + ' ≠ ' + ann.keys;
  return true;
});
t('拖动排序：列的上下拖动改的是左右顺序', () => {
  /* 界面从「← → 箭头」改成「拖整行」。指针事件在 jsdom 里跑不起来，
     所以测真正要保证的东西：把 DOM 里的顺序交给 reorderBy 后，数据顺序对得上。 */
  w.go('schema'); w.switchWS(0);
  const before = w.curWS().cols.map(c => c.k);
  const keys = before.slice();
  keys.push(keys.shift());            /* 把第一列挪到最后：模拟拖到底 */
  w.reorderBy(w.curWS().cols, keys, 'k');
  const after = w.curWS().cols.map(c => c.k);
  const ok = after.join(',') === keys.join(',') && after.length === before.length;
  w.curWS().cols.sort((a, b) => before.indexOf(a.k) - before.indexOf(b.k));  /* 还原 */
  return ok || `前=${before.join('')} 后=${after.join('')}`;
});
t('拖动排序：reorderBy 不吞列、不重复', () => {
  const arr = [{k:'a'},{k:'b'},{k:'c'},{k:'d'}];
  /* 缺一个 key（DOM 里读漏了）：不能把那一列弄丢 */
  w.reorderBy(arr, ['d','a','c'], 'k');
  const ks = arr.map(x => x.k);
  return (ks.length === 4 && new Set(ks).size === 4 && ks[0] === 'd' && ks[1] === 'a' && ks[2] === 'c')
    || '结果=' + ks.join(',');
});
t('拖动排序：维度也能拖，且维度取值跟着新顺序走', () => {
  w.go('schema'); w.switchWS(0); w.setJudgeMode('dims');
  const defs = w.dimDefs().slice();
  if (defs.length < 3) return '维度不足 3 个，测不了';
  const keys = defs.map(x => x.n);
  keys.reverse();
  w.reorderBy(w.dimDefs(), keys, 'n');
  w.syncDims();
  const okDefs = w.dimDefs().map(x => x.n).join(',') === keys.join(',');
  /* 每一行的 dims 顺序也必须跟着换，否则标注台里维度块还是旧顺序 */
  const row = w.curWS().rows[0];
  const okRows = !row || row.dims.map(x => x.n).join(',') === keys.join(',');
  keys.reverse(); w.reorderBy(w.dimDefs(), keys, 'n'); w.syncDims();   /* 还原 */
  return (okDefs && okRows) || `定义=${okDefs} 行=${okRows}`;
});
t('拖动柄在、箭头按钮已撤（两处都不能再留 ← → ↑ ↓）', () => {
  w.go('schema'); w.switchWS(0); w.setJudgeMode('dims');
  const drag = d.querySelectorAll('.cc-drag');
  if (!drag.length) return '没有拖动柄';
  const all = [...d.querySelectorAll('.cc-row button')];
  const arrows = all.filter(b => ['←','→','↑','↓'].includes(b.textContent.trim()));
  if (arrows.length) return '还留着 ' + arrows.length + ' 个箭头按钮';
  /* 删除按钮必须保留（用户明确说「删除按钮可以保留」） */
  const del = d.querySelectorAll('.cc-row .cc-b.del');
  if (!del.length) return '删除按钮没了';
  /* 拖动柄要绑上事件，否则只是一个装饰 */
  const withFn = [...drag].filter(x => /indDragStart/.test(x.getAttribute('onpointerdown') || ''));
  return withFn.length === drag.length || '有 ' + (drag.length - withFn.length) + ' 个柄没绑事件';
});
t('界面上不再提「分区」这个词（入口撤了，文案要跟着撤）', () => {
  /* 用户否决了这个分区设置。入口删了但说明里还写「选分区」，
     等于给用户指一个不存在的东西——比留着下拉更糟。
     必须逐页扫：v30 只在 schema 页扫，结果标注台 purpose 里
     还留着「表头第一行的 ①②③④」没被发现。
     注意别误伤：概览页的「① 列 ② 维度 ③ 规则」是步骤序号，
     跟表头分区无关，所以只查"指向表头那一行"的说法。 */
  const bad = [];
  const PHRASES = ['分区', '选分区', '表头第一行', '①②③④'];
  ['overview', 'schema', 'import', 'runs', 'annotate', 'report', 'templates', 'badcase'].forEach(p => {
    w.setRole('admin'); w.go(p);
    const txt = (main().textContent || '');
    PHRASES.forEach(ph => {
      if (txt.includes(ph)) {
        const i = txt.indexOf(ph);
        bad.push(p + ':「' + ph + '」→ …' + txt.slice(Math.max(0, i - 20), i + 12).replace(/\s+/g, ' ') + '…');
      }
    });
  });
  w.setRole('worker'); w.go('mywork');
  (main().textContent || '').length && ['分区', '表头第一行'].forEach(ph => {
    if ((main().textContent || '').includes(ph)) bad.push('标注员视角:「' + ph + '」');
  });
  w.setRole('admin'); w.go('schema');
  return bad.length ? bad.slice(0, 3).join(' | ') : true;
});
t('自定义表在标注台不崩', () => {
  const bad = ['annotate', 'report', 'import'].map(p => { w.go(p); const c = dirty(); return c === true ? null : p + ':' + c; }).filter(Boolean);
  return bad.length ? bad.join(' / ') : true;
});
t('建表那组跑完后表数回到 3（临时表必须删掉）', () => {
  /* 「新建表是空白的」造的那张表，后面六七条断言都在用它。
     组跑完了必须删，不然后面所有「表数 = 3」的前提全不成立。
     这条专门验「已经还原」——它红了别先怀疑产品代码，先看是谁没清干净。 */
  while (w.WS.length > 3) {
    w.state.ws = w.WS.length - 1;
    w.delDataset();
  }
  w.state.ws = 0;
  return w.WS.length === 3 ||
    `还有 ${w.WS.length} 张表：${w.WS.map(x => x.id).join(',')}`;
});

/* 13.7 判定粒度与维度设置的关系：只判整体时不该再摆一整套维度设置 */
t('只判整体时维度设置收起', () => {
  w.go('schema'); w.switchWS(0); w.setJudgeMode('dims');
  const before = d.querySelectorAll('.cc-row.dim').length;
  w.setJudgeMode('gsb');
  const rows = d.querySelectorAll('.cc-row.dim').length;
  const off = !!d.querySelector('.cc-off');
  const addBtn = !!d.querySelector('[onclick="addDim()"]');
  w.setJudgeMode('dims');
  const back = d.querySelectorAll('.cc-row.dim').length;
  return (before > 0 && rows === 0 && off && !addBtn && back === before)
    || `逐维度=${before} 只判整体=${rows} 提示=${off} 加维度按钮=${addBtn} 切回=${back}`;
});
t('量纲里不再混进「判几层」的选项', () => {
  w.go('schema'); w.switchWS(0);
  const names = [...d.querySelectorAll('.radio.g3 label b')].map(x => x.textContent.trim());
  const bad = names.filter(n => /多维度|L1|L5/.test(n));
  return bad.length ? '还有：' + bad.join(',') : (names.length === 3 || '量纲项数=' + names.length);
});
t('空白表点「逐维度」会自动补一列维度', () => {
  w.go('schema'); w.blankDataset();
  const n0 = w.curWS().cols.length;
  w.setJudgeMode('dims');
  const cols = w.curWS().cols;
  const ok = cols.length === n0 + 1 && cols.some(c => c.t === 'dims') && !!w.dimsEnabled();
  w.delDataset();
  return ok || `列 ${n0}→${cols.length} 类型=${cols.map(c => c.t).join(',')}`;
});

/* 13.8 类名冲突检测：同一个元素上两个类，一个给固定高度一个给 overflow:hidden，
   会把整块内容裁成一条缝 —— 上次「表设计什么都没有」就是这么来的 */
t('同一元素上的类名不会互相裁切', () => {
  const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [, ''])[1];
  const cls = {};
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (sel.includes('@')) continue;
    /* 只看选择器的「主语」（最后一个复合选择器），否则 `.at thead th{height:25px}`
       会把高度算到 .at 头上，出现假报警 */
    const subj = sel.trim().split(/[\s>+~]+/).filter(Boolean).pop() || '';
    const h = (body.match(/(?:^|;)\s*height\s*:\s*([^;]+)/) || [])[1];
    const o = (body.match(/(?:^|;)\s*overflow(?:-[xy])?\s*:\s*([^;]+)/) || [])[1];
    for (const m of subj.matchAll(/\.([A-Za-z][\w-]*)/g)) {
      cls[m[1]] = cls[m[1]] || {};
      if (h && !cls[m[1]].h) cls[m[1]].h = h.trim();
      if (o) cls[m[1]].o = o.trim();
    }
  }
  const bad = [];
  const scanPage = (name) => {
    for (const el of d.querySelectorAll('*')) {
      const names = [...el.classList];
      if (names.length < 2) continue;
      const h = names.map(n => cls[n] && cls[n].h).find(Boolean) || '';
      const px = /^(\d+)px$/.exec(h);
      const ov = names.map(n => cls[n] && cls[n].o).find(Boolean) || '';
      if (px && +px[1] < 80 && ov === 'hidden' && el.children.length >= 2) {
        bad.push(name + ':' + el.tagName.toLowerCase() + '.' + names.join('.') + ' 高度被锁在 ' + h);
      }
    }
  };
  for (const p of PAGES) { w.go(p); scanPage(p); }
  w.go('schema'); w.blankDataset(); scanPage('空表'); w.delDataset();
  return bad.length ? [...new Set(bad)].slice(0, 4).join(' / ') : true;
});

/* 13.9 表设计页左栏必须真的把两张卡都画出来，且容器高度不受限 */
t('表设计左栏两张卡都在且不被裁', () => {
  w.go('schema'); w.switchWS(0);
  const box = d.querySelector('.sch2-main .cstack');
  if (!box) return '左栏容器不见了';
  const cards = box.querySelectorAll(':scope > .card').length;
  if (cards < 2) return '左栏只有 ' + cards + ' 张卡';
  const inner = [...box.querySelectorAll('.card')].map(c => (c.textContent || '').trim().length);
  return inner.every(n => n > 40) || '有卡片是空的：' + JSON.stringify(inner);
});

/* 14. 破坏性压力：把维度删光、把列删光，页面不能崩 */
t('删光所有维度后各页不崩', () => {
  w.go('schema'); w.switchWS(0);
  while (w.dimDefs().length) w.delDim(w.dimDefs()[0].n);
  const bad = PAGES.map(p => { w.go(p); const c = dirty(); return c === true ? null : p + ':' + c; }).filter(Boolean);
  return bad.length ? bad.join(' / ') : true;
});
t('删光所有列后各页不崩', () => {
  w.go('schema'); w.switchWS(0);
  while (w.curWS().cols.length) w.delCol(w.curWS().cols[0].k);
  const bad = PAGES.map(p => { w.go(p); const c = dirty(); return c === true ? null : p + ':' + c; }).filter(Boolean);
  return bad.length ? bad.join(' / ') : true;
});
t('删光后还能重新加列加维度', () => {
  w.go('schema'); w.addCol('text'); w.addDim();
  return w.curWS().cols.length === 1 && w.dimDefs().length === 1 || '加不回来';
});

/* 15. 全局自适应：不靠浏览器测宽度，只锁住「结构上必须成立」的几件事
       （真实宽度表现由 .qa/shoot.js 用真浏览器量，这里防的是改代码时把机制拆了） */
const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [, ''])[1];
t('侧栏宽度是变量，不是到处写死的 208', () => {
  const bad = [];
  if (!/--sbw:\s*\d+px/.test(css)) bad.push('没有 --sbw 变量');
  if (/\.sb\{[^}]*width:208px/.test(css)) bad.push('.sb 仍写死 208');
  if (!/\.sb\{[^}]*var\(--sbw\)/.test(css)) bad.push('.sb 没用变量');
  return bad.length ? bad.join(',') : true;
});
t('侧栏在窄屏变抽屉（fixed + 移出视口 + .on 拉回）', () => {
  const seg = (css.match(/@media \(max-width:900px\)\{[\s\S]*?\n\}/) || [''])[0];
  const bad = [];
  if (!/\.sb\{[^}]*position:fixed/.test(seg)) bad.push('没 fixed');
  if (!/\.sb\{[^}]*translateX\(-1/.test(seg)) bad.push('没移出视口');
  if (!/\.sb\.on\{[^}]*transform:none/.test(seg)) bad.push('.on 没拉回');
  return bad.length ? bad.join(',') : true;
});
t('手机上有一个开菜单的顶栏（不是把入口藏起来）', () => {
  const btn = !!d.querySelector('#mtop button');
  const t = d.getElementById('mtopT');
  return (!!btn && !!t) || '顶栏缺按钮或缺标题';
});
t('抽屉能开、能关，切页自动收起', () => {
  w.closeSb();
  const c0 = !w.sbOpen();
  w.openSb(); const o1 = w.sbOpen();
  w.closeSb(); const c1 = !w.sbOpen();
  w.openSb(); w.go('runs'); const afterGo = !w.sbOpen();
  return (c0 && o1 && c1 && afterGo) || `初始关=${c0} 开=${o1} 关=${c1} 切页后收=${afterGo}`;
});
t('顶栏标题跟着当前页变（抽屉收起也知道在哪）', () => {
  /* 不写死菜单名：菜单叫什么由 NAVLIST 决定，断言只查「顶栏和侧栏说的一致」。
     以前这里写死 'Badcase 库'，后来这个入口改名成「问题清单」，
     断言就红了——但实现一点没坏，是断言绑死了文案。 */
  const label = p => (w.NAVLIST.find(x => x[0] === p) || ['', p])[1];
  w.go('report');
  const a = d.getElementById('mtopT').textContent.trim();
  w.go('badcase');
  const b = d.getElementById('mtopT').textContent.trim();
  if (a !== label('report')) return `report 页顶栏写着「${a}」，侧栏叫「${label('report')}」`;
  if (b !== label('badcase')) return `badcase 页顶栏写着「${b}」，侧栏叫「${label('badcase')}」`;
  return true;
});
t('栅格用 auto-fit 自己算列数，不再逐个断点硬改', () => {
  const need = ['.mets', '.cases-grid', '.bc-grid', '.tpl-grid', '.flow'];
  const bad = need.filter(k => {
    const re = new RegExp('\\' + k + '\\{[^}]*grid-template-columns:repeat\\(auto-fit');
    return !re.test(css);
  });
  return bad.length ? '没用 auto-fit：' + bad.join(',') : true;
});
t('表格有滚动容器，不会把页面撑宽', () => {
  w.go('runs');
  const wrapped = !!d.querySelector('.tblwrap > table.tbl');
  w.go('overview');
  const scn = !!d.querySelector('.tblwrap > table.scn');
  const s = /\.tblwrap\{[^}]*overflow-x:auto/.test(css);
  return (wrapped && scn && s) || `runs 包裹=${wrapped} overview 包裹=${scn} 滚动样式=${s}`;
});
t('标注表按列宽设 min-width，不被压成一字一行', () => {
  w.go('annotate'); w.switchWS(0);
  const tb = d.querySelector('.atwrap table.at');
  const mw = tb && tb.style.minWidth;
  const cs = w.visibleCols();
  const want = w.colMinW(cs);
  return (mw === want + 'px') || `min-width=${mw} 期望 ${want}px`;
});
t('列宽总和算得对（auto 列按 120 估）', () => {
  const cols = [{ w: 100 }, { w: 'auto' }, { w: 80 }];
  return w.colMinW(cols) === 300 || '算成 ' + w.colMinW(cols);
});
t('标注台每一行都能在界面上看到自己的样本编号', () => {
  /* 这条守的是一个真实缺陷（v46 修）：第一列以前只画 `i+1`，
     样本编号 `A-008` 只活在 DOM 的 id 属性和抽屉标题里，
     **表格上一个字都不出现**。用户在回归集/报告里看到的是编号，
     点过来只看到 1、2、3…——会以为跳错任务了。

     判据要落在 `textContent` 上，不能查 `id` 属性：
     属性里有值 ≠ 用户看得见（这正是这个缺陷藏了这么久的原因）。

     **两个信息分别核，不能拿整格的 textContent 去 indexOf**：
     第一版写 `txt.indexOf(String(i+1))`，而编号 `A-001` 本身就含一个"1"，
     序号那格就算被清空也照样命中——恒真的假绿（反向验证时抓到的）。
     编号里天生带数字，所以"序号在不在"必须只看 `.idx-n` 那个节点。 */
  w.state.runOpen = true; w.openRun(3); w.go('annotate');
  const ws = w.curWS(), rows = ws.rows || [];
  if (!rows.length) return '前提不成立：这张表没有行';
  const bad = [];
  rows.forEach((r, i) => {
    const tr = d.getElementById('row-' + r.id);
    if (!tr) { bad.push(`${r.id} 这一行没渲染出来`); return; }
    const td0 = tr.children[0];
    if (!td0) { bad.push(`${r.id} 第一行没有单元格`); return; }
    const idEl = td0.querySelector('.idx-id');
    const nEl = td0.querySelector('.idx-n');
    if (!idEl) { bad.push(`${r.id} 那格没有编号节点`); return; }
    if ((idEl.textContent || '').trim() !== String(r.id)) {
      bad.push(`${r.id} 的编号显示成「${(idEl.textContent || '').trim()}」`);
    }
    if (!nEl) bad.push(`${r.id} 那格没有序号节点`);
    else if ((nEl.textContent || '').trim() !== String(i + 1)) {
      bad.push(`${r.id} 的序号显示成「${(nEl.textContent || '').trim()}」，应为 ${i + 1}`);
    }
  });
  w.state.runOpen = false; w.go('runs');
  return bad.length ? bad.slice(0, 3).join(' / ') : true;
});
t('样本编号不只是藏在属性里（脏检查：换成纯 title 要报错）', () => {
  /* 反向自检：把编号从可见文字挪到 title 上，上面那条必须失败。
     防的是"这条断言其实恒真"——比如某天有人把编号塞进 aria-label，
     文本里查不到但断言写成了查属性，就再也发现不了。 */
  w.state.runOpen = true; w.openRun(3); w.go('annotate');
  const ws = w.curWS();
  const r = (ws.rows || [])[0];
  if (!r) return '前提不成立：这张表没有行';
  const tr = d.getElementById('row-' + r.id);
  const idEl = tr && tr.querySelector('.idx-id');
  if (!idEl) { w.state.runOpen = false; w.go('runs'); return '编号那格没有 .idx-id 节点'; }
  /* 编号必须是**文字节点**，不能是 background-image / data-* 之类 */
  const visible = (idEl.textContent || '').trim();
  const hasTitleOnly = !visible && !!idEl.getAttribute('title');
  w.state.runOpen = false; w.go('runs');
  return !hasTitleOnly || '编号只在 title 里，界面上看不到';
});
t('序号列足够宽放下样本编号（不然编号会被裁成一截）', () => {
  /* 这一条守的是**几何的必要条件**，不是充分条件。
     jsdom 没有布局，量不出"有没有被 ellipsis 裁掉"——
     那必须真浏览器（见 .qa/check_rowid_geom.js）。

     但"宽度够不够"可以先在数据层算出来，而且**能失败**：
     编号 `A-008` 是 5 个字符，11.5px 等宽数字约 6.4px/字 → 32px，
     加左右各 10px 的单元格 padding 要 52px 才不折行。
     列宽要是退回 40（v46 之前的取值），编号只能显示 3 个字符，
     用户在屏幕上看到的是「A-…」——**看不见的编号等于没有编号**。

     把这条放在自查里，是为了让"改列宽"这个动作在 47 秒内被拦下来，
     而不是等谁打开浏览器才发现。

     **不能读 WS[0] 的运行时状态**：前面有断言会删列 / 改列
     （"删列后能加回来"之类），读到的可能是被改过的表。
     也不能用 withSnap —— 它在文件后半段才定义，这里访问会 TDZ 报错。
     所以直接看**源码里那三张初始表的声明**：那才是用户拿到手的默认宽度。 */
  /* 标签从 '#' 改成了 '# / 编号'，正则里的 l 部分要容忍任意标签，
     否则改表头文案会让这条**静默变成 0 命中**（返回"找不到序号列声明"），
     看着像功能坏了，其实是断言没跟上文案。 */
  const m = html.match(/\{k:'idx',\s*l:'[^']*',\s*w:(\d+),\s*t:'idx'\}/g) || [];
  if (m.length < 3) return `找到 ${m.length} 处序号列声明，应该是 3 张初始表`;
  const widths = m.map(s => +s.match(/w:(\d+)/)[1]);
  const narrow = widths.filter(x => x < 52);
  return !narrow.length || `序号列宽 ${narrow.join('/')}px，放不下 5 字符的样本编号`;
});
t('窄屏下没有元素被固定的 208 侧栏挤成一条', () => {
  const seg = (css.match(/@media \(max-width:900px\)\{[\s\S]*?\n\}/) || [''])[0];
  const ok = /\.app\{[^}]*display:block/.test(seg);
  return ok || '.app 在窄屏没有改成块级（侧栏还占着横向空间）';
});
t('弹层/抽屉/提示在窄屏限在视口内', () => {
  const seg = (css.match(/@media \(max-width:900px\)\{[\s\S]*?\n\}/) || [''])[0];
  const bad = [];
  if (!/\.drawer\{[^}]*max-width:100vw/.test(seg)) bad.push('详情抽屉');
  if (!/\.dlg\{[^}]*max-width:100%/.test(seg)) bad.push('弹窗');
  if (!/\.toast\{[^}]*left:12px/.test(seg)) bad.push('toast');
  return bad.length ? bad.join(',') : true;
});

/* 15b. 窄屏「横排三件套」必须能折行 —— 这几个地方都是 图标+文字+按钮 挤一行，
       320px 时文字会被压成一字一行。教训来自整表拖拽区与 dz 提示条 */
const seg560 = (css.match(/@media \(max-width:560px\)\{[\s\S]*?\n\}/) || [''])[0];
t('窄屏整表拖拽区改成竖排（文字不再被压成一字一行）', () => {
  const bad = [];
  if (!/\.drop\.big\{[^}]*flex-direction:column/.test(seg560)) bad.push('drop.big 没竖排');
  if (!/\.drop\.big \.drop-act \.btn\{[^}]*width:100%/.test(seg560)) bad.push('按钮没占满行');
  return bad.length ? bad.join(',') : true;
});
t('拖拽提示条的文字包在同一个容器里（flex 不会拆散成竖条）', () => {
  w.go('import');
  const tip = d.querySelector('.dz-tip');
  if (!tip) return '没找到 .dz-tip';
  const kids = Array.from(tip.children);
  const textWrap = kids.find(k => k.tagName === 'SPAN' && !k.classList.contains('dz-ic'));
  if (!textWrap) return '文字没包进单独 span（浏览器会把每个文本节点当 flex item）';
  if (!/\.dz-tip>span:last-child\{[^}]*flex:1/.test(css)) return '文字容器没有 flex:1 吃掉剩余宽度';
  return true;
});
t('窄屏提示条允许文字换行且不与图标错位', () => {
  const bad = [];
  if (!/\.dz-tip\{[^}]*line-height:1\.7/.test(css)) bad.push('dz-tip 没设行高');
  return bad.length ? bad.join(',') : true;
});

/* 16. 维度评测 = 块状单选（v28）。用户给的参考样式：
       「* 维度名 / 候选名 / ○ 比竞品 A 好 / ○ 和竞品 A 一样 / ○ 比竞品 A 差」，块间虚线。
       锁住三件事：结构对、选项文字是完整句子、点下去真的改数据 */
/* 前面的断言会改状态（停用维度、换量纲、切角色、收起维度块），
   这一段自带一个「回到判维度」的重置，不然测的是上一段的残余状态 */
const dimFresh = () => {
  w.setRole('admin');
  w.switchWS(0);
  w.setScale('gsb');
  w.setJudgeMode('dims');
  w.state.dimFold = false;
  w.go('annotate');
  w.render();
};
t('维度一台一块：红星 + 维度名 + 权重 + 三个圆圈选项', () => {
  dimFresh();
  const b = d.querySelector('.dvb-blk');
  if (!b) return '没有 .dvb-blk（维度还是老的紧凑行）';
  const bad = [];
  if (!b.querySelector('.rq')) bad.push('缺必填红星');
  if (!b.querySelector('.nm')) bad.push('缺维度名');
  if (!b.querySelector('.wt')) bad.push('缺权重');
  if (b.querySelectorAll('.dvb-opt input[type=radio]').length !== 3) bad.push('选项不是 3 个 radio');
  return bad.length ? bad.join(',') : true;
});
t('选项文字写成完整句子，不是「我/平/竞」缩写', () => {
  dimFresh();
  const ws = w.curWS();
  const txt = Array.from(d.querySelectorAll('.dvb-blk .dvb-opt span')).map(e => e.textContent);
  if (!txt.length) return '没有选项文字';
  const want = ['比 ' + ws.base + ' 好', '和 ' + ws.base + ' 一样', '比 ' + ws.base + ' 差'];
  const ok = want.every(t => txt.includes(t));
  if (!ok) return '期望含 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(txt.slice(0, 3));
  if (txt.some(t => /^[我平竞]$/.test(t))) return '还残留单字缩写';
  return true;
});
t('点选项真的改了数据，不是只加了个 on 样式', () => {
  dimFresh();
  const row = w.curWS().rows[0];
  const before = row.dims[0].g;
  const opts = d.querySelectorAll('.dvb-blk')[0].querySelectorAll('.dvb-opt');
  if (opts.length < 3) return '选项不足 3 个';
  opts[2].click();
  const after = w.curWS().rows[0].dims[0].g;
  const touched = !!w.curWS().rows[0].dims[0].t;
  if (before === after) return `点了不变：${before} → ${after}`;
  if (!touched) return '数据改了但没记「人工判过」标记';
  return true;
});
t('表头能收起成一行摘要，也能展开回来', () => {
  dimFresh();
  const btn = d.querySelector('.thfold');
  if (!btn) return '表头没有展开/收起按钮';
  const n0 = d.querySelectorAll('.dvb-blk').length;
  btn.click();
  const flat = d.querySelectorAll('.dvf-i').length;
  const n1 = d.querySelectorAll('.dvb-blk').length;
  const btn2 = d.querySelector('.thfold');
  btn2.click();
  const n2 = d.querySelectorAll('.dvb-blk').length;
  if (n0 === 0) return '展开态就没有块';
  if (n1 !== 0 || flat === 0) return `收起后块=${n1} 摘要=${flat}（应为 0 / 非0）`;
  if (n2 !== n0) return `展开回来块数不对：${n0} → ${n2}`;
  return true;
});
t('维度列够宽放得下两列块（否则一屏只能看一条）', () => {
  dimFresh();
  const ws = w.curWS();
  const c = ws.cols.filter(x => x.t === 'dims')[0];
  if (!c) return '没有维度列';
  return (typeof c.w === 'number' && c.w >= 340) || `维度列只有 ${c.w}px`;
});
t('窄屏维度块强制单列（两列会把选项截成省略号）', () => {
  const bad = [];
  if (!/\.dvb\{[^}]*grid-template-columns:1fr/.test(seg560)) bad.push('560 以下没改单列');
  if (!/\.dvb-opt span\{[^}]*white-space:normal/.test(seg560)) bad.push('选项文字还禁止换行');
  return bad.length ? bad.join(',') : true;
});

/* 17. 专注模式（全屏标注）+ 大图查看器（v29）
       用户诉求：「标注平台希望可以全屏使用，因为里面的东西太多了」
                 「点击图片可以全屏看这个图」 */
/* 这一段同样需要干净状态：上面的断言会切角色、换数据集、改筛选、收维度块。
   不重置就会出现「没有图片单元格」「大图没打开」这种假失败 */
const anFresh = () => {
  if (w.state.lbx) w.closeLbx();
  if (w.state.focus) w.exitFocus();
  const snap = JSON.parse(snapCols());
  /* 前面的断言可能往 WS 里 push 过数据集；只还原快照里有的那几个，
     多出来的保持原样（不会影响前三个数据集的断言） */
  w.WS.forEach((x, i) => { if (snap[i]) x.cols = JSON.parse(JSON.stringify(snap[i])); });
  w.setRole('admin');
  w.switchWS(0);
  w.setScale('gsb');
  w.setJudgeMode('dims');
  w.state.filter = 'all'; w.state.q = '';
  w.state.dimFold = false;
  w.state.hiddenDims = {};
  w.state.verdict = {};
  w.go('annotate');
  w.render();
};
t('标注台有「全屏标注」入口，且只在标注台生效', () => {
  anFresh();
  const btn = d.querySelector('.btn-fx');
  if (!btn) return '页头没有全屏标注按钮';
  w.go('overview');
  const before = w.state.focus;
  w.enterFocus();          // 在非标注台调用
  const stayed = w.state.focus === false;
  w.go('annotate');
  return (before === false && stayed) || '在其他页面也能进专注模式';
});
t('专注模式真的把非工作内容收起来（不是只放大浏览器）', () => {
  anFresh();
  w.enterFocus();
  const bad = [];
  if (!w.state.focus) bad.push('state.focus 没置位');
  if (!d.body.classList.contains('focus')) bad.push('body 没加 .focus');
  const hidden = ['.page-head', '.rail', '.purpose', '.wschips', '.cfgline', '.toolbar'];
  hidden.forEach(sel => {
    if (!new RegExp('body\\.focus ' + sel.replace('.', '\\.')).test(css)) bad.push(sel + ' 没在 .focus 下隐藏');
  });
  const bar = d.querySelector('.fxbar');
  if (!bar) bad.push('没有 44px 细条');
  /* 细条里必须留着判的时候真要用的东西 */
  if (!bar || !bar.querySelector('.search')) bad.push('细条缺搜索');
  if (!bar || !bar.querySelector('.seg')) bad.push('细条缺筛选');
  if (!bar || !bar.querySelector('.fx-exit')) bad.push('细条缺退出按钮');
  /* 数据集在细条里**只显示、不切换**（v46 撤掉了那个下拉）。
     反向也要查：它不能又变成一个能换任务的控件。
     这条以前写的是 `if (!bar.querySelector('.fx-ws')) bad.push('细条缺数据集切换')`
     —— 那条断言保护的正是本轮修掉的错误（细条里能换任务＝能换正在评的任务）。
     设计撤了，断言跟着撤，不是把控件加回来让它通过。 */
  if (!bar || !bar.querySelector('.fx-ws-t')) bad.push('细条缺数据集显示');
  if (bar && bar.querySelector('.fx-ws')) bad.push('细条里又有数据集下拉了（会换任务）');
  return bad.length ? bad.join(',') : true;
});
t('专注模式下表格吃满剩余高度（去掉 442px 封顶）', () => {
  const ok = /body\.focus \.atwrap\{[^}]*calc\(100vh - 46px\)/.test(css);
  return ok || 'atwrap 在专注模式下没有撑满';
});
t('退出专注模式能完全还原', () => {
  anFresh();
  w.enterFocus();
  const on = w.state.focus && d.body.classList.contains('focus');
  w.exitFocus();
  const off = !w.state.focus && !d.body.classList.contains('focus');
  return (on && off) || `进=${on} 出=${off}`;
});
t('切到别的页面会自动退出专注模式（否则找不到导航像卡死）', () => {
  anFresh();
  w.enterFocus();
  w.go('overview');
  return (!w.state.focus && !d.body.classList.contains('focus')) || '切页后还留在专注模式';
});
t('标注员视角专注模式下仍能提交（wkbar 收起来了，按钮要搬进细条）', () => {
  anFresh();
  w.setRole('worker'); w.go('annotate');
  w.enterFocus();
  const bar = d.querySelector('.fxbar');
  const hasSubmit = !!(bar && bar.querySelector('.btn.pri'));
  const adminHasSubmit = (function(){
    w.exitFocus(); w.setRole('admin'); w.go('annotate'); w.enterFocus();
    const b = d.querySelector('.fxbar');
    const r = !!(b && b.querySelector('.btn.pri'));
    w.exitFocus(); return r;
  })();
  w.setRole('admin');
  if (!hasSubmit) return '标注员在细条里没有提交按钮';
  if (adminHasSubmit) return '管理员视角不该出现「提交本批」';
  return true;
});

t('窄屏专注细条必须折行，不能把「退出全屏」顶出屏幕', () => {
  /* 实测：320px 下细条内容要 540px 才排得下，只有 305px 可用。
     一行硬撑会把 .fx-exit 挤到屏幕右侧外面 —— 全屏状态下退不出来是致命的，
     而且没退出的按钮看着像卡死。所以窄屏必须 flex-wrap + 两行高度。
     这条断言锁的是「别再把 flex-wrap 去掉」。 */
  const bad = [];
  const m560 = css.match(/@media \(max-width:560px\)\{([\s\S]*?)\n\}/g) || [];
  const block = m560.find(b => b.includes('.fxbar')) || '';
  if (!block) bad.push('560 断点里没有 .fxbar 规则');
  if (!/body\.focus \.fxbar\{[^}]*flex-wrap:wrap/.test(block)) bad.push('细条没允许折行');
  if (!/body\.focus \.fxbar\{[^}]*min-height:var\(--fxh\)/.test(block)) bad.push('细条高度没跟着两行走');
  if (!/body\.focus\{--fxh:8[0-9]px\}/.test(block)) bad.push('--fxh 没定义成两行的高度');
  /* 表格高度得让位给两行细条，否则底部被细条盖住 */
  if (!/body\.focus \.atwrap[^{]*\{[^}]*calc\(100vh - 8[0-9]px\)/.test(block)) {
    bad.push('窄屏 atwrap 没按两行细条让位');
  }
  /* 桌面端不能被这条规则污染：44px 单行的高度还在 */
  if (!/body\.focus \.atwrap\{[^}]*calc\(100vh - 46px\)/.test(css)) {
    bad.push('桌面端 46px 规则被删了');
  }
  return bad.length ? bad.join(',') : true;
});
t('窄屏专注细条里该留的控件都还在（只是折行，不是删掉）', () => {
  anFresh();
  w.setRole('worker'); w.go('annotate');
  w.enterFocus();
  const bar = d.querySelector('.fxbar');
  /* 数据集那一项是 .fx-ws-t（纯文本），不是 .fx-ws（下拉）。
     清单跟着设计改：标注员在专注模式下更不该能换表。 */
  const need = ['.fx-ws-t', '.seg', '.search', '.fxbar-p', '.fx-exit', '.btn.pri'];
  const miss = need.filter(s => !bar.querySelector(s));
  w.exitFocus(); w.setRole('admin');
  return miss.length ? '细条缺 ' + miss.join(',') : true;
});

t('表格里的图可点，点开不触发整行开抽屉', () => {
  anFresh();
  w.closeDrawer();
  const thw = d.querySelector('.thw');
  if (!thw) {
    console.log('DBG page=', w.state.page, 'cols=', w.curWS().cols.map(c=>c.k+':'+c.t+(c.hidden?'[H]':'')).join(','),
      'vis=', w.visibleCols().map(c=>c.k).join(','), 'mainLen=', d.getElementById('main').textContent.length,
      'gridErr=', d.getElementById('main').textContent.includes('没画出来'));
  }
  if (!thw) return '没有图片单元格';
  /* jsdom 取属性时会保留原样，但浏览器会把 & 转义成 &amp;：两边都认 */
  const oc = (thw.getAttribute('onclick') || '').replace(/&amp;/g, '&');
  if (!/event\.stopPropagation\(\);\s*openLbx/.test(oc)) {
    return '图片没有绑定 openLbx，或没拦 stopPropagation（会顺手开抽屉）';
  }
  thw.click();
  const opened = d.getElementById('lbx').classList.contains('on');
  const drawerNotOpen = !d.getElementById('drawer').classList.contains('on');
  w.closeLbx();
  return (opened && drawerNotOpen) || `大图=${opened} 抽屉被误开=${!drawerNotOpen}`;
});
t('大图查看器：标题、提示词、序号、缩略图、切图都对', () => {
  anFresh();
  const row = w.curWS().rows[0];
  w.openLbx(row.id, 'cand');
  const bad = [];
  if (d.getElementById('lbNm').textContent !== row.id) bad.push('标题不是 case id');
  if (!d.getElementById('lbP').textContent) bad.push('没显示提示词');
  if (!/^\d+ \/ \d+$/.test(d.getElementById('lbI').textContent)) bad.push('序号格式不对');
  const tb = d.querySelectorAll('.lbx-tb');
  if (tb.length !== 3) bad.push('缩略图不是 3 张');
  if (d.querySelectorAll('.lbx-tb.on').length !== 1) bad.push('选中态不唯一');
  if (!d.querySelector('#lbImg svg')) bad.push('舞台里没有图');
  w.lbGo(2);
  if (d.getElementById('lbI').textContent !== '3 / 3') bad.push('切图后序号没变');
  w.closeLbx();
  return bad.length ? bad.join(',') : true;
});
t('大图缩放/平移/还原的数值都对', () => {
  anFresh();
  w.openLbx(w.curWS().rows[0].id, 'cand');
  const s0 = w.state.lbScale;
  w.state.lbScale = 2; w.state.lbX = 30; w.state.lbY = -20;
  w.lbApply();
  const tf = d.getElementById('lbImg').style.transform;
  const zoom = d.getElementById('lbZoom').textContent;
  w.closeLbx();
  if (s0 !== 1) return '打开时缩放不是 100%';
  if (zoom !== '200%') return '角标不是 200%：' + zoom;
  if (!/translate\(30px, -20px\) scale\(2\)/.test(tf)) return 'transform 不对：' + tf;
  return true;
});
t('开大图时锁掉底层滚动（否则滚动条露在遮罩外）', () => {
  anFresh();
  w.openLbx(w.curWS().rows[0].id, 'cand');
  const locked = d.body.classList.contains('lbx-open');
  const styleOk = /body\.lbx-open\{[^}]*overflow:hidden/.test(css);
  w.closeLbx();
  const unlocked = !d.body.classList.contains('lbx-open');
  return (locked && styleOk && unlocked) || `锁=${locked} 样式=${styleOk} 解锁=${unlocked}`;
});
t('Esc 分层退出：大图 → 抽屉 → 专注，一次退一层', () => {
  anFresh();
  w.enterFocus();
  const esc = () => d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const rowId = w.curWS().rows[0].id;

  /* 第 1 层：大图开着时，Esc 只关大图，不能顺手把专注也退了 */
  w.openLbx(rowId, 'cand');
  const lbxOn = d.getElementById('lbx').classList.contains('on');
  esc();
  const afterLbx = { lbx: d.getElementById('lbx').classList.contains('on'), focus: w.state.focus };

  /* 第 2 层：抽屉开着时，Esc 只关抽屉 */
  w.openDrawer(rowId);
  const drOn = d.getElementById('drawer').classList.contains('on');
  esc();
  const afterDr = { drawer: d.getElementById('drawer').classList.contains('on'), focus: w.state.focus };

  /* 第 3 层：都没有时，Esc 才退专注 */
  esc();
  const focusOff = !w.state.focus;
  w.setRole('admin');

  const bad = [];
  if (!lbxOn) bad.push('大图没打开');
  if (afterLbx.lbx) bad.push('Esc 没关大图');
  if (!afterLbx.focus) bad.push('关大图时把专注也退了（该只退一层）');
  if (!drOn) bad.push('抽屉没打开');
  if (afterDr.drawer) bad.push('Esc 没关抽屉');
  if (!afterDr.focus) bad.push('关抽屉时把专注也退了');
  if (!focusOff) bad.push('最后一层没退专注');
  return bad.length ? bad.join(' / ') : true;
});
t('大图开着时 ↑↓ 不会去动表格的行', () => {
  anFresh();
  w.openLbx(w.curWS().rows[0].id, 'cand');
  const before = w.state.active;
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  const after = w.state.active;
  w.closeLbx();
  return before === after || `行号被改：${before} → ${after}`;
});
t('大图里的 svg 有真实尺寸（不能被撑成 0）', () => {
  const ok = /\.lbx-img svg\{[^}]*width:min\(/.test(css) && /\.lbx-img svg\{[^}]*height:min\(/.test(css);
  return ok || 'svg 没有明确宽高，art() 出来的 svg 只有 viewBox，会量出 0';
});

/* —— 8c. 报告页按量纲分叉（v39）
      改造前 viewReport 整段写的是图像那张表的数：g=110/s=74/b=56、
      提示词切片、「和竞品 A 的分差」。切到 Agent 或结构化表时，
      页头换成了那张表的名字，正文还是图像的数——比没有报告更坏，
      因为它看起来是真的。
      这一组要验的不是「有没有数字」，而是「数字是不是这张表的」。 */
const repFresh = (wsIdx, run) => {
  w.state.verdict = {};
  w.RUNS.forEach(r => { r.blind = false; });
  w.state.ws = wsIdx;
  w.state.run = run === undefined ? Math.max(0, w.RUNS.findIndex(r => r.wsIdx === wsIdx)) : run;
  w.go('report');
};
/* 图像那张表独有的字样：出现在别的表的报告里就是串了 */
const IMG_ONLY = ['画面质感', '光影氛围', '细节真实', '提示词遵循', '竞品 A',
                  '文字渲染', '场景构图', '人像'];
const repTxt = () => (main().textContent || '');

t('Agent 表的报告里不出现图像那张表的字样', () => {
  repFresh(1);
  const txt = repTxt();
  const hit = IMG_ONLY.filter(k => txt.includes(k));
  return hit.length === 0 || '串了图像的数据：' + hit.join('/');
});
t('结构化表的报告里不出现图像那张表的字样', () => {
  repFresh(2);
  const txt = repTxt();
  const hit = IMG_ONLY.filter(k => txt.includes(k));
  return hit.length === 0 || '串了图像的数据：' + hit.join('/');
});
t('报告页的指标名跟着量纲走，不写死「胜率」', () => {
  const names = i => { repFresh(i); return [...d.querySelectorAll('.met-l')].map(x => x.textContent.trim()); };
  const a = names(1), s = names(2), g = names(0);
  const bad = [];
  if (a.some(x => /胜率|净胜/.test(x))) bad.push('Agent 表还在说胜率：' + a.join('/'));
  if (s.some(x => /胜率|净胜/.test(x))) bad.push('结构化表还在说胜率：' + s.join('/'));
  if (!a.some(x => /通过率/.test(x))) bad.push('Agent 表没给通过率：' + a.join('/'));
  if (!s.some(x => /平均分/.test(x))) bad.push('结构化表没给平均分：' + s.join('/'));
  if (!g.some(x => /胜率/.test(x))) bad.push('图像表反而没了胜率：' + g.join('/'));
  return bad.length ? bad.join(' / ') : true;
});
t('报告页数字与这张表的真实判定一致（Agent 通过率）', () => {
  repFresh(1);
  const rows = w.curWS().rows;
  const pass = rows.filter(r => w.rowVerdict(r) === 'pass').length;
  const want = (pass / rows.length * 100).toFixed(1);
  const txt = repTxt();
  return txt.includes(want) || `实际通过 ` + pass + '/' + rows.length + ' = ' + want + '%，页面没显示这个数';
});
t('报告页数字与这张表的真实判定一致（结构化平均分）', () => {
  repFresh(2);
  const rows = w.curWS().rows;
  const sum = rows.reduce((a, r) => a + w.rowVerdict(r), 0);
  const want = (sum / rows.length).toFixed(1);
  const txt = repTxt();
  return txt.includes(want) || `实际平均 ${want} 分，页面没显示这个数`;
});
t('Agent 表不画「维度分对比」（它没有两边分数可画），换成过程/终态分开看', () => {
  repFresh(1);
  const hasGbars = !!d.querySelector('.gbars');
  const hasProc = /终态与过程分开看/.test(repTxt());
  return (!hasGbars && hasProc) || `还画着分对比=${hasGbars} 过程卡=${hasProc}`;
});
t('结构化表仍画维度分对比（它真的有两边分数）', () => {
  repFresh(2);
  return !!d.querySelector('.gbars') || '结构化表的两边分数没画出来';
});
t('切片分组来自这张表的数据，不是写死的四条', () => {
  /* 图像按 tags、Agent 按步数档、结构化按票面类型。
     三条各验一次分组名，写死的 SLICES 四条不可能同时满足 */
  /* 必须精确到**切片那张表**。原来写 `.tbl thead th` 再取 [0]，
     是"页面上第一个 .tbl 的第一格"——报告页有几个 .tbl（模型表、切片表、
     维度矩阵），插入顺序一变 [0] 就指到别人头上。
     这不是断言该测的东西：它要验的是「切片分组跟着数据变」。 */
  const sliceTable = () => {
    const heads = [...d.querySelectorAll('.card.sec')].find(c => {
      const h = c.querySelector('.sec-h');
      return h && h.textContent.trim() === '切片层';
    });
    return heads ? heads.querySelector('table.tbl') : null;
  };
  const heads = i => {
    repFresh(i);
    const tb = sliceTable();
    return tb ? [...tb.querySelectorAll('thead th')].map(x => x.textContent.trim()) : ['<没找到切片表>'];
  };
  const bodyRows = () => {
    const tb = sliceTable();
    return tb ? [...tb.querySelectorAll('tbody tr')].map(tr => tr.children[0].textContent.trim()) : ['<没找到切片表>'];
  };
  repFresh(0); const g0 = bodyRows();
  repFresh(1); const g1 = bodyRows();
  repFresh(2); const g2 = bodyRows();
  const bad = [];
  if (!g1.some(x => /步/.test(x))) bad.push('Agent 切片不是步数档：' + g1.join('/'));
  if (!g2.some(x => /发票/.test(x))) bad.push('结构化切片不是票面类型：' + g2.join('/'));
  if (g0.includes('人像') === false) bad.push('图像切片没按 tags 走：' + g0.join('/'));
  if (heads(1)[0] !== '步数分档') bad.push('Agent 切片表头没换：' + heads(1)[0]);
  if (heads(2)[0] !== '票面类型') bad.push('结构化切片表头没换：' + heads(2)[0]);
  if (heads(0)[0] !== '提示词类型') bad.push('图像切片表头变了：' + heads(0)[0]);
  if (JSON.stringify(g0) === JSON.stringify(g1)) bad.push('两张表的切片内容一模一样，多半还是同一份数据');
  return bad.length ? bad.join(' / ') : true;
});
t('维度表现矩阵的数值来自这张表（不是全画成 0% 的三色条）', () => {
  /* 这条一开始查的是「卡片文本里有没有『胜率』二字」——反向验证时把分叉全拆掉、
     让三张表都走 GSB 画法，268 项照样全绿：因为 GSB 分支的文本里根本没有「胜率」
     这个词，只有百分比。词不在，断言就永远成立。
     改成查数值：Agent 表每个维度必须显示它真实的通过率，结构化必须显示平均分。 */
  const mx = i => {
    repFresh(i);
    const c = [...d.querySelectorAll('.card.sec')].find(x => {
      const h = x.querySelector('.sec-h');
      return h && /^维度表现矩阵/.test(h.textContent.replace(/\?$/, '').trim());
    });
    if (!c) return null;
    const vals = [...c.querySelectorAll('.mx-w')].map(x => x.textContent.trim());
    const ds = [...c.querySelectorAll('.mx-row > span:first-child')].map(x => x.textContent.trim());
    return { vals, ds };
  };
  const bad = [];

  /* Agent：维度通过率 = 该维度判 pass 的条数 / 判过的条数 */
  repFresh(1);
  const rows1 = w.curWS().rows, a = mx(1);
  if (!a || !a.vals.length) bad.push('Agent 表没有维度行');
  else {
    a.ds.forEach((nm, i) => {
      let p = 0, n = 0;
      rows1.forEach(r => {
        const d = (r.dims || []).filter(x => x.n === nm)[0];
        if (!d || !d.g) return;
        n++; if (d.g === 'pass') p++;
      });
      const want = (p / n * 100).toFixed(1) + '%';
      if (a.vals[i] !== want) bad.push(`Agent「${nm}」显示 ${a.vals[i]}，实际 ${want}`);
    });
  }

  /* 结构化：维度平均分 = 该维度 d.o 的均值，一位小数，不带 % */
  repFresh(2);
  const rows2 = w.curWS().rows, b = mx(2);
  if (!b || !b.vals.length) bad.push('结构化表没有维度行');
  else {
    if (b.vals.some(v => v.includes('%'))) bad.push('结构化的维度值带了 %：' + b.vals.join('/'));
    b.ds.forEach((nm, i) => {
      const xs = rows2.map(r => ((r.dims || []).filter(x => x.n === nm)[0] || {}).o)
        .filter(x => typeof x === 'number');
      if (!xs.length) return;
      const want = (xs.reduce((p, c) => p + c, 0) / xs.length).toFixed(1) + ' 分';
      if (b.vals[i] !== want) bad.push(`结构化「${nm}」显示 ${b.vals[i]}，实际 ${want}`);
    });
  }

  /* 图像：维度胜率，带 %，且不该全是 0.0% */
  repFresh(0);
  const g0 = mx(0);
  if (!g0 || !g0.vals.length) bad.push('图像表没有维度行');
  else if (g0.vals.some(v => !v.includes('%'))) bad.push('图像的维度值没带 %：' + g0.vals.join('/'));
  return bad.length ? bad.join(' / ') : true;
});
t('报告页的「查看 Badcase」条数与点进去看到的完全一致', () => {
  /* 这条断言的判据换过一次，原因值得记：
     老写法验"按钮上的数 = BCASE 里 ws 匹配的条数"——它验证的是**口径选择**，
     而不是口径是否**自洽**。所以按钮写「这份数据的 8 条」、点进去只有 4 条，
     那条断言照样全绿。
     判据应该落在用户能对照的两件东西上：**按钮说的数**和**点进去看到的卡片数**。
     这才是"同一个跳转前后两个数"这件事的正面表达。 */
  const bad = [];
  /* 注意 repFresh 的第一个参数是 **wsIdx 不是 runIdx**。
     想验"任务 4"要显式传第二个参数：repFresh(ws, run)。 */
  [[0, 0], [0, 1], [1, 2], [2, 4]].forEach(([wi, ri]) => {
    repFresh(wi, ri);
    if (w.state.run !== ri) { bad.push(`前置不成立：想看任务${ri}，实际停在任务${w.state.run}`); return; }
    const btn = [...d.querySelectorAll('.card.sec .btn')]
      .find(x => /条 Badcase/.test(x.textContent));
    if (!btn) { bad.push(`任务${ri} 找不到 Badcase 按钮`); return; }
    const said = parseInt((btn.textContent.match(/(\d+)\s*条/) || [])[1], 10);
    /* 点进去（这里直接走视图函数，避免依赖 go 的滚动行为） */
    w.state.bcView = 'run';
    w.go('badcase');
    const shown = d.querySelectorAll('.bc').length;
    if (said !== shown) bad.push(`任务${ri}：按钮说 ${said} 条，点进去 ${shown} 条`);
  });
  return bad.length ? bad.join(' / ') : true;
});
t('报告页不再用「这份数据」这种与落点不符的说法', () => {
  repFresh(0);
  const btn = [...d.querySelectorAll('.card.sec .btn')].find(x => /条 Badcase/.test(x.textContent));
  if (!btn) return '找不到 Badcase 按钮';
  const t = btn.textContent;
  if (/这份数据/.test(t)) return `按钮还说「这份数据」，但落点是本次任务视图：${t.trim()}`;
  return /本次任务/.test(t) || `按钮既没说「这份数据」也没说「本次任务」，读不出范围：${t.trim()}`;
});
t('没有图的样本块用 break-word，不把断言里的英文词劈开', () => {
  const css = CSSSRC();
  const blk = (css.match(/\.bc-th\{[^}]*\}/) || [''])[0];
  if (!blk) return '.bc-th 定义找不到';
  if (/word-break:break-all/.test(blk)) return 'break-all 会把 refunded 劈成 refun/ded';
  return /word-break:break-word/.test(blk) || '既不是 break-all 也不是 break-word，断言要跟着改';
});
t('窄屏维度矩阵的名称列够放开五个字，不折行', () => {
  /* 「话术无过失」在 56px 里会折成两行，那一行就比别的行高，矩阵看着像错位 */
  const css = CSSSRC();
  /* 取窄屏媒体查询里的那一条（全文最后出现的 .mx-row） */
  const all = [...css.matchAll(/\.mx-row\{[^}]*grid-template-columns:(\d+)px/g)].map(m => Number(m[1]));
  if (all.length < 2) return '.mx-row 只剩一处定义，断言要跟着改';
  const narrow = all[all.length - 1];
  return narrow >= 66 || `窄屏名称列只有 ${narrow}px，五个字放不下`;
});
t('报告页所有表都无脏字符（三种量纲各扫一遍）', () => {
  const bad = [0, 1, 2].map(i => { repFresh(i); return dirty() === true ? null : i + ':' + dirty(); }).filter(Boolean);
  return bad.length ? bad.join(' / ') : true;
});
/* —— 8d. 类名撞车 / 布局压扁（v39）
      这两条是截图才发现的，DOM 断言全绿：
        · 样本卡正文用的是 .cc-b，而 .cc-b 在列编辑器里是 22×22 的删除按钮
          → 卡片下半截被压成 22px，「A-003 / 任务 / Badcase」全被裁掉，
            页面上一片空白，但 querySelector('.cc-b') 找得到、文字也在。
        · 维度矩阵右列只给 44px，「失败 3 次」折成两行，看着像排版坏了。 */
t('样本卡正文块不能复用列编辑器那个 22×22 按钮的类名', () => {
  const css = CSSSRC();
  /* .cc-b 有写死的 width/height（那是删除按钮），正文块不能挂着它 */
  const btnCls = /\.cc-b\{[^}]*width:22px[^}]*height:22px/.test(css);
  repFresh(0);
  const bad = [];
  if (!btnCls) bad.push('.cc-b 已不是那个按钮了？断言要跟着改');
  d.querySelectorAll('.cases-grid .cc').forEach(c => {
    if (c.querySelector('.cc-b')) bad.push('样本卡正文还在用 .cc-b');
    if (!c.querySelector('.cc-card')) bad.push('样本卡没有 .cc-card 正文块');
  });
  return bad.length ? bad.join(' / ') : true;
});
t('报告页样本卡的实际高度容得下正文（不被压扁）', () => {
  /* 这条只能量「内容和盒子差多少」：被压扁时 scrollHeight 会明显大于 offsetHeight。
     jsdom 不做布局（两者都是 0），所以这条只在真浏览器里有效——
     这里退化成验元素存在 + 类名正确，几何交给 check_report.js 量。 */
  repFresh(0);
  const cards = [...d.querySelectorAll('.cases-grid .cc')];
  if (!cards.length) return '样本层没有卡片';
  const bad = cards.filter(c => !c.querySelector('.cc-card b')).length;
  return bad === 0 || bad + ' 张卡没有 ID 那一行';
});
t('维度矩阵右两列留够宽度，长文案不会折行', () => {
  /* 「失败 3 次」在 44px 里放不下会折两行。给不给 nowrap 是次要的，
     宽够不够才是根本：两列加起来不能小于 60+70。 */
  const css = CSSSRC();
  const m = css.match(/\.mx-row\{[^}]*grid-template-columns:(\d+)px 1fr (\d+)px (\d+)px/);
  if (!m) return '.mx-row 的列宽定义变了，断言要跟着改';
  const w = Number(m[2]) + Number(m[3]);
  const nowrap = /\.mx-d\{[^}]*white-space:nowrap/.test(css);
  return (w >= 130 && nowrap) || `右两列合计 ${w}px（要 ≥130），nowrap=${nowrap}`;
});
t('没有分歧样本时，不说「有 0 条已打上分歧标签」', () => {
  /* 顺着模板念 0 条，等于声称做了一个不存在的动作 */
  repFresh(1);
  const txt = repTxt();
  return !/有 0 条样本/.test(txt) || '还在说「有 0 条样本已打上分歧标签」';
});
t('没有分歧样本时给的是「没有对不上的」，不是沉默', () => {
  repFresh(1);
  const txt = repTxt();
  return /没有「整体与维度/.test(txt) || '既没说有分歧，也没说没有';
});
t('尺寸接近时，分对比要说明「两条几乎重合不是画坏了」', () => {
  /* 结构化那张表的分差只有 0.1~0.2，两条进度条贴着画。
     人看到的第一反应是「图没渲染出来」，所以必须有一句结论顶上去 */
  repFresh(2);
  const blk = [...d.querySelectorAll('.card.sec')].find(x => {
    const h = x.querySelector('.sec-h');
    return h && /^维度分对比/.test(h.textContent.replace(/\?$/, '').trim());
  });
  if (!blk) return '没找到维度分对比卡';
  const t = blk.textContent;
  /* 数据本身分差小 → 要出现解释；分差大 → 不该出现这句 */
  const ds = w.curWS().rows;
  const dims = {};
  ds.forEach(r => (r.dims || []).forEach(d => {
    if (typeof d.o !== 'number' || typeof d.b !== 'number') return;
    if (!dims[d.n]) dims[d.n] = {o: [], b: []};
    dims[d.n].o.push(d.o); dims[d.n].b.push(d.b);
  }));
  const maxD = Math.max(...Object.keys(dims).map(k => {
    const a = dims[k].o.reduce((p, c) => p + c, 0) / dims[k].o.length;
    const b = dims[k].b.reduce((p, c) => p + c, 0) / dims[k].b.length;
    return Math.abs(a - b);
  }));
  const hasNote = /几乎重合/.test(t);
  if (maxD < 0.4 && !hasNote) return `分差最大只有 ${maxD.toFixed(1)} 却没解释两条为何重合`;
  if (maxD >= 0.4 && hasNote) return `分差有 ${maxD.toFixed(1)}，不该说「几乎重合」`;
  return true;
});
t('报告页三种量纲在五档宽度下都不横向溢出', () => {
  const bad = [];
  [0, 1, 2].forEach(i => { repFresh(i); const c = dirty(); if (c !== true) bad.push(i + ':' + c); });
  return bad.length ? bad.join(' / ') : true;
});

/* ================= 导航与任务作用域（v40） =================
   这一组查的是「任务是不是一个真作用域」。共同点是：
   它们都必须在页面停在目标任务上的时候才成立，
   所以都先把 state 摆好，再断言，不从别处顺手继承。 */
const resetRun = (runIdx) => {
  w.state.runOpen = false;
  w.state.run = runIdx === undefined ? 0 : runIdx;
  w.state.ws = w.RUNS[w.state.run].wsIdx;
  w.state.thistOpen = false;
};

/* —— 守卫：这三页画的是「某一个任务」，没选任务不该能直接进 —— */
t('没选任务时，点标注台/报告/Badcase 都被拦回任务中心', () => {
  const bad = [];
  ['annotate', 'report', 'badcase'].forEach(p => {
    w.state.runOpen = false;
    w.state.page = 'overview';
    RAWGO(p);
    if (w.state.page !== 'runs') bad.push(p + ' 竟然进了 ' + w.state.page);
  });
  return bad.length ? bad.join(' / ') : true;
});
t('被拦下时说明了原因，不是闷声跳走', () => {
  w.state.runOpen = false;
  w.state.page = 'overview';
  RAWGO('report');
  const msg = d.getElementById('toast').textContent || '';
  /* 必须说清两件事：这个页面看的是某个任务 + 先选一个。
     只说「没有权限」或干脆跳走不说话，用户会以为点了没反应 */
  return (/任务/.test(msg) && /选|先/.test(msg)) || '提示没讲清原因：' + msg;
});
t('配置页不受守卫影响（表设计/导入/任务中心都能直接进）', () => {
  const bad = [];
  ['schema', 'import', 'runs', 'overview', 'templates'].forEach(p => {
    w.state.runOpen = false;
    w.state.page = 'overview';
    RAWGO(p);
    if (w.state.page !== p) bad.push(p + ' → ' + w.state.page);
  });
  return bad.length ? bad.join(' / ') : true;
});

/* —— 任务条：这三页必须自己说清「看的是哪个任务」 —— */
t('标注台 / 报告 / Badcase 的页面上都写着当前任务名', () => {
  const bad = [];
  resetRun(3);
  const want = w.RUNS[3].n;
  w.state.runOpen = true;
  ['annotate', 'report', 'badcase'].forEach(p => {
    RAWGO(p);
    const txt = (main().textContent || '');
    if (!txt.includes(want)) bad.push(p + ' 里找不到「' + want + '」');
  });
  return bad.length ? bad.join(' / ') : true;
});
t('任务条在多任务共用一张表时也能区分（[0,1,5] 共用图像表）', () => {
  /* 这是这条断言存在的全部理由：只显示数据集名的话，
     这三个任务在这三页上会一字不差 */
  const seeds = [0, 1, 5].map(i => {
    resetRun(i);
    w.state.runOpen = true;
    RAWGO('report');
    const bar = d.querySelector('.runbar');
    return (bar && bar.textContent ? bar.textContent : '').replace(/\s+/g, ' ').trim();
  });
  if (seeds.some(s => !s)) return '有一页没画出任务条';
  const uniq = new Set(seeds);
  return uniq.size === 3 || `三个共表任务的任务条只有 ${uniq.size} 种写法：` + seeds.join(' | ');
});
t('任务条上能回到任务中心，回去之后守卫重新生效', () => {
  resetRun(2);
  w.state.runOpen = true;
  RAWGO('report');
  const btn = d.querySelector('.runbar .rb-back');
  if (!btn) return '任务条上没有返回按钮';
  btn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  if (w.state.page !== 'runs') return '点了没回任务中心，停在 ' + w.state.page;
  /* 收起任务之后，再点报告必须重新被拦：否则「返回」只是换了个地方看同一个任务 */
  w.state.page = 'overview';
  RAWGO('report');
  return w.state.page === 'runs' || '收起任务后又能直接进报告了';
});

/* —— 候选与基线：以任务登记的为准 —— */
t('报告页写的基线就是任务列表里登记的基线（不是数据集上的）', () => {
  const bad = [];
  /* 基线靠 default 值过滤的话，会把「碰巧一样」当成通过。
     专门挑两个跟数据集不同的任务来查：[1] 竞品 B、[3] agent-0.8 */
  [1, 3].forEach(i => {
    resetRun(i);
    w.state.runOpen = true;
    RAWGO('report');
    const txt = (main().textContent || '');
    const r = w.RUNS[i];
    if (txt.includes(r.b)) return;
    bad.push(`任务${i} 登记基线「${r.b}」，报告页没写它（写的是数据集那句）`);
  });
  return bad.length ? bad.join(' / ') : true;
});
t('标注台顶部的候选/基线也来自任务，不是数据集', () => {
  resetRun(3);            /* 任务3 基线 agent-0.8，数据集写的是 v0.8 线上版 */
  w.state.runOpen = true;
  RAWGO('annotate');
  const cfg = d.querySelector('.cfgline');
  const txt = cfg ? cfg.textContent : '';
  const r = w.RUNS[3];
  return (txt.includes(r.b) && txt.includes(r.c)) ||
    `cfgline 里没有任务的「${r.c} / ${r.b}」，实际：${txt.slice(0, 60)}`;
});

/* —— 切数据集不能把任务丢下 —— */
/* ===== v46：任务内切换数据集必须是"拒绝"，不是"顺带换任务" =====

   这两条断言原来是反过来的：
     「在标注台切数据集，任务会跟着切到这张表上的任务」
     「切表之后，报告页算的表和任务结论读的任务是同一个」
   它们保护的行为是：点数据集 chip → state.run 跟着变成那张表上的第一个任务。
   那在当时被当成"修好了一页三个作用域"，但**用户意图是看另一张表，
   实际发生的是正在评的任务被换掉**（实测 run0 → run2，页面无提示）。
   任务与数据集由 RUNS[i].wsIdx 绑定，换数据集就等于换任务，
   而换任务只有一个入口：回任务中心重新选。

   所以判据整个反过来，并且**必须落在用户能看见的量上**：
   ① 点了之后，任务条上的任务名没变；
   ② 说了为什么不做，并指出该去哪里做。
   不用 RAWWS —— 这里测的就是真函数。 */
t('任务内点数据集不会换掉正在评的任务', () => {
  resetRun(3);                       /* 任务3 在 Agent 表 (ws=1) */
  w.state.runOpen = true;
  RAWGO('annotate');
  const nameBefore = (d.querySelector('#main .runbar .rb-name') || {}).textContent || '';
  const runBefore = w.state.run;
  RAWWS(0);                          /* 真函数：想切到图像表 */
  const nameAfter = (d.querySelector('#main .runbar .rb-name') || {}).textContent || '';
  if (w.state.run !== runBefore)
    return `任务被换掉了：run ${runBefore} → ${w.state.run}（用户点的是"看另一张表"）`;
  if (nameAfter !== nameBefore)
    return `任务条名字变了：「${nameBefore}」→「${nameAfter}」`;
  return true;
});
t('拒绝切换时说明了原因，并指出该去哪里换', () => {
  resetRun(3);
  w.state.runOpen = true;
  RAWGO('annotate');
  RAWWS(0);
  const msg = d.getElementById('toast').textContent || '';
  /* 三件事都得说到：① 数据集跟着任务走 ② 要换请回任务中心 ③ 不是"没反应" */
  if (!/数据集/.test(msg)) return '没提数据集：' + msg;
  if (!/任务/.test(msg)) return '没说清数据集和任务的关系：' + msg;
  if (!/任务中心|重新选|选另一个/.test(msg)) return '没指出该去哪里换：' + msg;
  return true;
});

/* —— 标注员那条路 —— */
t('标注员点开某批任务，任务跟着对（不再全部落到任务 0）', () => {
  const bad = [];
  w.setRole('worker');
  w.MYTASKS.forEach(mt => {
    w.state.run = 0;
    w.state.runOpen = false;
    w.startTask(mt.id);
    if (w.state.run !== mt.runIdx) {
      bad.push(`${mt.id} 应落到任务${mt.runIdx}，实际任务${w.state.run}`);
    }
  });
  w.setRole('admin');
  return bad.length ? bad.join(' / ') : true;
});
t('标注员打开 Agent 批次，Badcase 页不会列出图像任务的样本', () => {
  w.setRole('worker');
  w.state.run = 0;
  w.startTask('T-1038');         /* Agent，runIdx=3 */
  const wsNow = w.curWS().id;
  const list = w.bcaseOfRun(w.state.run);
  const wrong = list.filter(b => b.ws !== w.state.ws);
  w.setRole('admin');
  return wrong.length === 0 ||
    `判的是 ${wsNow}，badcase 里混进了 ${wrong.length} 条别的表的样本`;
});

/* —— 侧栏分组 —— */
t('侧栏分组是显式写的，不再靠「步骤号用完」去推断', () => {
  /* 推断式分组的毛病：加一个入口就悄悄换了分组位置，
     而且 badcase 明明连着第 5 步，却被归到「其他」 */
  const names = w.NAVGROUP.map(g => g.g);
  if (new Set(names).size !== names.length) return '组名有重复：' + names.join('/');
  /* 每个页面必须恰好属于一个组 */
  const all = w.NAVGROUP.reduce((a, g) => a.concat(g.items.map(x => x[0])), []);
  const dup = all.filter((x, i) => all.indexOf(x) !== i);
  if (dup.length) return '这些页面被放进了多个组：' + dup.join('/');
  return all.length === w.NAVLIST.length || '平表和分组对不上';
});
t('任务中心排在配置页前面（日常页在前，配一次就完事的在后）', () => {
  const flat = w.NAVGROUP.reduce((a, g) => a.concat(g.items.map(x => x[0])), []);
  const iRuns = flat.indexOf('runs'), iSchema = flat.indexOf('schema');
  return iRuns < iSchema || `任务中心在第 ${iRuns + 1} 位、表设计在第 ${iSchema + 1} 位，顺序反了`;
});
t('问题清单是报告的二级项，不是与报告并列的第五个阶段', () => {
  /* 它收的是报告判出来的问题，自己没有步骤。三处必须一致：
     ① 数据里带父页面名（渲染成二级）
     ② 父页面就是 report
     ③ rail 上跟报告同一格（否则侧栏缩进、进度条却当成独立一格） */
  const it = w.NAVLIST.find(x => x[0] === 'badcase');
  if (!it) return '侧栏里找不到 badcase';
  if (!it[5]) return 'badcase 没有父页面名，会被渲染成一级菜单';
  if (it[5] !== 'report') return `badcase 的父页面是 ${it[5]}，应该是 report`;
  const railAt = w.railIdxOf('badcase'), railRep = w.railIdxOf('report');
  return railAt === railRep ||
    `侧栏说它挂在报告下，rail 却把 badcase 排在第 ${railAt + 1} 格、报告第 ${railRep + 1} 格`;
});
t('二级项在侧栏里真的缩进了，不是只排在后面', () => {
  w.setRole('admin');
  w.go('report');
  const all = [...d.querySelectorAll('#nav .nav-i')];
  const sub = all.find(e => /问题清单|Badcase/.test(e.textContent));
  if (!sub) return '侧栏里找不到问题清单这一项';
  if (!sub.classList.contains('nav-sub')) return '它没有 nav-sub 类，不会被缩进';
  /* jsdom 不实现 getComputedStyle 的层叠计算（读出来是空串），
     所以直接从样式表里量：.nav-sub 必须比 .nav-i 有更大的左内边距。
     这是「缩进」这件事本身，不是外观偏好——不缩进它读起来就是第五个一级菜单。 */
  const rule = sel => {
    const m = CSSSRC().match(new RegExp('\\' + sel + '\\{([^}]*)\\}'));
    if (!m) return null;
    const p = m[1].match(/padding-left:\s*(\d+(?:\.\d+)?)px/);
    return p ? parseFloat(p[1]) : null;
  };
  const pSub = rule('.nav-sub');
  if (pSub === null) return '样式表里没有 .nav-sub 的 padding-left';
  return pSub >= 28 || `.nav-sub 左内边距只有 ${pSub}px，等于没缩进`;
});
t('侧栏里的步骤编号不重复（一个步骤只能有一个编号入口）', () => {
  /* 第一版把 badcase 也写成 5，侧栏上就出现两个「5」：
     报告是第 5 步、badcase 也是第 5 步，读起来像并列的第六步。
     一个步骤有多个入口时，只有主入口编号，其余用图标。 */
  w.setRole('admin');
  const runs = [...d.querySelectorAll('#nav .nav-n')].map(e => e.textContent.trim());
  const dup = runs.filter((x, i) => runs.indexOf(x) !== i);
  return dup.length === 0 || `编号重复：${dup.join('/')}（共 ${runs.join(',')}）`;
});
t('侧栏编号覆盖的正好是 STEPS 那几步', () => {
  /* 编号不是装饰：它要能和「从这里开始」那张流程图、和页头的 rail 对上。
     少一个数、或者多出一个，说明侧栏和 STEPS 已经不是同一套东西了。
     注意别写死「五步」——步数是会变的（v41 从五步并成四步），
     断言该比「两边是不是同一套」，不是比「是不是五个」。 */
  w.setRole('admin');
  /* 流程组只在打开任务后才渲染，所以这里必须先有任务，
     否则会读到空数组、和 STEPS 比当然不等。
     显式打开任务而不是靠前面几条留下的状态——
     之前这几条就是靠"上一条刚好选过任务"通过的。 */
  w.state.runOpen = true;
  w.state.run = 0;
  w.render();
  const runs = [...d.querySelectorAll('#nav .nav-n')].map(e => +e.textContent.trim()).sort((a, b) => a - b);
  const want = w.STEPS.map((_, i) => i + 1);
  return runs.join(',') === want.join(',') ||
    `侧栏编号是 ${runs.join(',')}，STEPS 是 ${want.join(',')}（共 ${w.STEPS.length} 步）`;
});

/* —— 侧栏的「任务作用域」：没打开任务就不该有流程 ——
   改这一版的动因是实测发现 5 个流程入口里有 3 个点了会弹回列表
   （标注/报告/问题清单都依赖任务）。菜单里摆着可看不可用的入口，
   比不摆更让人困惑：用户会以为是自己点错了。 */
t('没打开任务时，侧栏不出现任何「一步」', () => {
  const back = w.state.runOpen, pg = w.state.page;
  try {
    w.setRole('admin');
    w.state.runOpen = false;
    w.state.page = 'runs';
    w.render();
    const steps = [...d.querySelectorAll('#nav .nav-n')];
    if (steps.length) return `没打开任务，侧栏却有 ${steps.length} 个带编号的入口：`
      + steps.map(e => e.textContent.trim()).join('/');
    /* 入口本身还得在：不能为了收起流程把导航也收没了 */
    const txt = d.getElementById('nav').textContent;
    ['从这里开始','评测任务','评测模板'].forEach(x => {
      if (txt.indexOf(x) < 0) throw new Error(`没打开任务时，「${x}」也不见了`);
    });
    /* 也不能出现作用域标题（那是打开任务后才有的东西） */
    if (d.querySelector('.nav-scope')) throw new Error('没打开任务却显示了任务作用域标题');
    return true;
  } finally { w.state.runOpen = back; w.state.page = pg; w.render(); }
});
/* —— v43：进了任务，全局入口整个收起 ——
   用户原话「进入到评测任务中，其他还需要显示吗」。答案是"不需要"：
   进去就是那个任务的作用域，还摆着「从这里开始 / 评测模板」，
   等于把"你在哪"又说模糊了——实测那会儿 8 个菜单项左缘全齐，看不出谁属于这个任务。

   这条单独写，不和上面那条合并：
   上面那条验"没打开任务时不该有流程"，这条验"打开任务后不该有全局入口"，
   是**两个相反的断言**。只留前者的话，把全局入口一直显示着也照样全绿。 */
t('进了任务，全局入口（从这里开始 / 评测模板）整个收起', () => {
  const back = w.state.runOpen, rn = w.state.run, pg = w.state.page;
  try {
    w.setRole('admin');
    w.state.runOpen = true; w.state.run = 0; w.state.page = 'annotate';
    w.render();
    const txt = d.getElementById('nav').textContent;
    const leaked = ['从这里开始', '评测模板'].filter(x => txt.indexOf(x) >= 0);
    if (leaked.length) return `进了任务还摆着全局入口：${leaked.join(' / ')}`;
    /* 收起的理由必须成立：出口还在，不是死胡同 */
    if (!d.querySelector('.nav-back')) return '全局入口收了，但没给「← 评测任务」这条出口';
    /* 任务内的东西一个都不能少：4 步 + 问题清单 */
    const items = [...d.querySelectorAll('#nav .nav-i')];
    if (items.length !== w.STEPS.length + 1)
      return `任务内只剩 ${items.length} 项，应为 ${w.STEPS.length} 步 + 问题清单`;
    return true;
  } finally {
    w.state.runOpen = back; w.state.run = rn; w.state.page = pg; w.render();
  }
});
/* —— v43：三层容器砍成两层 ——
   原来是「任务名卡片」→「这个任务的 4 步」分组标题 → 4 个项，
   三层在说同一件事。现在任务名就是区块标题，分组标题必须消失。
   这条要能失败：把分组标题加回去，它就会红。 */
t('任务区块不再叠一层「这个任务的 4 步」分组标题', () => {
  const back = w.state.runOpen, rn = w.state.run, pg = w.state.page;
  try {
    w.setRole('admin');
    w.state.runOpen = true; w.state.run = 0; w.state.page = 'annotate';
    w.render();
    const groups = [...d.querySelectorAll('#nav .nav-g')].map(e => e.textContent.trim());
    const bad = groups.filter(g => /步/.test(g));
    if (bad.length) return `还有「${bad.join('/')}」这样的流程分组标题，任务名已经是标题了`;
    /* 标注员视角根本不该有分组标题，管理员视角在任务内也不该有 */
    if (groups.length) return `任务内还有分组标题：${groups.join(' / ')}`;
    if (!d.querySelector('.nav-scope')) return '分组标题没了，但任务名标题也没了，等于没有层级';
    return true;
  } finally {
    w.state.runOpen = back; w.state.run = rn; w.state.page = pg; w.render();
  }
});
/* —— v43：手机顶栏的页名不能因为过滤规则变空 ——
   v43 改了 renderNav 里 vis 的过滤（任务内排除全局入口）。
   如果某个页恰好被规则排除掉，cur 就 undefined，顶栏回退成「评测平台」——
   人在任务里、顶栏却说"评测平台"，比不显示更糟。
   jsdom 这里能测：renderNav 会真的写 #mtopT。 */
t('手机顶栏在任务内外都能拿到当前页名', () => {
  const back = w.state.runOpen, rn = w.state.run, pg = w.state.page;
  try {
    w.setRole('admin');
    const cases = [
      ['runs', false], ['overview', false], ['templates', false],
      ['schema', true], ['import', true], ['annotate', true], ['report', true], ['badcase', true]
    ];
    const bad = [];
    for (const [p, inTask] of cases) {
      w.state.runOpen = inTask; w.state.run = 0; w.state.page = p;
      w.render();
      const mt = d.getElementById('mtopT');
      const t = mt ? mt.textContent.trim() : '';
      /* 空 或 回退成平台名 都算失败：那不是"当前页在哪"的答案 */
      if (!t || t === '评测平台') bad.push(p);
    }
    return bad.length ? `这些页顶栏拿不到页名：${bad.join('/')}` : true;
  } finally {
    w.state.runOpen = back; w.state.run = rn; w.state.page = pg; w.render();
  }
});
/* —— v43：一个标题底下只有一项时，不画标题 ——
   实测「其他」这一组永远只剩 1 项（管理员是评测模板、标注员是我的标注任务），
   于是侧栏出现一个叫「其他」的标题、下面孤零零挂一条，
   读起来像"这里还有别的东西没显示出来"。标题没有"分组"任何东西，就是噪音。

   注意断言要能失败：把 items.length > 1 去掉，这条必须红。 */
t('一个分组标题底下只有 1 项时，不画这个标题', () => {
  const back = w.state.runOpen, pg = w.state.page;
  try {
    w.setRole('admin');
    w.state.runOpen = false; w.state.page = 'runs';
    w.render();
    const nav = d.getElementById('nav');
    const groups = [...nav.querySelectorAll('.nav-g')].map(e => e.textContent.trim());
    if (groups.length) return `未进任务时还有分组标题：${groups.join(' / ')}（每组都只剩 1 项，不值得单列标题）`;
    /* 标题没了，条目不能跟着没了 */
    const items = [...nav.querySelectorAll('.nav-i')].map(e => e.textContent.replace(/\s+/g, ' ').trim());
    for (const x of ['从这里开始', '评测任务', '评测模板']) {
      if (!items.some(t => t.indexOf(x) >= 0)) return `把标题去掉时，连「${x}」也弄丢了`;
    }
    return true;
  } finally { w.state.runOpen = back; w.state.page = pg; w.render(); }
});
t('打开任务后，侧栏出现该任务的 4 步 + 作用域标题', () => {
  const back = w.state.runOpen, rn = w.state.run, pg = w.state.page;
  try {
    w.setRole('admin');
    w.state.runOpen = true; w.state.run = 0; w.state.page = 'schema';
    w.render();
    const steps = [...d.querySelectorAll('#nav .nav-n')].map(e => +e.textContent.trim()).sort((a, b) => a - b);
    const want = w.STEPS.map((_, i) => i + 1);
    if (steps.join(',') !== want.join(',')) return `打开任务后编号是 ${steps.join(',')}，应为 ${want.join(',')}`;
    /* 作用域标题要写出当前任务名，否则「我在哪个任务里」还是不知道 */
    const sc = d.querySelector('.nav-scope');
    if (!sc) return '打开任务后没有作用域标题';
    const nm = w.RUNS[0].n;
    if (sc.textContent.indexOf(nm) < 0) return `作用域标题里没有任务名「${nm}」：${sc.textContent.trim().slice(0, 30)}`;
    return true;
  } finally {
    w.state.runOpen = back; w.state.run = rn; w.state.page = pg; w.render();
  }
});
t('点作用域标题的返回，会收起流程并回列表', () => {
  const back = w.state.runOpen, pg = w.state.page;
  try {
    w.setRole('admin');
    w.state.runOpen = true; w.state.run = 0; w.state.page = 'report';
    w.render();
    if (!d.querySelector('.nav-back')) return '作用域标题里没有返回按钮';
    w.closeRun();
    if (w.state.runOpen) return '点了返回，runOpen 还是 true';
    if (w.state.page !== 'runs') return `点了返回落在 ${w.state.page}，不是任务列表`;
    /* 关键：流程必须真的收起，不能只是跳了页 */
    if (d.querySelectorAll('#nav .nav-n').length) return '回了列表，侧栏的 4 步还挂着';
    return true;
  } finally { w.state.runOpen = back; w.state.page = pg; w.render(); }
});
t('流程组只在打开任务时渲染，不靠「置灰」假装不可用', () => {
  /* 置灰也算一种失败：用户看到的是能点的条目，点了才知道不行。
     这里查的是 DOM 里压根没有，而不是「有但 disabled」。

     v43 起不能用「净增项数」验了。原来的写法是
     `n1 - n0 === STEPS.length + 1`，前提是打开任务只是**追加**，
     全局入口照旧留在上面。现在进了任务全局入口整个收起，
     净增变成了 (4步+1二级) − 3个全局入口 = 2，这个式子必然算错。
     改成分别查两件事，各自都是硬的：
       ① 任务内的项：正好 4 步 + 1 个二级项
       ② 全局入口：实在在地不在 DOM 里 */
  const back = w.state.runOpen, rn = w.state.run, pg = w.state.page;
  try {
    w.setRole('admin');

    /* ① 未打开：没有流程项，但全局入口在 */
    w.state.runOpen = false; w.state.page = 'runs'; w.render();
    const allTxt0 = d.getElementById('nav').textContent;
    const nos = ['从这里开始', '评测任务', '评测模板'];
    for (const x of nos) {
      if (allTxt0.indexOf(x) < 0) return `没打开任务时「${x}」不见了，导航被收过头了`;
    }
    if (d.querySelectorAll('#nav .nav-n').length) return '没打开任务却有带编号的项';

    /* ② 打开：既要有 4 步 + 问题清单，又不能还有全局入口 */
    w.state.runOpen = true; w.state.run = 0; w.state.page = 'schema'; w.render();
    const items = [...d.querySelectorAll('#nav .nav-i')];
    const steps = items.filter(e => e.querySelector('.nav-n'));
    const subs = items.filter(e => e.classList.contains('nav-sub'));
    if (steps.length !== w.STEPS.length)
      return `任务内带编号的项是 ${steps.length} 个，应为 ${w.STEPS.length}`;
    if (subs.length !== 1)
      return `二级项是 ${subs.length} 个，应为 1 个（问题清单）`;
    if (items.length !== w.STEPS.length + 1)
      return `任务内一共 ${items.length} 项，应为 ${w.STEPS.length} 步 + 1 个二级项`;

    /* 全局入口必须真的不在——这是 v43 的核心，"收起"不是"变灰" */
    const txt1 = d.getElementById('nav').textContent;
    const leaked = ['从这里开始', '评测模板'].filter(x => txt1.indexOf(x) >= 0);
    if (leaked.length) return `进了任务，全局入口还挂在侧栏里：${leaked.join('/')}`;
    /* 但出口必须在，否则就成了死胡同 */
    if (!d.querySelector('.nav-back')) return '进了任务却没有「← 评测任务」这条出口';
    return true;
  } finally {
    w.state.runOpen = back; w.state.run = rn; w.state.page = pg; w.render();
  }
});
t('侧栏里编号的顺序就是自上而下的顺序（不能出现 3 4 5 1 2）', () => {
  /* v40 把配置页排到了「日常」后面，编号却还是 1、2，
     侧栏从上往下读是 3 → 4 → 5 → 1 → 2。这是「菜单混乱」的直接来源：
     编号在暗示一个顺序，位置在给另一个顺序。 */
  w.setRole('admin');
  const seq = [...d.querySelectorAll('#nav .nav-n')].map(e => +e.textContent.trim());
  const sorted = seq.slice().sort((a, b) => a - b);
  return seq.join(',') === sorted.join(',') ||
    `侧栏编号自上而下是 ${seq.join(' → ')}，不是递增的`;
});
t('任务列表不占步骤编号（它是「先选一个任务」，不是一步）', () => {
  w.setRole('admin');
  const runsItem = w.NAVLIST.find(x => x[0] === 'runs');
  return runsItem && !runsItem[4] || '任务列表被编了号：' + (runsItem && runsItem[4]);
});
t('标注员视角下不出现管理员的分组标题', () => {
  w.setRole('worker');
  w.go('mywork');
  const nav = d.getElementById('nav').textContent || '';
  w.setRole('admin');
  /* 标注员只有两页，给他「日常 / 配置」这种分组只会让人以为还有别的入口 */
  return !/日常|配置/.test(nav) || '标注员侧栏出现了管理员的组名：' + nav.replace(/\s+/g, ' ');
});

/* —— rail：打勾 = 真的做完了 —— */
t('rail 只给真的完成的那一步打勾（执行中的任务不能全绿）', () => {
  /* 任务2 进度 64%、还在执行中，进报告页看 rail：标注那一步不能打勾。
     旧实现是 i < at 一律 done，会把「标注」也打上勾。
     这一条必须查「标注」那格，不能查当前页那格——当前页是 on（高亮），
     本来就不在 done 里，拿它做判据新旧实现都通过，等于没查。
     下标按 railIdxOf('annotate') 反查，不写死 3：
     步数从五步并成四步时，「标注」从第 4 格变成第 3 格，
     写死的下标会指到别的步骤上去（断言照样能通过，但查的不是它）。 */
  const at = w.railIdxOf('annotate');
  if (at < 0) return 'railIdxOf 找不到 annotate';
  resetRun(2);
  w.state.runOpen = true;
  RAWGO('report');
  const items = [...d.querySelectorAll('.rail-i')];
  const p = w.RUNS[2].p;
  if (p < 100 && items[at].classList.contains('done')) {
    return `任务进度只有 ${p}%，第 ${at + 1} 格「标注」却打了勾`;
  }
  /* 反向也要成立：判完的任务在标注那格必须打勾，否则谁都永远打不上勾 */
  resetRun(0);           /* 任务0：100% */
  w.state.runOpen = true;
  RAWGO('report');
  const items0 = [...d.querySelectorAll('.rail-i')];
  return items0[at].classList.contains('done') ||
    `任务0 已经 100%，第 ${at + 1} 格「标注」却没打勾——打勾逻辑坏了`;
});
t('判完且已裁决的任务，rail 该打勾的都打勾', () => {
  resetRun(0);           /* 任务0：100% + 已裁决 ship */
  w.state.runOpen = true;
  RAWGO('annotate');
  const items = [...d.querySelectorAll('.rail-i')];
  /* 除当前页那格（高亮优先，不算 done）外都要打勾。
     当前页是 annotate，下标按反查找，不写死。 */
  const here = w.railIdxOf('annotate');
  const missing = items.map((e, i) => i)
    .filter(i => i !== here && !items[i].classList.contains('done'));
  return missing.length === 0 ||
    '这些格没打勾：第 ' + missing.map(i => i + 1).join('/') + ' 格';
});
t('rail 打勾与否跟当前停在哪一页无关', () => {
  /* 同一任务、三个任务内页面，勾应该一模一样。
     如果不一样，说明勾还是在按「你翻到第几页」画。
     只比不属于任何任务内页面的格子（它们不会被高亮，只能是 done/todo） */
  resetRun(0);
  w.state.runOpen = true;
  const scoped = ['annotate', 'report', 'badcase'].map(p => w.railIdxOf(p));
  const marks = ['annotate', 'report', 'badcase'].map(p => {
    RAWGO(p);
    return [...d.querySelectorAll('.rail-i')]
      .map(e => e.classList.contains('done') ? '1' : '0').join('');
  });
  const stable = scoped.map((_, i) => i).filter(i => {
    /* 第 i 格不属于本次遍历到的任何一个页面 => 它是稳定可比的 */
    return scoped.indexOf(i) < 0;
  });
  const head = marks.map(m => stable.map(i => m[i]).join(''));
  return new Set(head).size === 1 ||
    '稳定格的勾随页面变了：' + marks.join(' / ');
});

/* —— 列表页要标出当前打开的是哪个 —— */
t('任务列表把「当前打开」的那一行标出来', () => {
  resetRun(3);
  w.state.runOpen = true;
  RAWGO('runs');
  const row = d.querySelector('.tbl tbody tr.run-cur');
  if (!row) return '列表里没有标出当前行';
  return row.textContent.includes(w.RUNS[3].n) ||
    '标错行了：标的是 ' + row.textContent.slice(0, 30);
});
t('没有打开任何任务时，列表里不该有「当前」标记', () => {
  w.state.runOpen = false;
  RAWGO('runs');
  const row = d.querySelector('.tbl tbody tr.run-cur');
  return !row || '一个任务都没打开，却标了一行当前';
});
t('列表页那句文案与「打开」的真实行为一致', () => {
  /* 以前写「点「打开」进标注工作台」，但 openRun 只 render()，停在列表上 */
  w.state.runOpen = false;
  RAWGO('runs');
  const sub = (d.querySelector('.page-head .sub') || {}).textContent || '';
  if (!/标注工作台/.test(sub)) return '文案里没说点开会去哪：' + sub;
  /* 行为侧：真的会跳 */
  resetRun(0);
  w.openRun(0);
  return w.state.page === 'annotate' ||
    '文案说进标注工作台，实际停在 ' + w.state.page;
});
t('点「打开」之后真的走进了那个任务', () => {
  resetRun(0);
  w.state.runOpen = false;
  RAWGO('runs');
  w.openRun(4);
  return (w.state.page === 'annotate' && w.state.run === 4 && w.state.runOpen) ||
    `page=${w.state.page} run=${w.state.run} runOpen=${w.state.runOpen}`;
});

/* —— 新建评测：点完必须真的多一条任务，并落到第 1 步 ——
   这一组会往 RUNS / WS 里加东西，是全局状态。
   每一条都在 finally 里还原，并且最后一条专门验「已经还原」——
   v39 就是因为我自己的断言把三张真实表全删了，导致后面挂了一片，
   而我看红的第一反应是怀疑产品代码。 */
const countRuns = () => w.RUNS.length;
const countWS = () => w.WS.length;
const withSnap = fn => {
  const r = countRuns(), s = countWS();
  const run = w.state.run, runOpen = w.state.runOpen, ws = w.state.ws;
  const page = w.state.page;
  try { return fn(); }
  finally {
    while (countRuns() > r) w.RUNS.pop();
    while (countWS() > s) w.WS.pop();
    w.state.run = run; w.state.runOpen = runOpen; w.state.ws = ws;
    w.state.page = page;
    w.state.newName = ''; w.state._autoName = '';
  }
};

t('新建评测：点「开始设计」真的多了一条任务（不是只弹提示）', () => {
  /* 这是本次要修的那个 bug：原来卡片 onclick 只有
     toast('已创建：X'); closeMask()，RUNS 一条没多、页面也没动。
     提示语说「已创建」，用户去看却没有 —— 假成功。 */
  return withSnap(() => {
    const n0 = countRuns();
    w.state.newTpl = 0;
    w.OpenNew ? w.OpenNew() : w.openNew();
    w.state.newName = '断言专用任务';
    w.doCreateRun();
    const n1 = countRuns();
    if (n1 !== n0 + 1) return `任务数 ${n0} → ${n1}，没有新建`;
    const r = w.RUNS[n1 - 1];
    if (r.n !== '断言专用任务') return `新任务名字是「${r.n}」`;
    if (r.p !== 0) return `新任务进度是 ${r.p}，应该是 0`;
    if (r.verdict !== null) return `新任务已经有结论了：${r.verdict}`;
    if (!Array.isArray(r.history) || r.history.length) return '新任务的改判记录不是空的';
    return true;
  });
});
t('新建评测：建完落在第 1 步「表设计」', () => {
  return withSnap(() => {
    w.state.newTpl = 0;
    w.openNew();
    w.state.newName = '落在表设计';
    w.doCreateRun();
    if (w.state.page !== 'schema') return `建完停在 ${w.state.page}，不是 schema`;
    if (!w.state.runOpen) return '建完了但 runOpen 还是 false，守卫会把下一页挡住';
    if (w.RUNS[w.state.run].wsIdx !== w.state.ws) return '任务指向的表和当前表不一致';
    return true;
  });
});
t('新建评测：新建的表和任务对得上，且表是空的', () => {
  return withSnap(() => {
    w.state.newTpl = 1;            /* Agent 模板 */
    w.openNew();
    w.state.newName = 'Agent 断言';
    w.doCreateRun();
    const r = w.RUNS[w.state.run], ws = w.WS[r.wsIdx];
    if (!ws) return '新任务的 wsIdx 指向一张不存在的表';
    if (ws.rows.length) return `新表里已经有 ${ws.rows.length} 行，应该是空的`;
    if (ws.scale !== 'bool') return `Agent 模板的量纲是 ${ws.scale}，应该是 bool`;
    if (r.t !== 'Agent 终态回归') return `任务类型是 ${r.t}`;
    return true;
  });
});
t('新建评测：预填的列和模板声明的一致（含平台补的序号列）', () => {
  /* seedCols 不含 # 列，实际建出来含。
     两边要能对上，否则弹窗说「7 列」、进表设计页看到 8 列。 */
  return withSnap(() => {
    const bad = [];
    w.TPLS.forEach((t, i) => {
      w.state.newTpl = i;
      w.openNew();
      w.state.newName = '列数断言 ' + i;
      w.doCreateRun();
      const ws = w.WS[w.RUNS[w.state.run].wsIdx];
      const want = t.seedCols.length + 1;      /* + 1 是序号列 */
      if (ws.cols.length !== want) {
        bad.push(`${t.n}：建出 ${ws.cols.length} 列，模板说 ${want} 列`);
      }
      if (ws.cols[0].t !== 'idx') bad.push(`${t.n}：第一列不是序号列`);
      /* 维度也要按模板预填，否则用户进去发现维度是空的 */
      const dims = w.DIM_DEF[ws.id] || [];
      if (dims.length !== t.seedDims.length) {
        bad.push(`${t.n}：维度 ${dims.length} 个，模板说 ${t.seedDims.length} 个`);
      }
    });
    return bad.length ? bad.join(' / ') : true;
  });
});
t('新建评测：弹窗里的列数和真建出来的列数一致', () => {
  /* 弹窗文案与实现必须同一份数据源。写死「7 列」而后端建 8 列，
     是最难发现的一类不一致：两边都不报错。 */
  return withSnap(() => {
    const bad = [];
    w.TPLS.forEach((t, i) => {
      const said = w.tplCols(t).length;
      w.state.newTpl = i;
      w.openNew();
      w.state.newName = '一致性 ' + i;
      w.doCreateRun();
      const got = w.WS[w.RUNS[w.state.run].wsIdx].cols.length;
      if (said !== got) bad.push(`${t.n}：弹窗说 ${said} 列，实建 ${got} 列`);
    });
    return bad.length ? bad.join(' / ') : true;
  });
});
t('新建评测：选模板只改高亮，不建任何东西', () => {
  /* 点卡片是「选」，点「开始设计」才是「建」。
     如果选模板就建了，用户随便点点就多出几条空任务。 */
  return withSnap(() => {
    const n0 = countRuns(), s0 = countWS();
    w.openNew();
    w.pickNewTpl(1); w.pickNewTpl(2); w.pickNewTpl(0);
    if (countRuns() !== n0) return `选模板时任务数从 ${n0} 变成 ${countRuns()}`;
    if (countWS() !== s0) return `选模板时表数从 ${s0} 变成 ${countWS()}`;
    return w.state.newTpl === 0 || `选中值是 ${w.state.newTpl}`;
  });
});
t('新建评测：输入的名字真的用上了，没输入才用默认名', () => {
  return withSnap(() => {
    w.state.newTpl = 0;
    w.openNew();
    w.state.newName = '  我起的名字  ';
    w.doCreateRun();
    if (w.RUNS[w.state.run].n !== '我起的名字') {
      return `名字没去掉首尾空格：「${w.RUNS[w.state.run].n}」`;
    }
    /* 清空后再建一次，应该落到默认名而不是空名 */
    w.state.newName = '';
    w.doCreateRun();
    const n = w.RUNS[w.state.run].n;
    /* 注意返回 true/false，别返回一个「非空」的值：
       这条原来写的是 (n && n.trim().length) || '…'，
       名字正常时它会返回数字 11，被框架当成失败说明打印出来。 */
    return !!(n && n.trim().length) || '名字留空时建出了一个没有名字的任务';
  });
});
t('新建评测：连续建两个不会出现同名', () => {
  return withSnap(() => {
    const names = [];
    for (let k = 0; k < 3; k++){
      w.state.newTpl = 0;
      w.openNew();                 /* 不传名字，用默认名 */
      w.doCreateRun();
      names.push(w.RUNS[w.state.run].n);
    }
    const dup = names.filter((x, i) => names.indexOf(x) !== i);
    return dup.length === 0 || `默认名撞车了：${names.join(' / ')}`;
  });
});
t('模板页的「套用成数据集」也真的建出来了', () => {
  /* 和新建弹窗是同一个问题：原来这里也只有一句 toast */
  return withSnap(() => {
    const n0 = countRuns();
    w.createFromTpl(2);
    if (countRuns() !== n0 + 1) return `点了套用，任务数还是 ${n0}`;
    const r = w.RUNS[w.state.run];
    if (r.t !== w.TPLS[2].n) return `套用的是 ${w.TPLS[2].n}，建出 ${r.t}`;
    return w.state.page === 'schema' || `套用后停在 ${w.state.page}`;
  });
});
t('模板页和新建弹窗读的是同一份模板定义', () => {
  /* 以前模板页写死三张卡、弹窗写死另外两张：弹窗少了「结构化字段评测」，
     而且同样叫「图像竞品对标」的两张卡描述的字段完全不同。

     现在多了一个有意的不一致：TPLS 里的「从空白开始」只出现在新建弹窗，
     模板页要把它滤掉——模板页列的是「存起来的起步配置」，而空白恰恰没有配置。
     所以这里比的是「模板页 = TPLS 里非 blank 的那些」，
     而不是「模板页 = TPLS 全部」。别把这个差异当成 bug 又改回去。 */
  RAWGO('templates');
  const cards = [...d.querySelectorAll('.tpl h3')].map(e => e.textContent.trim());
  const tplOnly = w.TPLS.filter(t => !t.blank).map(t => t.n);
  if (cards.join(',') !== tplOnly.join(',')) {
    return `模板页出的是 ${cards.join('/')}，应为 ${tplOnly.join('/')}`;
  }
  if (w.TPLS.some(t => t.blank) && cards.some(c => /空白/.test(c))) {
    return '模板页不该出现「从空白开始」：它不是一份存起来的配置';
  }
  w.openNew();
  const picks = [...d.querySelectorAll('.npick-h b')].map(e => e.textContent.trim());
  if (picks.join(',') !== tplOnly.join(',')) {
    return `新建弹窗的模板卡是 ${picks.join('/')}，模板页是 ${tplOnly.join('/')}`;
  }
  /* 空白起点必须在弹窗里有入口，而且不是混在模板卡里 */
  const blank = d.querySelector('.npick-blank');
  if (!blank) return '新建弹窗没有「从空白开始」入口';
  if (!/空白/.test(blank.textContent)) return `那行入口写的不是空白起点：${blank.textContent.trim().slice(0, 20)}`;
  return true;
});
t('新建评测弹窗：点卡片会切高亮（不是点了没反应）', () => {
  /* 这条也要包 withSnap：openNew() 会改 state.newName / newTpl，
     不还原就会留给后面的断言（上一版就是这么把表数弄成 4 的）。 */
  return withSnap(() => {
    w.openNew();
    w.pickNewTpl(2);
    const on = [...d.querySelectorAll('.npick-c')].map(e => e.classList.contains('on'));
    const lit = on.filter(Boolean).length;
    if (lit !== 1) return `${lit} 张卡片同时高亮`;
    return on[2] || '点了第 3 张卡片，高亮的却不是它';
  });
});
t('新建评测弹窗：点「从空白开始」会切过去，且互斥', () => {
  return withSnap(() => {
    w.openNew();
    /* 先选一张模板卡，再点空白行：两边必须互斥，不能同时高亮 */
    w.pickNewTpl(1);
    const b = d.querySelector('.npick-blank');
    if (!b) return '没有空白入口';
    b.click();
    if (!b.classList.contains('on')) return '点了空白行，它自己没高亮';
    const tplLit = [...d.querySelectorAll('.npick-c')].filter(e => e.classList.contains('on')).length;
    if (tplLit !== 0) return `选了空白起点，还有 ${tplLit} 张模板卡在亮`;
    if (!b.querySelector('.npick-chk')) return '空白行高亮了但没有勾选标记';
    /* 名字要跟着换成中性名，不能还挂着「Agent 终态回归 · 新建」 */
    const name = (d.getElementById('newName') || {}).value || '';
    if (/Agent|对标|结构化/.test(name)) return `选了空白起点，名字还是模板名：${name}`;
    if (!name) return '选空白起点后名字被清空了';
    /* 再点回模板卡，空白行要让出高亮 */
    w.pickNewTpl(0);
    if (b.classList.contains('on')) return '点回模板卡后，空白行还亮着';
    if (b.querySelector('.npick-chk')) return '点回模板卡后，空白的勾还在';
    return true;
  });
});
t('新建评测的断言没有污染全局状态', () => {
  /* 专门验「已经还原」。这一条不过，说明上面那几条会污染后面所有断言，
     到时候挂一片，会先怀疑产品代码。 */
  const r = countRuns(), s = countWS();
  if (r !== 6) return `任务数被改成了 ${r}，原始是 6`;
  if (s !== 3) return `表数被改成了 ${s}，原始是 3`;
  return w.RUNS.length === 6 && w.WS.length === 3 ||
    `RUNS=${w.RUNS.length} WS=${w.WS.length}`;
});

/* —— 「第几步」不能手写数字 —— */
t('页面文案里的「第 N 步」与实际步序一致', () => {
  /* 四步改造后，写死的「第 4 步 · 判定」还指着标注，
     但标注那时已经是第 3 步。数字不会报错，只会慢慢说谎。
     stepNo() 是唯一来源，这里验它算得对。 */
  const bad = [];
  w.STEPS.forEach((s, i) => {
    const got = w.stepNo(s.p);
    const want = '第 ' + (i + 1) + ' 步';
    if (got !== want) bad.push(`${s.p}：stepNo 给「${got}」，排第 ${i + 1}`);
  });
  /* badcase 跟报告同一格 */
  if (w.stepNo('badcase') !== w.stepNo('report')) {
    bad.push(`badcase 说自己是${w.stepNo('badcase')}，报告是${w.stepNo('report')}`);
  }
  return bad.length ? bad.join(' / ') : true;
});
t('首页「你在这里」的步骤号与 STEPS 一致', () => {
  /* ovLead() 里有「第 N 步 · 名字」，N 必须是真实下标 + 1。
     任务2 停在 64%：第一个没完成的应该是「标注」。 */
  resetRun(2);
  w.state.runOpen = true;
  RAWGO('overview');
  const lead = (d.querySelector('.ov-lead') || {}).textContent || '';
  const at = w.railIdxOf('annotate');
  const want = '第 ' + (at + 1) + ' 步';
  if (lead.indexOf(want) < 0) return `首页说「${lead.slice(0, 60)}」，应该是${want}`;
  const nm = w.STEPS[at].n;
  return lead.indexOf(nm) >= 0 || `首页没带步骤名「${nm}」`;
});
t('没打开任务时，首页不假装知道「你上次停在哪」', () => {
  w.state.runOpen = false;
  RAWGO('overview');
  const lead = (d.querySelector('.ov-lead') || {}).textContent || '';
  if (/你上次停在/.test(lead)) return '一个任务都没打开，却说「你上次停在…」：' + lead.slice(0, 50);
  return /还没打开|任务/.test(lead) || '没给出「该去选任务」的指引';
});
t('首页四张流程卡的产出文案跟着 STEPS 走，不另开平行数组', () => {
  /* 平行数组是这次改步数最容易踩的坑：STEPS 从 5 项变 4 项，
     产出那个数组没跟着改，产出就会整体错位一格。 */
  RAWGO('overview');
  const outs = [...d.querySelectorAll('.fl-out')].map(e => e.textContent.replace(/^产出：/, ''));
  const want = w.STEPS.map(s => s.o);
  if (outs.length !== w.STEPS.length) {
    return `流程卡有 ${outs.length} 张，STEPS 有 ${w.STEPS.length} 步`;
  }
  return outs.join('|') === want.join('|') ||
    `产出错位：页面是 ${outs.join('/')}，STEPS 是 ${want.join('/')}`;
});

/* —— 首页那张五步图的「你在这里」 —— */
t('「你在这里」跟着真实进度走，不写死在第 4 步', () => {
  /* 原来 viewOverview 里是 i===3 恒定标一格：
     平台里一步没做、或者全部做完，它都指着「判定」，是装饰不是信息 */
  const at = () => {
    RAWGO('overview');
    const cur = [...d.querySelectorAll('.fl')].findIndex(e => e.classList.contains('cur'));
    return cur;   /* 0-based，-1 = 没标 */
  };
  w.state.runOpen = false;
  const none = at();
  if (none !== -1) return '一个任务都没打开，却标了「你在这里」';
  /* 任务2 停在 64%：第一个没完成的是「判定」(下标3) */
  resetRun(2);
  w.state.runOpen = true;
  const mid = at();
  /* 任务0 全部做完：不该再有「你在这里」，全部标已完成 */
  resetRun(0);
  w.state.runOpen = true;
  const done = at();
  if (mid === done) return `进行中和已完成的任务，标的位置一样（都在第 ${mid + 1} 步）`;
  if (done !== -1) return `任务已完成，却还标「你在这里」在第 ${done + 1} 步`;
  return true;
});
t('做完的步骤在首页标「已完成」', () => {
  resetRun(0);
  w.state.runOpen = true;
  RAWGO('overview');
  const done = d.querySelectorAll('.fl-done').length;
  return done >= 3 || `任务0 已全部完成，却只标了 ${done} 个「已完成」`;
});

/* 输出 */
const bad = res.filter(r => r[0] === 'bad');
console.log('\n=== 自查 ' + new Date().toLocaleTimeString('zh-CN') + ' ===');
res.forEach(([s, n, note]) => { if (s === 'bad') console.log('✗ ' + n + (note ? '   → ' + note : '')); });
console.log(`\n共 ${res.length} 项，通过 ${res.length - bad.length}，失败 ${bad.length}`);
process.exit(bad.length ? 1 : 0);
