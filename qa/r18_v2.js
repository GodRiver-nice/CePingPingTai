/* 反向验证 check_v2_annotate.js 会不会真的报警。
   node .qa/r18_v2.js [K L M]
   **每条破坏都是改 _v2.js / _v2.css 然后重新构建**，跑完无条件还原。
   为什么要这条：`一屏只有一个主按钮` 这种断言极易恒真（查的是 0 个也是 0），
   `工具条只有一行` 在容器没换行时也恒真。不破坏一遍就等于没测。 */
const fs = require('fs'); const path = require('path');
const { execSync, execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const JS = path.resolve(__dirname, '_v2.js');
const CSS = path.resolve(__dirname, '_v2.css');

const CASES = [
  { id: 0, file: JS,
    desc: '主按钮变两个（「下一步」和「提交」并排，改前那个毛病）',
    from: "+   '<button class=\"btn pri\" onclick=\"toast(\\'已提交 '+confirmed+' 条判定\\')\">提交全部</button>'",
    to:   "+   '<button class=\"btn pri\" onclick=\"toast(1)\">提交全部</button><button class=\"btn pri\" onclick=\"toast(2)\">下一步</button>'" },
  { id: 1, file: CSS,
    desc: '工具条塞进换行导致两行（右侧组 width:100%）',
    from: '.v2-right{margin-left:auto;display:flex;align-items:center;gap:14px;flex-wrap:wrap}',
    to:   '.v2-right{margin-left:0;width:100%;display:flex;align-items:center;gap:14px;flex-wrap:wrap}' },
  { id: 2, file: JS,
    desc: '表格上沿与工具条之间拉开 40px 缝（视觉上断成两块）',
    from: "? '<div class=\"v2-table\">",
    to:   "? '<div style=\"height:40px\"></div><div class=\"v2-table\">" },
  { id: 3, file: CSS,
    desc: '「怎么判」不浮层、撑高工具条（点一下表格往下跳）',
    from: '.v2-note p{position:absolute;right:-118px;top:calc(100% + 7px);',
    to:   '.v2-note p{position:static;' },
  { id: 4, file: CSS,
    desc: '表格恢复改前高度公式（100vh - 442px）',
    from: '.v2-table{max-height:calc(100vh - 196px);',
    to:   '.v2-table{max-height:calc(100vh - 442px);' },
  { id: 5, file: JS,
    desc: '「怎么判」收起态写成一整句（又变成一条灰字横带）',
    from: '<summary>怎么判</summary>',
    to:   '<summary>这一页只做一件事：判。表头就是你自定义的列，从左到右依次看：先看输入，再对比我方与竞品，最后在判定区动手</summary>' },
  { id: 6, file: CSS,
    desc: '浮层向右溢出（right 改成 -400px）',
    from: '.v2-note p{position:absolute;right:-118px;',
    to:   '.v2-note p{position:absolute;right:-400px;' },
];

function runCheck() {
  /* 自查失败退出码 1，execSync 会抛错并丢掉 stdout —— 自己接住 */
  let out = '';
  try {
    out = execSync('node .qa/check_v2_annotate.js', { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  } catch (e) {
    out = (e.stdout || '') + (e.stderr || '');
  }
  const m = out.match(/共 (\d+) 项，通过 (\d+)，失败 (\d+)/);
  const lines = out.split(/\r?\n/).filter(l => /^✗/.test(l));
  return { total: m ? +m[1] : 0, pass: m ? +m[2] : 0, fail: m ? +m[3] : -1, lines };
}
function build() {
  execFileSync('bash', ['.qa/_build_v2.sh'], { cwd: ROOT, encoding: 'utf8' });
}

(async () => {
  const pick = process.argv.slice(2).map(Number);
  const list = pick.length ? CASES.filter(c => pick.indexOf(c.id) >= 0) : CASES;

  console.log('先确认基线全绿…');
  build();
  const base = runCheck();
  console.log(`基线：${base.pass}/${base.total} 通过，失败 ${base.fail}\n`);
  if (base.fail !== 0) {
    console.log('基线本身就是红的，反向验证无意义。先修基线。');
    process.exit(1);
  }

  let ok = 0, bad = 0;
  for (const c of list) {
    const p = c.file;
    const orig = fs.readFileSync(p, 'utf8');
    let broke = false;
    try {
      /* **破坏串不能跨行**：文件是 CRLF，写 \n 会静默不匹配、源码没改、
         当然全绿。这里强制单行，命中数必须恰好 1。 */
      if (/[\r\n]/.test(c.from)) throw new Error('破坏串跨行了，CRLF 下会静默不匹配');
      const n = orig.split(c.from).length - 1;
      if (n !== 1) throw new Error(`破坏串在 ${path.basename(p)} 里命中 ${n} 次（应为 1）`);
      fs.writeFileSync(p, orig.replace(c.from, c.to));
      broke = true;
      build();
      const r = runCheck();
      const caught = r.fail > 0;
      if (caught) { ok++; console.log(`✓ #${c.id} ${c.desc}  → 报警 ${r.fail} 项`); }
      else { bad++; console.log(`✗ #${c.id} ${c.desc}  → **0 项报警（断言没被考验到）**`); }
      if (caught) r.lines.slice(0, 2).forEach(l => console.log('      ' + l.trim()));
    } catch (e) {
      bad++; console.log(`✗ #${c.id} ${c.desc}  → 破坏失败：${e.message}`);
    } finally {
      /* 无条件还原，再重建一次，避免把破坏态留在副本里 */
      if (broke) { fs.writeFileSync(p, orig); build(); }
    }
  }

  /* 收尾核实：还原后必须重新全绿 */
  const back = runCheck();
  console.log(`\n还原后：${back.pass}/${back.total} 通过，失败 ${back.fail}`);
  if (back.fail !== 0) { bad++; console.log('✗ 还原后基线不绿，源码可能没还原干净'); }

  console.log(`\n反向验证：${ok} 条被抓到，${bad} 条没抓到`);
  process.exit(bad ? 1 : 0);
})();
