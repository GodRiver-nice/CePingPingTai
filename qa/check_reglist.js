/* 回归集明细页（reglist）的结构与行为断言（jsdom）
   node .qa/check_reglist.js

   为什么单独一个脚本：这些断言都需要**人为造规模**。
   Demo 数据每个任务只有 3~18 行，分页（50/页）永远触发不了，
   批量移出也测不出"移完页码越界"这类问题。
   —— 上一轮教训：「数据天生不撞车就测不出键里包含什么」。
   这里同理：不造出 120 条，就跟没测分页一样。 */
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');
const FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..', '评测平台Demo.html');

let fails = 0;
const t = (name, fn) => {
  let r;
  try { r = fn(); } catch (e) { r = '抛错：' + (e && e.message); }
  if (r === true) console.log('✓ ' + name);
  else { fails++; console.log('✗ ' + name + '  → ' + r); }
};

const html = fs.readFileSync(FILE, 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window;
const d = w.document;
w.scrollTo = () => {};
w.HTMLElement.prototype.scrollIntoView = function(){};

setTimeout(main, 500);

function main() {
  /* ================= 造规模 =================
     把某个任务指向的表扩到 n 行判差。Demo 里每个任务只有 3~18 行，
     分页（50/页）永远触发不了 —— 不造出 120 条，跟没测分页一样。

     两个易错点（第一版都踩了）：
     ① **先取模板再清空**。第一版写 `ws.rows = []` 之后才读 `ws.rows[0].dims`，
        读到的永远是 undefined，造出来的行没有 dims → 维度下拉只有「维度没细分」。
     ② **判差要同时满足两处**：
        - `rowVerdict` 走 `aggOf` 加权（35/25/20/10/10，要 >=80 权重判 bad 才低于 0.35），
          直接改 dims 很难算准 → 干脆写 `state.verdict`（人工判定优先级最高）；
        - `dimFailsOf` 只读 `row.dims` 里的 g==='bad'，与 verdict 无关。
        所以两处都要写，少一处就会出现"进得了列表但差在哪是空的"这种半截数据。 */
  function seed(runIdx, n) {
    const r = w.RUNS[runIdx];
    const wi = (r.wsIdx === undefined ? 0 : r.wsIdx);
    const ws = w.WS[wi];
    /* ① 模板先存下来 */
    const tpl = (ws.rows[0] && ws.rows[0].dims) || [];
    const dimTpl = tpl.map(d => ({ n: d.n, s: d.s, w: d.w, o: d.o, b: d.b }));
    /* 清掉这个任务名下所有旧的 REG 结论，保证每次 seed 后都是干净的 120 条 */
    Object.keys(w.REG).forEach(k => {
      if (String(k).split('|')[0] === String(runIdx)) delete w.REG[k];
    });
    ws.rows = [];
    for (let i = 0; i < n; i++) {
      const id = 'C-' + (100 + i);
      /* 前 3 条所有维度都过 → 「整体不行 · 维度没细分」那一类。
         它们仍然判差（ai + 人工都判差），否则进不了回归集，
         而「维度没细分可单独筛」这条断言正是需要它们在里面。 */
      const dims = dimTpl.map((dd, k) => {
        const bad = i >= 3 && ((k + i) % 2 === 0);
        return { n: dd.n, s: dd.s, w: dd.w, o: dd.o, b: dd.b, g: bad ? 'bad' : 'good' };
      });
      ws.rows.push({
        id, task: '任务描述 ' + id, note: '',
        ai: { v: 'bad', conf: 0.9 },
        dims
      });
      w.state.verdict[w.vk(runIdx, id)] = 'bad';
    }
    /* ③ 光判差还不够：regScopeItems 是按 inReg 过滤的，需要 REG 里有 in 记录。
       造完数据补跑一次 sweep —— 它就是"判差即入集"的补登记入口，
       幂等、不覆盖已移出的，正是这里该用的东西。 */
    w.regSweepAI();
    return n;
  }
  seed(0, 120);

  const open = (scope) => { w.state.runOpen = false; w.openRegList(scope); };
  const rows = () => [...d.querySelectorAll('#main table.reglist tbody tr')];
  const pagerText = () => {
    const p = d.querySelector('.pager');
    return p ? p.textContent.replace(/\s+/g, ' ').trim() : '';
  };

  /* 1. 页面能画出来，且不是兜底的报错分支 */
  t('明细页能画出来（不落到「这一页没画出来」兜底）', () => {
    open('task:0');
    const m = d.querySelector('#main');
    if (/这一页没画出来/.test(m.textContent)) return '页面报错了：' + m.textContent.slice(0, 160);
    return !!d.querySelector('#main table.reglist') || '没有明细表格';
  });

  /* 2. 页头写清这是"谁的明细"——两个入口进来长得一样的话，用户会迷路 */
  t('页头写明当前作用域（任务名 / 场景名）', () => {
    open('task:0');
    const h1 = d.querySelector('#main .page-head h1').textContent.replace(/\s+/g, '');
    const want = w.runName(0).replace(/\s+/g, '');
    return h1.indexOf(want) >= 0 || `页头「${h1}」里没有任务名「${want}」`;
  });

  /* 3. 分页：120 条 / 50 = 3 页，第一页必须是 50 行 */
  t('120 条按 50 一页分成 3 页，第一页正好 50 行', () => {
    open('task:0');
    const n = rows().length;
    if (n !== 50) return `第一页有 ${n} 行，应为 50`;
    if (pagerText().indexOf('第 1/3 页') < 0) return '分页器没写「第 1/3 页」：' + pagerText();
    return true;
  });

  /* 4. 翻页真的换了一批行（不能点了没动，那也是"假成功"） */
  t('点「下一页」看到的是另一批行，不是同一批', () => {
    open('task:0');
    const first = rows().map(tr => tr.querySelector('.rid').textContent);
    w.regSetPage(1);
    const second = rows().map(tr => tr.querySelector('.rid').textContent);
    if (!second.length) return '第二页是空的';
    const overlap = second.filter(x => first.indexOf(x) >= 0);
    return overlap.length === 0 || `两页重叠了 ${overlap.length} 行：${overlap.slice(0, 3)}`;
  });

  /* 5. 最后一页条数正确（120 = 50+50+20） */
  t('最后一页只剩 20 条，不是 50', () => {
    open('task:0');
    w.regSetPage(2);
    const n = rows().length;
    return n === 20 || `最后一页有 ${n} 行，应为 20`;
  });

  /* 6. 翻页后越界的页码要被夹住，不能落在空白页 */
  t('页码给一个超大值会被夹到最后一页（不落在空白页）', () => {
    open('task:0');
    w.regSetPage(999);
    if (!rows().length) return '给了 999，落到空白页';
    return true;
  });

  /* 7. 搜索真的在筛，而且筛的是"看得见的那几列" */
  t('搜索行号能筛到那一条（C-150 → 只剩它）', () => {
    open('task:0');
    w.regSetQ('C-150');
    const ids = rows().map(tr => tr.querySelector('.rid').textContent);
    return (ids.length === 1 && ids[0] === 'C-150')
      || `搜 C-150 得到 ${ids.length} 行：${ids.slice(0, 5)}`;
  });

  /* 8. 搜索提示词也有效（不能只搜行号——用户经常记得的是内容不是编号） */
  t('搜索提示词内容也能筛（不是只能搜行号）', () => {
    open('task:0');
    w.regSetQ('C-105');
    const hitTxt = rows().length;
    w.regSetQ('任务描述');
    const byText = rows().length;
    return byText > 0 || `按提示词搜「任务描述」得到 0 行（行号搜得到 ${hitTxt} 行）`;
  });

  /* 9. 搜不到东西时说的是"被筛掉了"，不是"没有数据"——两者该做的事完全不同 */
  t('搜不到时提示是被筛掉了，不是没数据', () => {
    open('task:0');
    w.regSetQ('zzz-不存在-zzz');
    const txt = d.querySelector('#main').textContent;
    if (rows().length) return '搜不存在的词还有行';
    if (txt.indexOf('没有符合当前筛选') < 0) return '空态文案没说"被筛掉"：' + txt.slice(0, 200);
    return true;
  });

  /* 10. 清筛选按钮真的能把结果恢复回来 */
  t('空态里的「清掉筛选条件」能把列表还原', () => {
    open('task:0');
    w.regSetQ('zzz-不存在-zzz');
    const btn = [...d.querySelectorAll('#main button')]
      .filter(b => b.textContent.indexOf('清掉筛选') >= 0)[0];
    if (!btn) return '空态里没有「清掉筛选条件」按钮';
    btn.click();
    return rows().length > 0 || '点了之后还是空的';
  });

  /* 11. 维度下拉的选项来自真实数据，不是写死的 */
  t('维度下拉的选项来自当前数据（含条数）', () => {
    open('task:0');
    const opts = [...d.querySelectorAll('.reg-dimsel option')].map(o => o.textContent);
    if (opts.length < 2) return '只有' + opts.length + '个选项：' + opts;
    const hasCount = opts.slice(1).every(o => /（\d+）/.test(o));
    return hasCount || '维度选项没带条数：' + opts.join(' | ');
  });

  /* 12. 按维度筛选真的只剩那个维度的条目 */
  t('按某个维度筛选，剩下的行都含这个维度', () => {
    open('task:0');
    const opt = [...d.querySelectorAll('.reg-dimsel option')]
      .filter(o => o.value && o.value !== '__none__')[1];
    if (!opt) return '前提不成立：没有可筛的维度';
    const dimName = opt.value;
    w.regSetDim(dimName);
    const trs = rows();
    if (!trs.length) return '筛「' + dimName + '」得到 0 行';
    const bad = trs.filter(tr => (tr.querySelectorAll('td')[2] || {}).textContent.indexOf(dimName) < 0);
    return !bad.length || `${bad.length} 行不含「${dimName}」`;
  });

  /* 13. 「整体不行 · 维度没细分」是一个独立可筛的类别，不能悄悄丢掉 */
  t('维度没细分的条目能被单独筛出来', () => {
    open('task:0');
    const has = [...d.querySelectorAll('.reg-dimsel option')].some(o => o.value === '__none__');
    if (!has) return '下拉里没有「维度没细分」这一类';
    w.regSetDim('__none__');
    const trs = rows();
    if (!trs.length) return '筛「维度没细分」得到 0 行（但数据里明明有全过的条目）';
    const bad = trs.filter(tr => (tr.querySelectorAll('td')[2] || {}).textContent.indexOf('维度没细分') < 0);
    return !bad.length || `${bad.length} 行不是"维度没细分"`;
  });

  /* 14. 排序：行号按自然序，不是字符串序（C-10 不能排在 C-2 前面） */
  t('行号排序是自然序（C-9 在 C-10 之前，不是之后）', () => {
    /* **必须自己造跨位数的行号**，不能借用上面 seed 的 C-100..C-219。
       那条数据一路三位数，字符串序与自然序**结果完全一样**，
       所以把 natCmp 换成 `<` 字符串比较，这条断言照样绿——
       r16 第 7 条实测 0 项报警，就是这么来的。
       「数据天生不撞车就测不出键里包含什么」，同一个陷阱换了个壳。 */
    const r = w.RUNS[0];
    const wi = (r.wsIdx === undefined ? 0 : r.wsIdx);
    const ws = w.WS[wi];
    const saved = ws.rows;
    const tpl = (saved[0] && saved[0].dims) || [];
    /* 1..12：C-1 / C-2 / … / C-9 / C-10 / C-11 / C-12，跨一位与两位 */
    const ids = [];
    for (let i = 1; i <= 12; i++) ids.push('C-' + i);
    ws.rows = ids.map(id => ({
      id, task: id, note: '',
      ai: { v: 'bad', conf: 0.9 },
      dims: tpl.map(d => ({ n: d.n, s: d.s, w: d.w, o: d.o, b: d.b, g: 'bad' }))
    }));
    ids.forEach(id => { w.state.verdict[w.vk(0, id)] = 'bad'; });
    w.regSweepAI();
    open('task:0');
    w.regSetSort('row');
    const got = rows().map(tr => tr.querySelector('.rid').textContent);
    /* 前提自证：造出来的行号必须真的跨位数，否则这条测不出东西 */
    const lens = [...new Set(ids.map(x => x.length))];
    if (lens.length < 2) return `造的 id 不跨位数（${lens}），这条测不出字符串序与自然序的差别`;
    const clean = () => {
      ws.rows = saved;
      Object.keys(w.REG).forEach(k => { if (String(k).split('|')[0] === '0') delete w.REG[k]; });
      w.regSweepAI();
    };
    const i9 = got.indexOf('C-9'), i10 = got.indexOf('C-10');
    if (i9 < 0 || i10 < 0) { clean(); return `取不到 C-9/C-10：${got.slice(0, 6)}`; }
    /* 字符串序会说 C-10 < C-9（"1" < "9"），自然序必须反过来 */
    const ok = i9 < i10;
    clean();
    return ok || `C-9 排在 C-10 后面（下标 ${i9}/${i10}）——这里是字符串序，不是自然序`;
  });

  /* 15. 点表头排序真的改变了行序（不是只画了个箭头） */
  t('点「差在哪」表头后行序真的变了', () => {
    open('task:0');
    w.regSetSort('row');
    const before = rows().map(tr => tr.querySelector('.rid').textContent).join(',');
    /* 点表头，不是直接调函数——要测的是"那个可点的东西"真的接上了 */
    const th = [...d.querySelectorAll('#main table.reglist thead th')]
      .filter(x => x.textContent.indexOf('差在哪') >= 0)[0];
    if (!th) return '表头里没有「差在哪」';
    th.click();
    const after = rows().map(tr => tr.querySelector('.rid').textContent).join(',');
    if (before === after) return '点了表头，行序没变';
    return w.state.regListSort === 'dim' || 'state.regListSort 没变成 dim';
  });

  /* 16. 排序箭头出现在当前列，且只有一处（三列都画箭头等于没说在按哪个排） */
  t('排序箭头只出现在当前排序列（只有一处）', () => {
    open('task:0');
    w.regSetSort('row');
    const arrows = [...d.querySelectorAll('#main table.reglist thead .sarrow')];
    return arrows.length === 1 || `出现了 ${arrows.length} 个排序箭头`;
  });

  /* 17. 勾选：勾一条，批量条出现且条数是 1 */
  t('勾一条后出现批量操作条，并写明"已选 1 条"', () => {
    open('task:0');
    const ck = d.querySelector('#main table.reglist tbody input[type=checkbox]');
    if (!ck) return '行里没有复选框';
    ck.click();
    const bar = d.querySelector('.selbar');
    if (!bar) return '勾了之后没有批量操作条';
    return bar.textContent.indexOf('已选 1 条') >= 0 || '批量条没写「已选 1 条」：' + bar.textContent;
  });

  /* 18. 再点一次取消勾选，批量条要收掉（不能一直挂着） */
  t('取消勾选后批量操作条收掉', () => {
    open('task:0');
    const ck = () => d.querySelector('#main table.reglist tbody input[type=checkbox]');
    ck().click();
    if (!d.querySelector('.selbar')) return '前提不成立：勾了没出现批量条';
    /* 重绘后 DOM 换了，必须重新取 */
    const ck2 = [...d.querySelectorAll('#main table.reglist tbody input[type=checkbox]')][0];
    ck2.click();
    return !d.querySelector('.selbar') || '取消后批量条还在';
  });

  /* 19. 全选本页 = 50 条，不是全部 120 条（跨页全选会让用户移出他看不见的东西） */
  t('全选只选本页 50 条，不跨页选全部 120 条', () => {
    open('task:0');
    const all = d.querySelector('#main table.reglist thead input[type=checkbox]');
    if (!all) return '表头没有全选框';
    all.click();
    const sel = (w.state.regListSel || []).length;
    if (sel !== 50) return `全选得到 ${sel} 条，应为本页 50 条`;
    return true;
  });

  /* 20. 批量移出真的移出了，且条数减少 */
  t('批量移出 50 条后，这一份回归集少了 50 条', () => {
    const before = w.bcaseOfRun(0).filter(w.inReg).length;
    open('task:0');
    d.querySelector('#main table.reglist thead input[type=checkbox]').click();
    const btn = [...d.querySelectorAll('.selbar button')]
      .filter(b => b.textContent.indexOf('批量移出') >= 0)[0];
    if (!btn) return '批量条里没有「批量移出」按钮';
    btn.click();
    const after = w.bcaseOfRun(0).filter(w.inReg).length;
    return (before - after) === 50 || `移出前后差 ${before - after} 条，应为 50`;
  });

  /* 21. 移完之后勾选要清空（不清的话下次全选会把已经不显示的东西算进来） */
  t('批量移出后勾选被清空（不残留）', () => {
    if ((w.state.regListSel || []).length) return '还残留 ' + w.state.regListSel.length + ' 条勾选';
    return true;
  });

  /* 22. 移完之后页码不越界：从 120 条移走 50 条变 70 条（2 页），第 3 页必须被夹回 */
  t('移出后页码被夹回有效范围（不停在空白页）', () => {
    open('task:0');
    w.regSetPage(2);                       /* 先站到第 3 页 */
    const n = rows().length;
    if (!n) return '前提不成立：第 3 页本来就空';
    /* 现在只剩 70 条 = 2 页，第 3 页越界了 */
    return (w.state.regListPage <= 1) || `还停在第 ${w.state.regListPage + 1} 页，但只有 2 页`;
  });

  /* 23. 单条「移出」按钮与批量移出对同一条数据结果一致 */
  t('单条「移出」与批量移出结果一致（同一条不会两种结果）', () => {
    open('task:0');
    const tr = rows()[0];
    const id = tr.querySelector('.rid').textContent;
    const wasIn = w.bcaseOfRun(0).filter(b => b.row === id).filter(w.inReg).length;
    if (!wasIn) return '前提不成立：第一行不在集内';
    tr.querySelector('td:last-child button').click();
    const nowIn = w.bcaseOfRun(0).filter(b => b.row === id).filter(w.inReg).length;
    return nowIn === 0 || `点了单条移出，${id} 还在集内`;
  });

  /* 24. 场景作用域：同一条 (ws,row) 在多个任务里都判差时，明细里只出现一次 */
  t('场景作用域下同一条数据只出现一次（去重）', () => {
    /* 任务 0 / 1 / 5 共用 ws0。先确保同一批行在它们里都是"在集内" */
    w.regSweepAI();
    open('scene:图像竞品对标');
    const ids = rows().map(tr => tr.querySelector('.rid').textContent);
    const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    return !dup.length || `有重复行号：${[...new Set(dup)].slice(0, 4)}`;
  });

  /* 25. 场景作用域下「移出」要移出该条在**所有涉及任务**里的记录，
         否则它会从另一个任务被带回来——用户点了移出却发现还在 */
  t('场景页移出一条，它真的从场景列表消失了（不会被别的任务带回来）', () => {
    w.regSweepAI();
    open('scene:图像竞品对标');
    const tr = rows()[0];
    if (!tr) return '前提不成立：场景列表是空的';
    const id = tr.querySelector('.rid').textContent;
    tr.querySelector('td:last-child button').click();
    const ids = rows().map(x => x.querySelector('.rid').textContent);
    return ids.indexOf(id) < 0 || `${id} 被移出后又出现在场景列表里（别的任务把它带回来了）`;
  });

  /* 26. 两个作用域看到的是不同的数据（不能让两个入口进到同一份） */
  t('按任务与按场景两个作用域的数据不是同一份', () => {
    w.regSweepAI();
    open('task:2');
    const a = rows().map(tr => tr.querySelector('.rid').textContent).sort().join(',');
    open('scene:图像竞品对标');
    const b = rows().map(tr => tr.querySelector('.rid').textContent).sort().join(',');
    return a !== b || '两个作用域看到完全相同的列表（作用域没生效）';
  });

  /* 27. 换作用域要清掉上一次的搜索词——留着会把新列表筛成空白 */
  t('换作用域时搜索词被清掉（不然新列表会莫名空白）', () => {
    open('task:0');
    w.regSetQ('C-150');
    w.openRegList('task:2');           /* 走真实入口，不是直接改 state */
    return (w.state.regListQ === '') || '换作用域后搜索词还是「' + w.state.regListQ + '」';
  });

  /* 28. 行尾引号安全：行号里带单引号时 onclick 不能断裂 */
  t('行号带单引号时「移出」按钮的 onclick 仍然可执行', () => {
    const ws = w.WS[w.RUNS[0].wsIdx];
    const weird = "C-9'9";
    ws.rows.push({ id: weird, task: '带引号的行号', note: '',
      ai: { v: 'bad', conf: 0.9 },
      dims: (ws.rows[0].dims || []).map(x => ({ n: x.n, s: x.s, w: x.w, g: 'bad' })) });
    w.regSweepAI();
    open('task:0');
    w.regSetQ("C-9'9");
    const tr = rows()[0];
    if (!tr) return '前提不成立：搜不到带引号那一条';
    const btn = tr.querySelector('td:last-child button');
    const onclick = btn.getAttribute('onclick') || '';
    /* 直接看能不能被解析成一个合法调用：new Function 不抛错就是语法通的。
       光看字符串"里面有没有引号"不算——那是查字符串，不是查能不能执行。 */
    try { new w.Function(onclick); } catch (e) { return 'onclick 语法断裂：' + onclick; }
    btn.click();
    const still = w.bcaseOfRun(0).filter(b => b.row === weird).filter(w.inReg).length;
    return still === 0 || '点了移出，那条还在集内（onclick 实际没生效）';
  });

  /* 29. 明细页不画进度条（它不在四步主线上，是「回归集」的下钻） */
  t('明细页不画进度条（不是四步之一）', () => {
    open('task:0');
    return !d.querySelector('#main .rail') || '明细页顶部挂着进度条';
  });

  /* 30. 侧栏不出现「明细」这一项（它是下钻，不是导航目的地） */
  t('侧栏里没有「明细」这个入口（下钻页不该进导航）', () => {
    open('task:0');
    const nav = d.getElementById('nav').textContent;
    return nav.indexOf('明细') < 0 || '侧栏出现了「明细」';
  });

  /* 31. 从明细页返回摘要页，真的回到了摘要 */
  t('明细页的「← 回归集」能回到摘要页', () => {
    open('task:0');
    const btn = d.querySelector('#main .backbtn');
    if (!btn) return '页头没有返回按钮';
    btn.click();
    return w.state.page === 'regsets' || '点了返回，state.page=' + w.state.page;
  });

  /* 32. 导出：内容是当前筛选后的结果，不是全量
       **必须重新造一遍数据**：上面第 20 条把前 50 条移出了，C-150 正好在其中。
       不重造的话这里量的是"上一条断言留下的状态"，失败和导出逻辑无关。
       这是检查脚本自己的坑，不是实现的坑——但一样会让人去修错的地方。 */
  t('CSV 导出取的是筛选后的条目，不是全量', () => {
    /* **必须真的调 exportRegCSV。**
       第一版写的是 `w.regListItems()` 然后数长度——那测的是
       "筛选函数对不对"，跟导出**一点关系都没有**：
       把 exportRegCSV 里的 `regListItems()` 换成 `regScopeItems()`（取全量），
       这条断言照样绿（r16 第 20 条实测 0 项报警）。
       「测了实现的一环，就以为测了整条路」——本项目最常犯的一类假绿。

       jsdom 里 Blob 读不了同步内容，所以换一条路：给 csvCell 套一层计数。
       导出时**每一条数据行**都会走 6 次 csvCell（表头也走，所以减 6 就是行数），
       这样数出来的就是"导出实际取了几条"——不依赖 Blob、不依赖异步。 */
    seed(0, 120);
    open('task:0');
    const all = w.regListItems().length;
    if (all !== 120) return `全量应为 120 条，实际 ${all} 条（造数据没生效）`;
    w.regSetQ('C-150');
    const filtered = w.regListItems();
    if (filtered.length !== 1) return `筛选后应为 1 条，实际 ${filtered.length} 条`;

    const origCell = w.csvCell;
    let calls = 0;
    w.csvCell = function(v){ calls++; return origCell(v); };
    const origCreate = w.URL.createObjectURL;
    const origClick = w.HTMLAnchorElement.prototype.click;
    w.URL.createObjectURL = function(){ return 'blob:stub'; };
    w.HTMLAnchorElement.prototype.click = function(){ /* 不真的下载 */ };
    let threw = null;
    try {
      w.exportRegCSV();
    } catch (e) {
      threw = e.message;
    } finally {
      w.csvCell = origCell;
      w.URL.createObjectURL = origCreate;
      w.HTMLAnchorElement.prototype.click = origClick;
    }
    if (threw) return '导出抛错：' + threw;
    /* 6 列表头 = 6 次；每条数据 6 列。所以 (calls/6 - 1) = 数据条数 */
    const rows = Math.round(calls / 6) - 1;
    return rows === 1 || `筛出 1 条，但导出取了 ${rows} 条（csvCell 被调 ${calls} 次）`;
  });

  /* 33. CSV 转义：逗号/引号/换行三个都得包起来，否则列会冲错 */
  t('CSV 单元格转义了逗号、引号和换行', () => {
    const a = w.csvCell('a,b');
    const b = w.csvCell('say "hi"');
    const c = w.csvCell('l1\nl2');
    if (a !== '"a,b"') return '逗号没转义：' + a;
    if (b !== '"say ""hi"""') return '引号没翻倍：' + b;
    if (c !== '"l1\nl2"') return '换行没包：' + JSON.stringify(c);
    return true;
  });

  /* 34. CSV 文本带 UTF-8 BOM（不带的话 Excel 打开中文全是乱码） */
  t('导出的 CSV 文本以 UTF-8 BOM 开头', () => {
    /* 直接调内部拼串逻辑：拿不到 Blob，就验 csvCell 之上的那层契约。
       这里改用另一种办法：拦截 Blob，看第一个字符是不是 \uFEFF。 */
    let captured = null;
    const OldBlob = w.Blob;
    w.Blob = function (parts, opts) { captured = parts.join(''); return new OldBlob(parts, opts); };
    const oldCreate = w.URL.createObjectURL;
    w.URL.createObjectURL = () => 'blob:fake';
    w.URL.revokeObjectURL = () => {};
    open('task:0');
    w.exportRegCSV();
    w.Blob = OldBlob;
    w.URL.createObjectURL = oldCreate;
    if (!captured) return '导出没有产生内容';
    if (captured.charCodeAt(0) !== 0xFEFF) return '开头没有 BOM，Excel 打开会是乱码';
    /* 表头第一列必须是「行号」——BOM 之后的第一个字段 */
    return captured.indexOf('行号') === 1 || 'BOM 之后不是表头「行号」：' + captured.slice(0, 40);
  });

  /* 35. CSV 行分隔用 CRLF（Excel 对 LF-only 支持不稳） */
  t('CSV 行分隔用的是 CRLF', () => {
    let captured = null;
    const OldBlob = w.Blob;
    w.Blob = function (parts, opts) { captured = parts.join(''); return new OldBlob(parts, opts); };
    const oldCreate = w.URL.createObjectURL;
    w.URL.createObjectURL = () => 'blob:fake';
    open('task:0');
    w.exportRegCSV();
    w.Blob = OldBlob;
    w.URL.createObjectURL = oldCreate;
    if (!captured) return '导出没有产生内容';
    if (captured.indexOf('\r\n') < 0) return '没有 CRLF';
    const lfOnly = (captured.match(/[^\r]\n/g) || []).length;
    return lfOnly === 0 || `有 ${lfOnly} 处是裸 LF`;
  });

  /* 36. 空作用域不该崩，也不该显示成"你的数据丢了" */
  t('作用域指向一个不存在的任务时兜底到第一个任务，不崩', () => {
    w.state.regScope = 'task:999';
    w.state.page = 'reglist';
    let ok = true;
    try { w.render(); } catch (e) { ok = false; }
    if (!ok) return '渲染抛错';
    if (/这一页没画出来/.test(d.querySelector('#main').textContent)) return '落到了报错兜底页';
    return w.state.regScope === 'task:0' || '没兜底到 task:0，现在是 ' + w.state.regScope;
  });

  console.log('\n共 ' + (fails === 0 ? '全部通过' : fails + ' 项失败'));
  process.exit(fails ? 1 : 0);
}
