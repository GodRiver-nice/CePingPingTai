/* 反向验证 v42 第二轮：check_v41 侧栏组新增的三条判定。
   为什么必须做：这三条都是「我改了测量方式以后才敢报 OK」的判定。
   如果不验它们会不会红，等于又回到"数字对了就信"的老路。
   实证：改之前 320/390 报的 left=-172 也是"数字"，只不过量的是屏幕外的侧栏。

   破坏点都在 CSS 和 JS 源码里，逐条破坏 → 跑 check_v41 → 看有没有那句报警。
*/
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const F = path.resolve(__dirname, '..', '评测平台Demo.html');
const base = fs.readFileSync(F, 'utf8');
const LOG = path.resolve(__dirname, 'r6.txt');
fs.writeFileSync(LOG, '');

function one(title, mutate, mustShow) {
  let out = '';
  const mut = mutate(base);
  /* 先确认破坏真的落进去了。
     文件是 CRLF，多行替换里写 \n 会静默不匹配：
     源码没被改 → 脚本当然全绿 → 看起来"这条断言抓不到"，
     其实是压根没破坏成功。这种假绿比断言失效更难发现。 */
  if (mut === base) {
    fs.appendFileSync(LOG, `✗ MISS  ${title}  → 破坏没生效（替换没匹配上，检查 CRLF）\n`);
    return false;
  }
  try {
    fs.writeFileSync(F, mut);
    const r = cp.spawnSync('node', [path.join('.qa', 'check_v41.js')], {
      encoding: 'utf8', cwd: path.resolve(__dirname, '..'), timeout: 300000
    });
    out = (r.stdout || '') + (r.stderr || '');
  } catch (e) {
    out = 'EXCEPTION: ' + e.message;
  } finally {
    fs.writeFileSync(F, base);   /* 无条件还原 */
  }
  const hit = mustShow.every(k => out.includes(k));
  fs.appendFileSync(LOG, `${hit ? '✓' : '✗ 假绿'}  ${title}  → ${hit ? '报警' : '没报警'}\n`);
  if (!hit) {
    fs.appendFileSync(LOG, `      想看到: ${JSON.stringify(mustShow)}\n`);
    fs.appendFileSync(LOG, `      实际: ${out.split('\n').filter(l=>/侧栏|└|·/.test(l)).slice(-4).join(' | ')}\n`);
  }
  return hit;
}

const rs = [];

/* 1. 二级项不缩进（padding-left 跟一级一样） */
rs.push(one('二级项不缩进',
  s => s.replace('.nav-sub{padding-left:34px;', '.nav-sub{padding-left:10px;'),
  ['二级项没有缩进']));

/* 2. 设了缩进但太小：padding 差只有 4px。
   这条同时说明两条判据的分工 —— padding 差不为 0（第一条不报），
   但文字只右移约 2px（文字左缘那条报）。
   注意：这里必须断言「文字只右移」那句，不能断言旧的 gap 那句，
   因为 gap 那条已经被删掉了（跟文字左缘那条在数学上差 2px，属冗余）。 */
rs.push(one('缩进只有 4px，设了但看不出',
  s => s.replace('.nav-sub{padding-left:34px;', '.nav-sub{padding-left:14px;'),
  ['看着不像下级']));

/* 3. 抽屉打不开（openSb 失效），量缩进时应报"没进视口"而不是静默 OK。
   替换串特意只取单行：文件是 CRLF，跨行替换里写 \n 会静默不匹配，
   源码没被改、脚本当然全绿，看着像"断言抓不到"，其实是没破坏成功。 */
rs.push(one('抽屉打不开，量的是屏幕外的侧栏',
  s => s.replace("if (sb) sb.classList.add('on');", "if (sb && false) sb.classList.add('on');"),
  ['侧栏没进视口']));

/* 4. 二级选项前面也塞一个徽章：padding 差还是 24px 不变，
   但二级的文字被自己的徽章再往右推，一级文字没动。
   等等 —— 那会更靠右，不是更靠左，反而是"缩进太大"。
   正确的抵平方向是**让二级的文字往左退**：把二级的 badge 间距做成负数，
   或者直接去掉二级项的文字前移量。
   最干净的办法：给 .nav-sub 的 span 加一个负 margin-left。
   实测原来一级 44、二级 66；现在二级 66-24=42 → 比一级还靠左，必然报警。 */
rs.push(one('二级文字被负 margin 拉回去，跟一级几乎齐平',
  s => s.replace('.nav-sub{padding-left:34px;font-size:12.5px;position:relative}',
                 '.nav-sub{padding-left:34px;font-size:12.5px;position:relative}'
                 + '\r\n.nav-sub>span{margin-left:-22px}'),
  ['看着不像下级']));

fs.appendFileSync(LOG, '\n');
const pass = rs.filter(Boolean).length;
fs.appendFileSync(LOG, `${pass}/${rs.length} 条能报警\n`);
fs.appendFileSync(LOG, pass === rs.length ? '反向验证通过\n' : '有判定形同虚设\n');
console.log(fs.readFileSync(LOG, 'utf8'));
process.exit(pass === rs.length ? 0 : 1);
