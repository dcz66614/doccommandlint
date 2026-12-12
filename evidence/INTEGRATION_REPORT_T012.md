# P043 DocCommandLint — T012 集成报告

- TASK_ID: T012 · PROJECT_ID: P043 · SPEC_VERSION: 1.0.0
- Base commit: `6ecc196`（T011）
- 日期：2026-12-09
- 工作目录：`doccommandlint/`

## 1. 做了什么（接线，3 项 + 2 个 lint 修复）

### 1.1 Registry barrel 接线（T006/T007 遗留）

`src/registry/index.ts` 新增导出 Gemini adapter（`loadGeminiRegistry`、
`parseGeminiSourceFile`、`GEMINI_COMMANDS_DIR`、`LoadGeminiOptions`、
`ParsedGeminiFile`）与 OpenCode adapter（`loadOpenCodeRegistry`、
`scanOpenCodeRegistry`、`parseOpenCodeCommandsConfig`、
`commandPathFromCommandFile`、`OPENCODE_DEFAULT_TARGET_ID`、
`OPENCODE_COMMAND_DIRS`、`OPENCODE_CONFIG_FILES`、
`OpenCodeAdapterOptions`、`OpenCodeScanResult`）。扫描流水线
（`src/cli/scan.ts`）原先直接 import adapter 模块，未改动其 import
路径；barrel 只做导出接线。新增 `tests/integration/t012.test.ts`
断言两类 adapter 均可从 barrel 导入。

### 1.2 HTML 报告接线（T010 可选参数 → T009 扫描流水线）

- `runScan` 在扫描时收集两份 HTML 专用数据，放进新增的
  `ScanOutcome.htmlOptions`（T010 `HtmlReportOptions`）：
  - `snippets`：全部被扫文件的源码行，键为 `"file:line"`
    （`file` 与 `Diagnostic.file` 同为相对 config 目录的路径）；
  - `registryEntries`：全部已加载 registry 的完整条目
    （`registries.flatMap(r => r.commands)`）。
- `src/report/types.ts` 的 `HtmlReportRenderer` 增加可选第二参数
  `options?: HtmlReportOptions`；`writeScanOutputs` 增加可选第 5
  参数并透传给 renderer；`src/cli/index.ts` 传入
  `outcome.htmlOptions`。
- **报告契约未改**：`ScanReport`（`doccommandlint.report/v1`）未增
  字段；源码行只存在于内存中的 `htmlOptions` 与渲染出的 HTML，
  不写进 JSON 报告（把源码行写进报告本身需另开 ADR，本任务不做）。
- 验证：`tests/integration/t012.test.ts` 用一个含未知 option
  （`gemini config list --bogus`）的临时项目断言：渲染出的
  `report.html` 含真实源码行（`to list every setting.`，仅凭
  reference 文本不会出现）与匹配条目的别名证据
  （`cfg-list-alias`），且不是占位渲染器。语料扫描的真实报告截图
  （`evidence/screenshots/report-detail.png`）在 Chromium 中同样
  显示真实源码行（`/shells` 行高亮）与 registry 证据窗格。

### 1.3 Lint 修复（仅 2 个，均在 `src/registry/adapters/opencode.ts`）

1. `parseOpenCodeCommandsConfig` 的 `targetId` 参数未使用：
   删除该参数（下划线前缀 `_targetId` 仍被本仓规则报错，故删除
   是唯一干净做法），并更新 1 处源码调用点与 7 处测试调用点
   （`tests/registry/opencode/opencode.test.ts`）。无逻辑改动。
2. `scanOpenCodeRegistry` 的 sourceRoot 读取失败重抛未附 `cause`：
   改为 `throw new Error(..., { cause: error })`。
3. 修复后 `tests/registry/opencode|gemini|core` 98/98 通过，
   行为不变；`npx eslint` 在所改 3 个文件上干净。

### 1.4 probeHelp：默认不探测（T009 说明的确认）

- 语料配置（`tests/fixtures/corpus.config.json`）两目标均为
  `"probeHelp": false`；默认扫描不探测。
- 实测：即使把配置改成 `probeHelp: { enabled: true,
  executablePath: <fake gemini 绝对路径>, fixedArgs: ["--help"] }`，
  扫描仍不执行该可执行文件（sentinel 未触发，指标与默认扫描
  完全一致）。与 T009 的说明一致：本任务不执行探测。

## 2. 全量结果

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm ci` | 0 | clean install 成功 |
| `npm run typecheck` | 0 | 通过 |
| `npm run test:run` | 0 | **383/383**（23 文件；379 既有 + 4 新增 T012） |
| `npm run test:coverage` | 0 | statements 87.69%、branches 77.64%、functions 93.79%、lines 89.44% |
| `npm run test:e2e` | 0 | **7/7**（Playwright，含零外部请求断言） |
| `npm run build` | 0 | `dist/cli/index.js` 生成 |
| `npm run verify:release` | 0 | PASS（T001 stub checks） |

原始日志：`evidence/test-logs/acceptance-part{1..5}.log`、
`evidence/test-logs/oracle-rerun.log`、
`evidence/test-logs/security-regression.log`。

## 3. Precision / Recall 复算（oracle 独立重跑）

`npx tsx tests/oracle/run-oracle.ts`（exit 0，`passed: true`）：

- 扫描：60 文件，提取引用 330 条，扫描退出码 1（存在确定性错误，符合预期）
- **TP = 131，FP = 0，FN = 0**
- **Precision = 100%**（门槛 ≥95%），**Recall = 100%**（门槛 ≥95%）
- 行列定位：330/330（100%）
- Unsupported 语法：19/19 判为 `DCL-PARSE-UNSUPPORTED`（unverifiable），无一误判为确定性 UNKNOWN
- 干扰项：61 条，0 泄漏
- 内部锚点：16/16
- 完整性：0 未标注提取引用、0 未标注 unverifiable 行、0 非预期 error 诊断、0 `DCL-REGISTRY-INCOMPLETE`

与 T011 的数字完全一致（TP 131 / FP 0 / FN 0）。

## 4. 安全回归结论

| 检查 | 方法 | 结果 |
|---|---|---|
| 文档命令执行 0 次 | fake `gemini`/`opencode` 可执行文件放 PATH 首位并监听 sentinel；60 份语料默认扫描 | **sentinel 未触发（ABSENT）**；扫描 exit 1，60 文件 / 330 引用 / 131 error / 4 warning / 19 unverifiable |
| 默认扫描子进程 0 次 | `strace -f -e trace=execve` 跟踪整棵进程树 | **execve 仅 1 次**（node 自身启动），无子进程 |
| 默认网络访问 0 次 | `unshare -rn`（无网络命名空间）重跑同一扫描；另有代码审计 | **诊断逐项相同**（JSON diagnostics 完全一致，configHash 一致）；exit 1 相同 |
| probeHelp 开启也不探测 | 配置改 `probeHelp: enabled`，executablePath 指 fake gemini | **sentinel 未触发**，指标与默认扫描一致 |
| MDX 不执行 | 既有测试套件（`tests/security/no-exec`、MDX fixture）全量通过 | 通过（383/383 内含） |
| HTML escape | 既有 XSS fixture（`tests/report/html`）+ e2e 零外部请求 | 通过（7/7 e2e；截图页 0 外部请求、0 页面错误） |
| 静态审计 | grep `child_process\|execSync\|spawn\|execFile\|fetch(\|node:http\|eval(`（排除文档注释行） | **0 命中**：`src/` 内无 spawn/exec/fetch/http/eval 调用 |

**结论：默认扫描不 spawn、不联网、不执行文档命令；安全不变量（项目书 §10）成立。**

## 5. 已知限制 / 未解决的问题

1. **全仓 `npm run lint` 仍有 5 个错误，不在 T012 授权内。**
   位置：`tests/oracle/build-corpus-manifest.mjs`（3 个 `no-undef`：
   `Buffer`、`console`）与 `tests/oracle/build-labels.mjs`
   （2 个 `no-undef`：`console`、`process`）——T011 的文件，
   eslint 配置只给 `scripts/**/*.mjs` 配了 node globals，
   `tests/oracle/*.mjs` 未覆盖。T012 只被授权修 opencode.ts
   的 2 个错误，故未碰这些文件。`npm run lint` 不在 T012
   验收命令清单内（7 条验收命令全部通过）。建议协调员另派
   任务（修 eslint 配置的 `files` 覆盖或给这两个脚本加 globals）。
2. **无 P0/P1 发现。** 集成中未发现核心算法问题，未开修复任务。
3. 报告本身不含源码行的问题已由本次接线解决（`htmlOptions` 透传）；
   若后续要把源码行写进 JSON 报告，需另开 ADR 改 schema（T010
   已说明，本任务不做）。
4. HTML 报告为单文件离线页；截图在 `evidence/screenshots/`：
   `report.html`（146,505 B）、`doccommandlint.json`、
   `report-overview.png`（全页）、`report-detail.png`
   （点击首条诊断后的详情窗格）。

## 6. 关键文件 SHA-256（提交后以 RESULT.md 为准）

- `evidence/screenshots/report.html`：`5a3e887b5753a26187872ac1fec92079ad8156e441732b364a1ac2044efb6dae`
- `evidence/screenshots/doccommandlint.json`：`6265f7f7fc0c0c92c21c613105193961c9257b7a38817f9ccf4122e328b69e52`
- `evidence/screenshots/report-detail.png`：`2cec63534a1793d8237abc46cc2e34dbcd806fe956ee672ee1c5428179cc38af`
- `evidence/screenshots/report-overview.png`：`8d492325821249be3933eb07ce60d3f5098d8dae2e39343b53de5cd7d6527885`
