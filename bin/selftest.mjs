#!/usr/bin/env node
// 自测：这个工具自己也要有回归测试。
// 断言见下，任何一条不过就退出码 1。分四组：
//   1) 已知 bug 必须被报出来，而且必须是 critical（不能降级成"提示"）
//   2) 全部写对的代码必须 0 处（假阳性守住）
//   3) 基线机制必须能把旧问题吃掉、只报新增
//   4) 基线读不出来 / 版本不对，必须在 CLI 层挡住，不许漏到扫描层去抛
//   5) 外部检查器适配层：shim 绕路、stderr 归因、正则标志集
//
// 第四组是补洞加的（2026-12-11）。v1→v2 升那次，引擎侧的版本检查跟着回填进了
// 这个仓库，但 CLI 侧的挡板留在了 dsh-agent —— 结果这里跑自己的 baseline.json
// 会打一句 `scan failed: 基线的指纹格式是 v1…`、退出码 2（和"扫描起不来"同码），
// 而且重建指令写的是 bin/checkup.mjs，那个文件根本不在本仓库。
//
// 第五组同一天加的：external.mjs 里通用的那两段（shim 绕路 / npm 权限归因）
// 刚从 dsh-agent 摘回来，而"搬过来没验证"等于没搬 —— 它失败起来是完全安静的
// （返回 null → 放弃第二条路 → 灯继续灰，没有任何报错）。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { scan, buildBaseline } from '../lib/engine.mjs';
import { literalType } from '../lib/scan.mjs';
import { shimTarget, stderrHint } from '../lib/external.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BUG = path.join(ROOT, 'fixtures', 'bug-sample.mjs');
const CLEAN = path.join(ROOT, 'fixtures', 'clean-sample.mjs');

let failed = 0;
let total = 0;
const check = (name, cond, detail = '') => {
  total++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!cond) failed++;
};

const bug = await scan([BUG]);
const tm = bug.findings.filter(f => f.rule === 'type-misuse');
check('已知 bug 被抓到', tm.length >= 1, `type-misuse ${tm.length} 处`);
check('已知 bug 定级为阻断', tm.every(f => f.severity === 'critical'));
check('报的是 `_isSale7` 那条', tm.some(f => /_isSale7/.test(f.message + f.evidence)));

const sc = bug.findings.filter(f => f.rule === 'silent-catch');
check('空 catch 被抓到', sc.some(f => /空 catch/.test(f.message)));
// 措辞会随判据升级而变（原来写"断链"，现在按后果分成静默/伪装/破坏三类）。
// 所以断言盯**后果分类**，不盯某句话：这里要的是"失败被兜成一个看起来正常的值"。
check('catch 里 return 被抓到', sc.some(f => /兜成/.test(f.message) && f.severity === 'high'),
  sc.map(f => `${f.line}/${f.severity}/${f.message.slice(0, 12)}`).join(' | '));
// ── 无界缓存：这里必须锁档位，不能只数"有没有"（2026-12-11 修）──────
//
// 原来写的是 `bug.findings.some(f => f.rule === 'unbounded-cache')` ——
// 只数命中条数，不看 severity。实测代价：规则从"不分档"改成"按写入点分档"后，
// fixtures 里那个 `_dispPriceCache`（模块级 Map、写入点在普通函数 setDispPrice 里）
// 从 high 降成了 medium，**这条断言照样 PASS**。
//
// 判据改了、结论档位变了，测试一点反应都没有 —— 那它就不是在测判据，
// 只是在测"函数有没有返回数组"。
//
// 所以这里改成两层：
//   ① 这个样本现在的正确档位是 medium（写入点不在请求上下文里）
//   ② 请求上下文里的无界缓存**必须**是 high（用内联样本，不依赖 fixtures）
// 两层都锁住，"规则整体降档"和"规则整体升档"才都会被发现。
const uc = bug.findings.filter(f => f.rule === 'unbounded-cache');
check('无界缓存被抓到', uc.length >= 1, uc.map(f => `${f.line}/${f.severity}`).join(' | '));
check('无界缓存：模块级纯缓存是 medium（写入点不在请求处理里，不该判死）',
  uc.every(f => f.severity === 'medium'), uc.map(f => `${f.line}/${f.severity}`).join(' | '));

// 请求上下文里的无界缓存必须是 high —— 这条是"分档有没有真的分"的唯一证据。
// 内联样本而不是塞进 fixtures：fixtures 是"已知 bug 的样本集"，
// 往里加东西会牵动基线往返那两条断言，而这里要验的是一个纯规则行为。
{
  const { run } = await import('../rules/unbounded-cache.mjs').then(m => m).catch(() => ({}));
  const probeSrc = [
    'const attempts = new Map();',
    'app.post("/login", (req, res) => {',
    '  attempts.set(req.body.phone, 1);',
    '  res.json({ ok: 1 });',
    '});',
  ].join('\n');
  const probeDir = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'shipcheck-uc-'));
  const probeFile = path.join(probeDir, 'probe.js');
  fs.writeFileSync(probeFile, probeSrc);
  const pr = await scan([probeFile]);
  const ph = pr.all.filter(f => f.rule === 'unbounded-cache' && f.severity === 'high');
  check('无界缓存：写在请求处理里的必须是 high（分档真的分了）',
    ph.length >= 1, pr.all.filter(f => f.rule === 'unbounded-cache').map(f => f.severity).join(' | ') || '无命中');
  void run;
  fs.rmSync(probeDir, { recursive: true, force: true });
}

// ── 2026-12-13：四处"上一轮修好了、但自测没测"的行为，各锁一条 ────────
//
// 共同点很刺眼：**自测全绿的同时，这四条在坏**。
//   ① 写入点在模块顶层 → 调了 scopeIdx.innermost（方法根本不存在）→ TypeError
//      → 整条规则抛错 → 灯板照旧显示"0 条"绿油油
//   ② `new Map([[...]])` 括号非空 → 不进候选 → 报 0 条（最典型的字典式噪音源看不见）
//   ③ `X[k]` 纯读被当成写入 → 判 high 且文案谎报"被写入（req.body）"，一个字节没写
//   ④ `X[k] = v` 才是写入 → 必须 high
//
// 所以每条都要锁两件事：**档位对不对**，以及**规则有没有崩**。
// 只数"有没有命中"是不够的 —— 规则抛错时结果是空数组，`length >= 1` 会红，
// 但如果哪天有人把断言写成 `!some(high)`，崩溃就会伪装成"没有高危"。所以
// ruleErrors 单独查一次，崩溃直接判失败，不给它混进"0 条"的机会。
{
  const cases = [
    {
      name: '无界缓存：写入点在模块顶层不许崩（方法名写错一个字就必崩）',
      src: ['const CAT_MAP = new Map();', "CAT_MAP.set('114', '小毛刷');",
        'export function n1(id) { return CAT_MAP.get(id); }'].join('\n'),
      want: 'medium',
    },
    {
      name: '无界缓存：new Map([[...]]) 要进候选（漏了等于最典型的噪音源看不见）',
      src: ["const CAT_MAP = new Map([['114', '小毛刷'], ['225', '牙科镊']]);",
        'export function n2(id) { return CAT_MAP.get(id); }'].join('\n'),
      want: 'medium',
    },
    {
      name: '无界缓存：方括号纯读不算写入（原来谎报"被写入"并判 high）',
      src: ['const CAT_MAP = new Map();',
        'app.post("/n", (req, res) => { const v = CAT_MAP[req.body.id]; res.json({ v }); });'].join('\n'),
      want: 'medium',
    },
    {
      name: '无界缓存：方括号赋值才算写入（X[k] = v 必须 high）',
      src: ['const hitsMap = new Map();',
        'app.post("/h", (req, res) => { hitsMap[req.body.id] = (hitsMap[req.body.id] || 0) + 1; res.json({ ok: 1 }); });'].join('\n'),
      want: 'high',
    },
  ];
  const d = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'shipcheck-uc2-'));
  for (const [i, c] of cases.entries()) {
    const f = path.join(d, `case${i}.js`);
    fs.writeFileSync(f, c.src);
    let got = [], ruleErrs = [], thrown = null;
    try {
      const r = await scan([f]);
      got = r.all.filter(x => x.rule === 'unbounded-cache');
      ruleErrs = (r.ruleErrors || []).filter(e => e.rule === 'unbounded-cache');
    } catch (e) { thrown = e; }
    const okBit = !thrown && ruleErrs.length === 0 && got.length >= 1 && got.every(x => x.severity === c.want);
    check(c.name, okBit,
      thrown ? `抛出 ${thrown.message}`
        : ruleErrs.length ? `规则抛错 ${ruleErrs[0].message}`
          : (got.map(x => x.severity).join(' | ') || '0 条'));
  }
  fs.rmSync(d, { recursive: true, force: true });
}
check('巨型函数被抓到', bug.findings.some(f => f.rule === 'runaway-function'));

const clean = await scan([CLEAN]);
check('写对的代码 0 处', clean.summary.total === 0, `实际 ${clean.summary.total} 处`);

// 基线往返
const bl = buildBaseline(bug.all);
const again = await scan([BUG], { baseline: bl });
check('基线把所有旧问题吃掉', again.findings.length === 0, `剩余 ${again.findings.length} 处`);

// 基线只拦新增：把两份样例一起扫，注释样例（clean）没进基线 → 应报 0 新增
const two = await scan([BUG, CLEAN], { baseline: bl });
check('基线不影响另一个干净文件', two.findings.filter(f => /clean-sample/.test(f.file)).length === 0);

// ── 基线挡板（第四组）────────────────────────────────────────────
//
// 这里必须起子进程，不能直接调 scan()：要验的正是"退出码是多少、人看到哪句话"，
// 而这两样只有 CLI 层有。在引擎层测，测出来的是"会不会抛"，
// 测不出"抛出来被人读成了扫描崩溃"——而那才是真正让人查错方向的地方。
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-bl-'));
const runCli = (...args) => spawnSync(process.execPath,
  [path.join(ROOT, 'bin', 'shipcheck.mjs'), ...args], { encoding: 'utf8' });

const v1Path = path.join(tmpDir, 'v1.json');
fs.writeFileSync(v1Path, JSON.stringify({ version: 1, entries: {} }));
const r1 = runCli(BUG, '--baseline', v1Path);
check('基线挡板：旧版基线被拒，退出码 64（不是 2 —— 2 是环境起不来）',
  r1.status === 64, `exit=${r1.status} / ${(r1.stderr || '').split('\n').find(Boolean) || ''}`);
check('基线挡板：重建指令指向本仓库真实存在的文件，且不含 checkup.mjs',
  /重建：node bin\/shipcheck\.mjs/.test(r1.stderr || '') && !/checkup\.mjs/.test(r1.stderr || ''),
  (r1.stderr || '').split('\n').filter(l => /重建/.test(l))[0] || '没有重建指令');

const r2 = runCli(BUG, '--baseline', path.join(tmpDir, '不存在.json'));
check('基线挡板：基线读不出来要报错退出，不许当成"没有基线"继续跑全量',
  r2.status === 64 && /基线读不出来/.test(r2.stderr || ''),
  `exit=${r2.status} / ${(r2.stderr || '').split('\n').find(Boolean) || ''}`);

fs.rmSync(tmpDir, { recursive: true, force: true });

// ── 外部检查器适配层（第五组）────────────────────────────────────

// 正则字面量的标志集。漏掉 d（ES2018）或 v（ES2024）的后果只是"判不了"
// （退回 null），从不误判 —— 但这一条仍要锁：两处判据（literalType 和 regTest）
// 用的是同一份 RE_FLAGS，谁把它改窄了，这里就该红。
const flagCases = [
  ['/abc/', 'RegExp'], ['/abc/g', 'RegExp'], ['/abc/gi', 'RegExp'],
  ['/abc/d', 'RegExp'], ['/abc/v', 'RegExp'], ['/abc/dgimsuyv', 'RegExp'],
  ['/a/d.test(s)', 'boolean'], ['/a/v.test(s)', 'boolean'],
  // 反方向：除法链不能被结尾的字母骗成正则
  ['a / b', null], ['a / b / d', null],
];
const badFlags = flagCases.filter(([src, want]) => literalType(src) !== want)
  .map(([src, want]) => `${src}→${literalType(src)}(期望${want})`);
check('正则标志集：d/v 认得出，除法链不误判', badFlags.length === 0, badFlags.join(' | '));

// shim 绕路：解析的是别人写的 .cmd，形状会变。
// 用真实的 npx.cmd 验，没有就跳过 —— 不能因为别人机器没装 npm 就红。
const npxCmd = path.join(path.dirname(process.execPath), 'npx.cmd');
if (fs.existsSync(npxCmd)) {
  const t = shimTarget(npxCmd);
  check('shim 绕路：能从真实 npx.cmd 里解析出可执行的入口',
    !!t && fs.existsSync(t.file) && t.args.length > 0 && fs.existsSync(t.args[0]),
    t ? `${path.basename(t.file)} + ${t.args.map(a => path.basename(a)).join(',')}` : '返回 null');
  check('shim 绕路：换过路必须说得出换到哪去了（不许悄悄换）',
    !!t && /改走/.test(t.route || ''), t ? t.route : 'null');
} else {
  check('shim 绕路：这台机器没有 npx.cmd，跳过', true, 'skipped');
}
check('shim 绕路：路径不存在时返回 null，不抛',
  shimTarget(path.join(os.tmpdir(), 'definitely-no-such-shim.cmd')) === null);

// stderr 归因。① ② 两档依赖试写探针，③ 档依赖"探针说能写"，
// 而**没给探针时绝不许声称试写成功** —— 那是假话，会把人引去查 npm 缓存，
// 而真相是环境不让写。
const EPERM_S = 'npm error code EPERM\nnpm error syscall mkdir\nnpm error path C:\\Windows\\System32\\nope\n';
check('stderr 归因：目标和对照片都写不了 → 指向"这个进程本身写不了"',
  /这个进程本身写不了文件/.test(stderrHint(EPERM_S, () => ({ ok: false, code: 'EPERM', control: { ok: false, code: 'EPERM' } }))));
check('stderr 归因：只有目标目录写不了 → 指向"换个 cache 位置"',
  /那个目录不可写/.test(stderrHint(EPERM_S, () => ({ ok: false, code: 'EACCES', control: { ok: true } }))));
const hvProbe = stderrHint(EPERM_S, () => ({ ok: true }));
check('stderr 归因：探针说能写，才可以说"试写成功、权限没问题"',
  /试写是成功的/.test(hvProbe) && /权限本身没问题/.test(hvProbe));
const noProbe = stderrHint(EPERM_S);
check('stderr 归因：没做试写时不许说"试写成功"（这是假话）',
  !/试写是成功的/.test(noProbe) && !/权限本身没问题/.test(noProbe) && /没有做试写/.test(noProbe),
  noProbe.slice(0, 80));
check('stderr 归因：认不出来的 stderr 一个字都不说（不许硬猜）',
  stderrHint('some random error') === '' && stderrHint('') === '');

// ── 外部检查器的隔离（第六组）────────────────────────────────────
//
// 这一组锁的不是"检查器跑得对不对"，是"它有没有越界"。
// 越界的后果比不接更坏：一份"加不加 --external 结论会变"的体检报告，
// 没法进 CI，也没法当证据 —— 而它本来就是为了当证据才存在的。
//
// 四条一起才成立：
//   ① 退出码不受影响（否则 CI 里会随环境变红）
//   ② summary 不受影响（否则"8 处/阻断 1"变成看不出来的变量）
//   ③ findings 里不能出现外部规则（否则它已经进了结论）
//   ④ 没装时必须说"没查成"，不许说"0 条"（否则"没查"被读成"没事"）

const extOn = runCli(BUG, '--external');
const extOff = runCli(BUG);
check('外部隔离：加不加 --external，退出码必须相同（能进 CI 的前提）',
  extOn.status === extOff.status, `带=${extOn.status} / 不带=${extOff.status}`);

// 上一条有个盲区，必须单补：bug-sample 内部本来就 exit 1，
// 外部再加多少条都"看不出来"。要验出"外部污染退出码"，得用
// **内部 0 阻断 + 外部有诊断** 的样本 —— 否则这条断言是假的。
// 用临时目录写，不塞进 fixtures：那里是"已知 bug 的样本集"，语义不同。
const extTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-ext-'));
const warnFile = path.join(extTmp, 'warn-only.mjs');
// 一个没人用的局部变量：本仓库 5 条规则全都不管它，
// 外部检查器会报一条（no-unused-vars）。正好造出"内部 0 / 外部 ≥1"。
fs.writeFileSync(warnFile, 'const neverUsed = 1;\nexport const ok = () => 42;\n');
const warnOff = runCli(warnFile);
const warnOn = runCli(warnFile, '--external');
check('外部隔离：内部 0 阻断时，外部有诊断也不许把退出码抬起来',
  warnOff.status === 0 && warnOn.status === 0, `不带=${warnOff.status} / 带=${warnOn.status}`);
check('外部隔离：那种样本上外部确实报了东西（否则上一条测的是空气）',
  /→ \d+ 条 error，\d+ 条 warning/.test(warnOn.stdout) && !/→ 0 条 error，0 条 warning/.test(warnOn.stdout),
  (warnOn.stdout || '').split('\n').filter(l => /→ /.test(l))[0] || '(没有统计行)');
fs.rmSync(extTmp, { recursive: true, force: true });

// 行为测试只能覆盖"这次跑出来的那个 severity"。要挡住"有人把 ext 写进退出码"
// 这件事本身，还得直接看那一行。
const cliSrc = fs.readFileSync(path.join(ROOT, 'bin', 'shipcheck.mjs'), 'utf8');
const exitLines = cliSrc.split('\n')
  .filter(l => !l.trim().startsWith('//') && /process\.exit\(/.test(l));
check('外部隔离：退出码表达式里不许出现 ext（行为测试覆盖不到所有 severity）',
  exitLines.length > 0 && exitLines.every(l => !/\bext\b/.test(l)),
  exitLines.map(l => l.trim()).join(' | ').slice(0, 180));

const extJsonOn = runCli(BUG, '--json', '--external');
const extJsonOff = runCli(BUG, '--json');
let jOn = null, jOff = null;
let jErr = '';
try { jOn = JSON.parse(extJsonOn.stdout); } catch (e) { jErr = '带 --external：' + e.message; }
try { jOff = JSON.parse(extJsonOff.stdout); } catch (e) { jErr = '不带：' + e.message; }
// 上面两个 catch 必须把原因存下来并在断言详情里打出去。
// 第一版写的是 `catch { /* 下面会红 */ }` —— 空 catch，被本仓库自己的
// silent-catch 规则当场抓出来（bin/selftest.mjs:289/290）。工具没冤枉我。
check('外部隔离：--json 下 summary 与不带 --external 时逐字段相同',
  !!jOn && !!jOff && JSON.stringify(jOn.summary) === JSON.stringify(jOff.summary),
  jErr || (jOn && jOff ? `带=${JSON.stringify(jOn.summary)} / 不带=${JSON.stringify(jOff.summary)}` : 'JSON 解析失败'));
check('外部隔离：findings 里不许出现外部检查器的规则（出现即进结论）',
  !!jOn && !JSON.stringify(jOn.findings || []).includes('oxlint'),
  jErr || (jOn ? `findings 条数=${(jOn.findings || []).length}` : 'JSON 解析失败'));
check('外部隔离：external 走独立字段，且能看出跑了多少条',
  !!jOn && jOn.external && typeof jOn.external.ok === 'boolean',
  jErr || (jOn && jOn.external ? `ok=${jOn.external.ok}` : '没有 external 字段'));

// 把 PATH 清空来模拟"这台机器没装检查器、也没有 npx"。
// 这是唯一能稳定复现的分支 —— 本机装了 oxlint，所以"正常跑通"那条反而
// 只能靠环境，而"没装"这条必须永远可测。
const noPath = spawnSync(process.execPath,
  [path.join(ROOT, 'bin', 'shipcheck.mjs'), BUG, '--external'],
  { encoding: 'utf8', env: { ...process.env, PATH: '' } });
check('外部隔离：检查器没装时必须说"没查成"，绝不许说"0 条 / 没问题"（这两句处置相反）',
  /没查成/.test(noPath.stdout) && !/→ 0 条 error/.test(noPath.stdout) && /根本没做/.test(noPath.stdout),
  (noPath.stdout || '').split('\n').filter(l => /没查成|0 条|根本没做/.test(l))[0] || '(没有相关输出)');
check('外部隔离：检查器没装时退出码依然只由确定性规则决定',
  noPath.status === extOff.status, `没装=${noPath.status} / 不带=${extOff.status}`);

// 上面那条"把 PATH 清空"的测法有个隐患：它测的是**环境能不能藏住检查器**，
// 不是文案对不对。换台机器（比如 node 目录旁边就有 npx.cmd）它可能照样跑通，
// 于是断言假红 —— 把稳健性押在环境上，正是这个仓库反对的做法。
// 所以文案另用纯函数直接测，一行环境都不依赖。
{
  const { renderExternalText, renderExternalQuiet } = await import('../lib/external-report.mjs');

  const notChecked = renderExternalText({ ok: false, reason: '这台机器上既没有装它，也没有 npx' });
  check('文案：没查成时必须同时给出"没查成"和"这不是没问题"，且不许出现"0 条 error"',
    /没查成/.test(notChecked) && /这不是「没问题」/.test(notChecked) && !/→ 0 条 error/.test(notChecked),
    notChecked.split('\n').filter(l => /没查成|这不是/.test(l))[0] || '(无)');

  const ranClean = renderExternalText({ ok: true, scannedFiles: 12, rulesLoaded: 96, diagnostics: [] });
  check('文案：真跑通且 0 条时，才可以说 0 条 —— 并且要标明是检查器的结论、不是本工具的判定',
    /→ 0 条 error，0 条 warning/.test(ranClean) && /不是本工具的判定/.test(ranClean),
    ranClean.split('\n').filter(l => /0 条 error|不是本工具/.test(l))[0] || '(无)');

  // 这一条最容易被写反：有 error 时如果文案还写"不计入结论"没错，
  // 但绝不能把 error 数算进"这条命令的结论"里。
  const ranErr = renderExternalText({
    ok: true, scannedFiles: 3, rulesLoaded: 96,
    diagnostics: [{ severity: 'high', file: '/x/a.mjs', line: 7, rule: 'oxlint/no-dupe-keys', message: '重复键' }],
  });
  check('文案：有 error 时明确标出条数，并再次声明不计入结论',
    /→ 1 条 error/.test(ranErr) && /不计入结论/.test(ranErr) && /a\.mjs:7/.test(ranErr),
    ranErr.split('\n').filter(l => /error/.test(l))[0] || '(无)');

  check('文案：--quiet 下没查成也必须说出来，不许静默省略',
    /没查成/.test(renderExternalQuiet({ ok: false, reason: 'x' }))
    && /不计入结论/.test(renderExternalQuiet({ ok: true, diagnostics: [1, 2] })));
}

console.log('');
console.log(failed === 0 ? `自测通过（共 ${total} 条断言）` : `自测失败：${failed}/${total} 条断言没过`);
process.exit(failed === 0 ? 0 : 1);
