/* r27：判定配置块几何的反向验证（3 条）
   node .qa/r27_cfgeom.js
   每条 = 故意把一处样式改坏 → 跑 check_cfgeom.js → 必须报警 → 无条件还原。 */
const fs = require('fs'); const path = require('path');
const { execFileSync } = require('child_process');

const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const RAW = fs.readFileSync(FILE, 'utf8');
const NL = RAW.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
const fx = s => s.split('\n').join(NL);

const CASES = [
  { id: 1, why: 'API 地址框退回 220px（路径被截，用户看不到打到哪个接口）',
    find: '.jc-txt.wide{width:300px}',
    repl: '.jc-txt.wide{width:220px}' },

  /* #2 原先是把 flex-wrap:wrap 改成 nowrap。实测**测不出来**：
     390 宽度下每组最多 4 项、最宽 202px，nowrap 也装得下（overRight=0），
     行为真的没变 —— 属于无效破坏，不是断言漏了。
     换成真能撑爆的：给按钮加不换行的长内容（等价于某天有人往分段控件里
     塞了更长的选项文字）。这时 nowrap 会横向顶出屏幕，wrap 会折行。 */
  { id: 2, why: '分段控件装了更长的选项文案且不换行（会横向顶出屏幕）',
    find: '.jc-seg button{',
    repl: '.jc-seg button{white-space:nowrap;min-width:150px;' },

  { id: 3, why: '控件区给死高度，内容被压成一行溢出（文字切掉）',
    find: '.jc-c{flex:none;display:flex;align-items:center;gap:6px;padding-top:1px}',
    repl: '.jc-c{flex:none;display:flex;align-items:center;gap:6px;padding-top:1px;height:18px;overflow:hidden}' },
];

let bad = 0;
try {
  fs.writeFileSync(path.join(__dirname, '_bk_r27.html'), RAW, 'utf8');
  for (const c of CASES) {
    const hit = RAW.split(c.find).length - 1;
    if (hit !== 1) { console.log('⚠  #' + c.id + ' 命中 ' + hit + ' 次，跳过'); continue; }
    const broken = RAW.split(c.find).join(c.repl);
    if (broken === RAW) { console.log('⚠  #' + c.id + ' 无效破坏，跳过'); continue; }
    fs.writeFileSync(FILE, broken, 'utf8');
    let out = '';
    try {
      out = execFileSync(process.execPath, [path.join(__dirname, 'check_cfgeom.js')],
        { encoding: 'utf8', timeout: 180000 });
    } catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
    const failed = (out.match(/^✗/gm) || []).length;
    if (failed > 0) {
      console.log('✓ #' + c.id + ' 被抓（' + failed + ' 项报警）：' + c.why);
      console.log('       ' + ((out.match(/^✗.*$/m) || [''])[0]).slice(0, 140));
    } else { bad++; console.log('✗ #' + c.id + ' 【没被抓】' + c.why); }
    fs.writeFileSync(FILE, RAW, 'utf8');
  }
} finally {
  fs.writeFileSync(FILE, RAW, 'utf8');
  const now = fs.readFileSync(FILE, 'utf8');
  console.log('\n还原核对：' + (now === RAW ? '文件与原文一致 ✓' : '文件与原文**不一致** ✗'));
  console.log('=== ' + (bad ? ('有 ' + bad + ' 条没被抓') : '全部被抓') + ' ===');
  process.exit(bad ? 1 : 0);
}
