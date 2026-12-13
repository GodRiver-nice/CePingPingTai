/* 反向验证：标注台「样本编号可见」这条（v46 新增）。

   守的是一个真实缺陷：第一列以前只画 `i+1`，样本编号只活在
   DOM 的 id 属性和抽屉标题里，表格上一个字都看不到。
   用户在回归集里看到「A-008」，点过来只看到 1、2、3…

   每条破坏都必须让**行为真的变**：只改注释或改一个没人读的变量，
   0 项报警什么也说明不了。

   node .qa/r17_rowid.js
*/
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const orig = fs.readFileSync(FILE, 'utf8');

const cases = [
  ['编号整块不渲染（回到修复前的行为）',
   "      + '<span class=\"idx-id\" title=\"'+esc(String(row.id == null ? '' : row.id))+'\">'\n      +   esc(String(row.id == null ? '' : row.id))+'</span>'\n",
   ''],

  ['编号挪进 title，正文留空（"在属性里"假冒"看得见"）',
   "+   esc(String(row.id == null ? '' : row.id))+'</span>'",
   "+   ''+'</span>'"],

  ['序号被编号顶掉（两个信息二选一）',
   "<span class=\"idx-n\">'+(i+1)+'</span>",
   "<span class=\"idx-n\"></span>"],

  ['序号列宽退回 40（编号放不下，会被裁掉）',
   "{k:'idx', l:'#/ID', w:64, t:'idx'}",
   "{k:'idx', l:'#/ID', w:40, t:'idx'}"],
];

const run = () => {
  /* 自查失败时退出码是 1，execSync 会抛错并**丢掉 stdout**——
     而 stdout 正是我们要读的那份"失败了几项"。
     所以自己接住：catch 里从 err.stdout 取。 */
  let out = '';
  try {
    out = execSync('node .qa/selfcheck.js', { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  } catch (e) {
    out = (e.stdout || '') + (e.stderr || '');
  }
  const m = out.match(/共 (\d+) 项，通过 (\d+)，失败 (\d+)/);
  return m ? { total: +m[1], pass: +m[2], fail: +m[3] } : { total: 0, pass: 0, fail: -1 };
};

const lines = [];
const flush = () => fs.writeFileSync(path.resolve(__dirname, 'r17_report.txt'), lines.join('\n') + '\n');

let bad = 0;
console.log('基线…');
const base = run();
lines.push(`基线：${base.pass}/${base.total} 通过，失败 ${base.fail}`);
flush();
if (base.fail !== 0) {
  console.log(`⚠ 基线就是红的（失败 ${base.fail}），先修好再验`);
  process.exit(1);
}

/* 分批跑：单次自查 47s，一次跑多个破坏会超时被 SIGTERM，
   而 SIGTERM 不走 finally —— 源码会留在破坏状态（吃过这个亏）。
   所以支持 `node .qa/r17_rowid.js 0 1` 只跑指定下标。 */
const pick = process.argv.slice(2).map(Number).filter(n => !isNaN(n));
const todo = pick.length ? cases.filter((_, i) => pick.includes(i)) : cases;

todo.forEach(([name, from, to], k) => {
  let hit = 0;
  let note = '';
  try {
    /* 破坏串统一成单行匹配：文件是 CRLF，跨行写 \n 会静默不匹配。
       这里把 from 里的 \n 换成 \r\n 再试，这样能写多行片段。 */
    const fromCrlf = from.replace(/\r?\n/g, '\r\n');
    if (orig.indexOf(fromCrlf) < 0) {
      note = 'MISS（破坏串没命中源码，这条等于没验）';
      console.log(`⚠ MISS  ${name}`);
      lines.push(`⚠ MISS  ${name}`);
      flush();
      return;
    }
    hit = 1;
    let broken;
    if (to === null) {
      broken = orig.replace(fromCrlf, '');
    } else {
      const toCrlf = to.replace(/\r?\n/g, '\r\n');
      broken = orig.replace(fromCrlf, toCrlf);
    }
    if (broken === orig) {
      console.log(`⚠ 无效破坏  ${name}（替换后文件没变）`);
      lines.push(`⚠ 无效破坏  ${name}`);
      flush();
      return;
    }
    fs.writeFileSync(FILE, broken);
    const r = run();
    const delta = r.fail - base.fail;
    if (delta > 0) {
      console.log(`✓ 报警 ${delta} 项  ${name}`);
      lines.push(`✓ 报警 ${delta} 项  ${name}`);
    } else {
      bad++;
      console.log(`✗ 0 项报警  ${name}（破坏没被任何断言发现）`);
      lines.push(`✗ 0 项报警  ${name}`);
    }
  } catch (e) {
    bad++;
    console.log(`✗ 抛错  ${name}：${e.message.split('\n')[0]}`);
    lines.push(`✗ 抛错  ${name}`);
  } finally {
    /* 无条件还原：前面无论抛错还是 return，源码都必须回到原样。
       只相信内存里的 orig 不够，写完读回来核实。 */
    fs.writeFileSync(FILE, orig);
    const back = fs.readFileSync(FILE, 'utf8');
    if (back !== orig) {
      console.log('!!! 还原失败，源码已损坏，请立刻从备份恢复');
      process.exit(2);
    }
  }
  flush();
});

console.log('\n还原校验…');
const after = run();
lines.push(`还原后：${after.pass}/${after.total}，失败 ${after.fail}`);
flush();
if (after.fail !== 0) {
  console.log(`✗ 还原后仍失败 ${after.fail} 项`);
  bad++;
} else {
  console.log(`✓ 还原后 ${after.total} 项全过`);
}

console.log('\n' + (bad ? `${bad} 条破坏没被发现` : '全部破坏都被发现了'));
process.exit(bad ? 1 : 0);
