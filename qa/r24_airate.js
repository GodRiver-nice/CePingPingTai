/* 反向验证 check_airate：口径类断言是否都是假绿
   node .qa/r24_airate.js [K L M ...]

   口径类的假绿最危险：分母改错后数字仍然是合法百分比，界面上看不出来。
   所以每条破坏都必须让那条**手算断言**报警。
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const FILE = path.resolve(__dirname, '..', '评测平台Demo.html');
const CHK = path.resolve(__dirname, 'check_airate.js');

const RAW = fs.readFileSync(FILE, 'utf8');
const NL = RAW.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
const fx = s => s.split('\n').join(NL);

const CASES = [
  {
    k: 1,
    name: '分母改成 rows.length（未判的也当年判过）',
    from: `    rate: checked ? agree / checked * 100 : null,`,
    to: `    rate: rows.length ? agree / rows.length * 100 : null,`
  },
  {
    k: 2,
    name: '没人校验时返回 0 而不是 null（0% 会被读成"全错"）',
    from: `    rate: checked ? agree / checked * 100 : null,`,
    to: `    rate: checked ? agree / checked * 100 : 0,`
  },
  {
    k: 3,
    name: '覆盖率不按 AI 判过的条数算（分母改成全部样本）',
    from: `    cover: withAI ? checked / withAI * 100 : null,`,
    to: `    cover: rows.length ? checked / rows.length * 100 : null,`
  },
  {
    k: 4,
    name: '覆盖率低时不说「仅作参考」（误读风险）',
    from: `  var tail = s.cover !== null && s.cover < 50
    ? '　<span style="color:#B26A00">只覆盖了 ' + s.cover.toFixed(0) + '%，仅作参考</span>'
    : '';`,
    to: `  var tail = '';`
  },
  {
    k: 5,
    name: '不按模型拆（所有模型混在一个桶里）',
    from: `    var m = ai.model || '未知模型';`,
    to: `    var m = '全部模型';`
  },
  {
    k: 6,
    name: '没人校验时说明里不提覆盖了几条',
    from: `  if (!s.checked) return '人校验了 0 / ' + s.withAI + ' 条，暂时算不出准确率';`,
    to: `  if (!s.checked) return '暂时算不出准确率';`
  },
  {
    k: 7,
    name: '标注台底部不显示 AI 准确率',
    from: `          var s = aiStat(rows);
          return '<div>AI 准确率 <b>' + aiRateTxt(s) + '</b>'`,
    to: `          var s = aiStat(rows);
          return '<div>模型一致 <b>' + aiRateTxt(s) + '</b>'`
  },
  {
    k: 8,
    name: '报告页不放 AI 判定质量卡（被替换掉了）',
    from: `  + aiQualityCard()`,
    to: `  + ''`
  }
];

let fails = 0;
const log = s => console.log(s);

function runCheck() {
  try {
    const out = execFileSync(process.execPath, [CHK], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status || 1, out: (e.stdout || '') + (e.stderr || '') };
  }
}

const picks = process.argv.slice(2).map(Number).filter(n => !isNaN(n));
const todo = picks.length ? CASES.filter(c => picks.includes(c.k)) : CASES;

(async () => {
  for (const c of todo) {
    const orig = fs.readFileSync(FILE, 'utf8');
    const from = fx(c.from), to = fx(c.to);
    const hits = orig.split(from).length - 1;
    if (hits !== 1) {
      fails++;
      log(`✗ 破坏${c.k}（${c.name}）→ 破坏串命中 ${hits} 次（必须恰好 1 次）。这条破坏无效，不算通过。`);
      continue;
    }
    const broken = orig.replace(from, to);
    if (broken === orig) { fails++; log(`✗ 破坏${c.k} → 替换后内容没变。`); continue; }
    fs.writeFileSync(FILE, broken, 'utf8');
    let res;
    try { res = runCheck(); } finally { fs.writeFileSync(FILE, orig, 'utf8'); }
    if (fs.readFileSync(FILE, 'utf8') !== orig) {
      fails++;
      log(`✗ 破坏${c.k} → **还原失败**！`);
      continue;
    }
    const lines = res.out.split('\n').filter(l => l.trim().startsWith('✗'));
    if (res.code !== 0) {
      log(`✓ 破坏${c.k}（${c.name}）→ 报警 ${lines.length} 条：`);
      lines.slice(0, 2).forEach(l => log('    ' + l.trim()));
    } else {
      fails++;
      log(`✗ 破坏${c.k}（${c.name}）→ **0 项报警**，这条断言是假绿。`);
    }
  }
  log('\n=== ' + (fails ? (`反向验证失败 ${fails} 项`) : '全部破坏都能被抓住') + ' ===');
  process.exit(fails ? 1 : 0);
})();
