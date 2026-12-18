# shipcheck（已并入 `dsh-agent`）

> **这个仓库已于 2026-12-18 归档（只读）。**
> 代码、断言、对照样本全部并进了 **[chickenboy-jyc/dsh-agent](https://github.com/chickenboy-jyc/dsh-agent)**，
> 在本仓库继续改不会有任何效果 —— 请去那边改。

## 为什么并

这个仓库是 `dsh-agent/engine/` 的源，dsh-agent 里存的是它的 **vendored 副本**，
靠 `VENDOR.json` + `vendor-engine.mjs` 同步。实测被坑过两次：

- **副本落后两天**：源已经支持 HTML 内嵌脚本了，副本没有 → 单文件 H5 项目一个文件都收不到，
  六个域全判「结果为空」，最后判「不能上」。报告上看像项目有问题，实际是副本落后。
- **副本比源新**：为修另一个真项目的 16 条假阳性，副本在 `rules/type-misuse.mjs` 加了一条判据，
  源没有 → 同步检查报 stale，且「补救命令」会用落后的源把当天的修复冲掉。

两次的症状都是**结论错了，但报告上看不出来**。所以最后选的不是把同步做得更勤，
而是**去掉这一层**：同一个东西有两个家，迟早会不一致。

## 东西现在在哪

| 原来在这 | 现在在 dsh-agent |
|---|---|
| `bin/shipcheck.mjs` | `bin/shipcheck.mjs`（CLI：`--json/--out/--md/--baseline/--write-baseline/--only/--max/--quiet/--external`，退出码 0/1/64/2） |
| `bin/shipcheck-mcp.mjs` | `bin/shipcheck-mcp.mjs`（stdio MCP：`shipcheck_scan` / `shipcheck_rules`） |
| `lib/engine.mjs` `lib/scan.mjs` `lib/report.mjs` `lib/external.mjs` `rules/*.mjs` | `engine/lib/*` `engine/rules/*` |
| `lib/external-report.mjs` | `engine/lib/external-report.mjs` |
| `fixtures/bug-sample.mjs` `fixtures/clean-sample.mjs` | 同名，在 `fixtures/` |
| `bin/selftest.mjs` 的 41 条断言 | 35 条进 `bin/selftest.mjs`（另 6 条与 dsh-agent 原有断言重复，或测的是 dsh 版 `stderrHint` 没有的分支）+ 4 条 MCP 握手断言 |
| `README.md` 的规则表 / 校准史 / 基线口径 / 已知限制 | `docs/shipcheck-CLI.md` |
| `体检.bat` `只看新增.bat` `baseline.json` `out/` | **没搬**（两个 bat 只是包一层 CLI；`baseline.json` 是对着 `%TEMP%\ai-guide.js` 生成的演示基线）。需要基线就在目标项目里 `node bin/shipcheck.mjs <目标> --write-baseline <文件名>` 重新生成 |

dsh-agent 里现在自测 **567 条全过**（其中 39 条是这批），
`node bin/shipcheck.mjs fixtures/bug-sample.mjs` 仍然报 8 处（阻断 1 / 高危 3 / 提示 2 / 参考 2）。

## 还想看原来的代码

```bash
git clone https://github.com/chickenboy-jyc/dsh-agent
cd dsh-agent
node bin/shipcheck.mjs fixtures/bug-sample.mjs     # 逐条 findings
node bin/selftest.mjs                              # 全量自测
```

完整文档在 [dsh-agent/docs/shipcheck-CLI.md](https://github.com/chickenboy-jyc/dsh-agent/blob/master/docs/shipcheck-CLI.md)。
