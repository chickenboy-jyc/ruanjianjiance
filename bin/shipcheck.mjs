#!/usr/bin/env node
// shipcheck CLI
//
// 用法：
//   node bin/shipcheck.mjs <文件或目录> [选项]
//
// 退出码：0 无阻断 / 1 有阻断（critical）/ 64 参数或配置错误（基线读不出来、版本不对）。

import fs from 'node:fs';
import { scan, buildBaseline, VERSION } from '../lib/engine.mjs';
// BASELINE_VERSION 从 report.mjs 取，不在这里写死一个 2 —— 写死就又多一套口径，
// 而改引擎时忘了改这里，恰好会表现成"所有基线都被拒"，且看不出是为什么。
import { renderText, renderJson, renderMarkdown, BASELINE_VERSION } from '../lib/report.mjs';

function parseArgs(argv) {
  const o = { targets: [], json: false, quiet: false, max: 12, only: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--md') o.md = argv[++i];
    else if (a === '--baseline') o.baseline = argv[++i];
    else if (a === '--write-baseline') o.writeBaseline = argv[++i];
    else if (a === '--only') o.only = String(argv[++i]).split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--max') o.max = parseInt(argv[++i], 10) || 12;
    else if (a === '-h' || a === '--help') o.help = true;
    else if (!a.startsWith('-')) o.targets.push(a);
  }
  return o;
}

const HELP = `shipcheck ${VERSION} — 上线前工程化体检（确定性扫描，不调用任何模型）

  node bin/shipcheck.mjs <文件或目录> [选项]

  --json                输出 JSON（给 agent / CI 吃）
  --out <path>          把 JSON 写到文件
  --md <path>           额外输出一份 Markdown
  --baseline <path>     已知问题放行，只报新增
  --write-baseline <p>  生成基线文件
  --only <a,b>          只跑指定规则
  --max <n>             每个规则最多展开 n 条
  --quiet               只打结论
`;

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || o.targets.length === 0) {
    console.log(HELP);
    process.exit(o.help ? 0 : 1);
  }

  // 读基线。读不出来必须报错退出，不能"当成没有基线继续跑" ——
  // 那样人会以为"只报了新增"，实际是全量，而且他是在看一份红得离谱的结果。
  let baseline = null;
  if (o.baseline) {
    try {
      baseline = JSON.parse(fs.readFileSync(o.baseline, 'utf8'));
    } catch (e) {
      console.error(`基线读不出来：${o.baseline}\n${e.message}\n`
        + '（如果基线文件还没生成，先用 --write-baseline 生成一份）');
      process.exit(64);
    }
  }

  // 基线版本必须在**这里**挡住，不能留到扫描层去抛。
  //
  // 实测（2026-12-11）：把检查放在 engine 的 applyBaseline 里，结果是
  //   · 退出码 2 —— 和"扫描本身起不来"同一个码，分不清是环境问题还是配置问题
  //   · 顶部写着"scan failed:"，像是扫描崩了，其实是基线格式换了
  //   · 给出的重建指令指向 bin/checkup.mjs —— 那个文件只存在于 dsh-agent，不在本仓库
  // 一条配置错误被包装成"扫描失败"，正是这个工具在别人代码里专抓的病。
  if (baseline && baseline.version !== BASELINE_VERSION) {
    console.error(`基线版本不对：文件是 v${baseline.version ?? '?'}，当前工具用 v${BASELINE_VERSION}。`);
    console.error('两版指纹算法不同（v1 按文件名、v2 按相对路径）。混用会让所有条目都匹配不上，');
    console.error('表现成"整个项目全是新增" —— 那比报错更难查。');
    console.error('');
    console.error(`重建：node bin/shipcheck.mjs ${o.targets.join(' ')} --write-baseline ${o.baseline}`);
    process.exit(64);
  }

  const res = await scan(o.targets, { only: o.only, baseline });

  if (o.writeBaseline) {
    const bl = buildBaseline(res.all);
    fs.writeFileSync(o.writeBaseline, JSON.stringify(bl, null, 2));
    console.log(`基线已写入 ${o.writeBaseline}（${Object.keys(bl.entries).length} 个指纹 / ${res.all.length} 处）`);
  }

  for (const e of res.ruleErrors) console.error(`[规则执行失败] ${e.rule} @ ${e.file}: ${e.message}`);

  const meta = {
    file: res.files.length === 1 ? res.files[0] : `${res.files.length} 个文件`,
    version: VERSION,
    baseline: res.baselineInfo,
    max: o.max,
  };

  const json = renderJson(res.findings, meta);
  if (o.json) process.stdout.write(json + '\n');
  else if (o.quiet) console.log(res.verdict.line);
  else console.log(renderText(res.findings, meta));

  if (o.out) fs.writeFileSync(o.out, json);
  if (o.md) fs.writeFileSync(o.md, renderMarkdown(res.findings, meta));

  process.exit(res.summary.critical > 0 ? 1 : 0);
}

main().catch(e => { console.error('scan failed:', e.message); process.exit(2); });
