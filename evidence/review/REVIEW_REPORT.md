# P043 DocCommandLint — T013 独立代码与安全审查报告

- **TASK_ID:** T013 · **PROJECT_ID:** P043 · **SPEC_VERSION:** 1.0.0
- **BASE_COMMIT / HEAD（已核对）:** `37cadec8ebd83b6b9fededf7df65d1868320957f`（`git rev-parse HEAD` 与 `git log` 一致；审查期间工作区无源码改动，`git status` 干净）
- **审查日期：** 2026-12-09
- **审查者：** 独立审查员——全新独立会话的子代理，与 T001–T012 及 T012-FIX-LINT 的构建者不同会话、无共享上下文；审查工种为独立代码与安全审查（不写未核实的模型名称）
- **审查范围：** `doccommandlint/src/` 全部源码（逐文件阅读，非仅 README/测试汇总）、冻结契约（`src/core/types.ts`、`src/config/`、`schemas/`）、`evidence/INTEGRATION_REPORT_T012.md`、全部 14 份任务交付 `handoff/T001/` 至 `handoff/T012-FIX-LINT/RESULT.md`、60 份语料 golden labels 与 oracle 实现
- **审查方式：** 只读审查，未改任何源码；除只读验证命令（typecheck / 测试 / lint / build / oracle 重跑 / 临时目录探针扫描）外未提交任何改动

## 总体结论

**未完成——存在 1 项未解决 P1。** 安全不变量成立（默认扫描 0 执行、0 spawn、0 联网；HTML 转义完整；报告路径已相对化），Precision/Recall 经本人独立重跑复算为 100%/100%，但发现一个**可复现的 P1：registry 合并时 partial 片段的覆盖缺口被丢弃，合并后 registry 被误判为 complete，导致确定性误报**（两个 adapter 各复现一次，见 R-01）。另有 3 项 P2 与 3 项 P3。

- P0：0 项
- **P1：1 项（R-01，需独立修复卡 + 修复后重审受影响文件）**
- P2：3 项（R-02、R-03、R-04，可登记）
- P3：3 项（R-05、R-06、R-07，可登记）

在 R-01 修复并重审通过之前，项目不得宣布 T013 完成；P2 可登记，不阻断。

## 本人独立复算的验收数字（非引用他人结论）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过 |
| `npm run test:run` | 0 | **383/383**（23 文件） |
| `npm run lint` | 0 | 通过（T012-FIX-LINT 的修复生效） |
| `npm run build` | 0 | `dist/cli/index.js` 生成 |
| `npm run verify:release` | 0 | PASS |
| `npx tsx tests/oracle/run-oracle.ts`（本人重跑） | 0 | **TP=131，FP=0，FN=0，Precision=100%，Recall=100%**；行列 330/330；unsupported 19/19；干扰项 61 条 0 泄漏；锚点 16/16；0 条 `DCL-REGISTRY-INCOMPLETE` |

原始输出：`evidence/review/test-log.txt`（与 `handoff/T013/test-log.txt` 同一份）。

## 文件覆盖表（逐文件结论）

### P0/P1 文件

| 文件 | 结论 |
|---|---|
| `src/docs/markdown.ts` | 通过。MDX 只解析不执行：JSX/表达式/ESM 只取源码文本，acorn ESTree 被剥离；MDX 解析失败时不回退到正则扫描，而是记录 `unsupported` 并以普通 Markdown 重解析（`degraded: true`）。行列取自 mdast，未发现位置计算错误。 |
| `src/docs/extract.ts` | 通过，附 1 项 P2（R-03：单段 `/usr` 等被误认为 slash command）。其余：只读 fenced/inline code 节点；`!` 剥离后按文本解析；复杂 shell 一律进 `unverifiable`；非目标 CLI、路径调用、prose 均跳过；`--` 后内容不再作 option。 |
| `src/shell/tokenize.ts` | 通过。纯字符串扫描，无 `eval`/`exec`/`child_process`/shell；变量展开、命令替换、进程替换、未闭合引号、行续接、heredoc、复合命令、可执行位置 glob 均返回不可验证；重定向目标词被丢弃而非当作命令/option。 |
| `src/registry/normalize.ts` | **不通过——R-01（P1）。** 见发现清单。entry 合并的冲突降级逻辑（两 complete 不一致 → partial；partial 加新 option → partial）本身正确；问题在 registry 级：非空 partial 片段的覆盖缺口不降级。 |
| `src/registry/help-parser.ts` | 通过。空快照/报错文本 → `unknown`；无 Usage 行或行不可解析 → `partial`；子命令条目恒为 `partial`（只证明存在、不证明 option 集）；option 钉在快照自身 `scopePath`。`complete` 仅表示“本次解析可信”，由 normalizer 决定 registry 级完整性，符合规格。 |
| `src/registry/manifest.ts` | 通过。先走冻结 zod 校验，再校验语义不变量（targetId 一致、无重复 `(kind, path)`、option `scopePath` == 条目 `path`）；只读不执行。`complete` 主张按维护者断言采信（模块头已说明，最终由 normalizer 合并裁决）。 |
| `src/registry/adapters/gemini.ts` | 通过，附 R-01 的第二复现。只做 `ts.createSourceFile` 静态解析，不加载/不执行 TS 文件；动态 `name`/`altNames`/`subCommands`、命令工厂、顶层调用、跨目录重导出、`.tsx`、重复路径均记 gap 并降级；符号链接不跟随；缺失目录/零命令无 gap 时为 `unknown`。跨文件常量不解析是已记录的 fail-closed 取舍，合理。 |
| `src/registry/adapters/opencode.ts` | 通过，附 R-01 的第一复现。只读 `.md` 文件名与 JSONC 配置内容（`!` shell 块只作文件名，内容根本不读）；符号链接跳过；不读全局配置；递归深度/文件数有上限；registry 恒为 `partial`（内置命令无法从项目树恢复），设计正确——问题出在合并层丢弃了这一 partial 信号。JSON/JSONC 优先级为已记录的 adapter 决定（上游只写“后者覆盖前者”），合理。 |
| `src/compare/commands.ts` | 通过，附 1 项 P2（R-02：slash 引用带的 `--option` 被当作 CLI option 误判）。其余：仅 complete 作用域报确定性 UNKNOWN；partial/unknown/缺失 registry 一律只出一条 `DCL-REGISTRY-INCOMPLETE`（info，unverifiable）；option 只按最深匹配条目自身的 options 检查，有效完整性取 `min(registry, entry)`；别名按路径逐段展开；suppression 要求 reason 且至少一个选择器，命中后替换为 `DCL-IGNORED` 并保留原文与 reason。 |
| `src/compare/index.ts` | 通过。纯 barrel 导出，无逻辑。 |
| `src/docs/anchors.ts` | 通过。只查本地 `.md`/`.mdx` 相对链接 fragment；外部链接、无 fragment、裸 `#`、非 Markdown 目标不管；目标未扫描时静默跳过；GitHub slug 算法（小写、去标点、空格转 `-`、重复标题 `-1`/`-2`）；`registryCompleteness: "complete"` 填法已在 T008 说明（heading 索引对已扫描文档是完整的），合理。 |
| `src/report/json.ts` | 通过。报告内文件路径与 registry 来源路径均对 scanRoot 相对化，逃逸根目录的绝对路径只留 basename；`reference` 原文是被扫文档内容本身（规格 §5.5 要求含原文片段），不属于路径泄漏；metrics 不含 Precision/Recall（生产扫描不伪装指标）。 |
| `src/report/terminal.ts` | 通过。纯文本、无 ANSI；只输出报告内已相对化的字段；摘要与退出码逻辑（`errorCount > 0 → 1`）与规格 §4.2 一致。 |
| `src/report/html.ts` | 通过。全部插值（文本节点、属性值、内联脚本数据）均经 `escapeHtml`（`&`、`<`、`>`、`"`、`'`）；本人用 `<script>alert(1)</script>` 与 `"><img src=x onerror=alert(2)>` / `<svg onload=…>` 探针验证：无任何 payload 标签存活，0 外部资源引用；内联脚本只读 `data-*` 属性并用自带 `esc()` 重建 DOM，不解析内嵌 JSON。 |
| `src/cli/scan.ts` | 通过，附 1 项 P2（R-04：`probeHelp` 已启用配置被静默忽略）。其余：退出码 0/1/2/3 与规格一致；glob 自研子集（`**`/`*`/`?`，`[…]` 按字面处理——T009 已记录）；扫描跳过符号链接与 `node_modules`/`.git`；只写用户指定输出目录；`loadHtmlRenderer` 动态导入失败时回退到明确标注的占位渲染器（当前 T010 已接线，实测走真实渲染器）。 |
| `src/cli/index.ts` | 通过。commander 接线而已；解析错误 → 2，`--help`/`--version` → 0，`registry validate` 不可读 → 3、非法 → 2；`main()` 返回退出码而不直接 `process.exit`（入口守卫除外）。 |
| `src/config/index.ts` | 通过。纯 barrel 导出，无逻辑。 |
| `src/config/load.ts` | 通过。只读 JSON + zod 校验，不 spawn、不联网；`computeConfigHash` 对 key 排序后取 SHA-256，同一逻辑配置哈希稳定。 |
| `src/config/schemas.ts` | 通过。全部对象 strict（未知字段拒绝）；suppression 强制 reason + 至少一个选择器；`probeHelp` 只接受 `false` 或 `{enabled: true, 绝对路径, fixedArgs: ["--help"]}`；`complete` registry 必须 ≥1 来源且 ≥1 命令；报告 `configHash` 限 64 位小写 hex。 |
| `src/core/types.ts` | 通过。冻结契约与计划 §4.1–§4.3 及项目书 §5.3/§6.1/§6.3 逐项一致；未发现私自增加字段或放宽校验（`z.ZodType<T>` 标注使类型与 zod schema 无法无声漂移；`schemas/*.schema.json` 由 zod 派生，同步测试通过）。 |

### 其他已读文件

- `src/report/types.ts`：通过。退出码常量与 `exitCodeForReport`（仅 `errorCount > 0` 得 1）符合规格；`TOOL_VERSION = "0.1.0"` 与 `package.json` 一致。
- `src/registry/index.ts`、`src/shell/index.ts`：通过。纯 barrel；T012 已补 adapter 导出。
- `README.md`：不通过——R-04 相关，仍为 T001 骨架文案（见 P2）。
- `THIRD_PARTY_NOTICES.md`：通过。9 个直接运行时依赖许可与 `package-lock.json` 已安装包逐一核对一致（见“依赖许可”节）；全文 SBOM 标注由 T014 完成，属已计划工作。

## 发现清单

### P1

#### R-01 — registry 合并丢弃 partial 片段的覆盖缺口，合并后 registry 被误判为 complete，产生确定性误报

- **位置：** `src/registry/normalize.ts`（`normalizeRegistry`，registry 级完整性计算）；触发源为 `src/registry/adapters/opencode.ts`（registry 恒 `partial`、条目恒 `complete`）与 `src/registry/adapters/gemini.ts`（gap 文件零条目时片段 `partial`、其余条目 `complete`）。
- **根因：** `normalizeRegistry` 只在两种情况下降级 registry 完整性：(a) 某个合并后条目非 complete；(b) 某个片段零条目且自身完整性 < complete。**非空 partial 片段的覆盖缺口（缺失的条目本身，而非条目内的不完整）不触发任何降级。** 模块头注释称“partial 片段不拉低 registry，因为它留下的 scope 可能被其他片段补上”，但代码从不验证该 scope 是否真的被补上——`loadTargetRegistry`（`src/cli/scan.ts`）在任一片段为 complete 时直接把 claimed 完整性置为 `"complete"`，normalizer 再无从得知缺口仍在。
- **复现 1（OpenCode，/tmp/t013-probe）：** 目标 `opencode`，adapter `opencode`（项目仅含 `.opencode/commands/team/review.md`）+ `registryManifest`（complete，只含 cli root 条目）。文档写 `/init`（OpenCode 内置命令，两个来源中都不存在）。扫描结果：`DCL-SLASH-UNKNOWN`，severity error，confidence `confirmed`，`registryCompleteness: "complete"`，exit 1。**对照：** 仅 adapter（无 manifest）时同一引用正确地只出 `DCL-REGISTRY-INCOMPLETE`（exit 0）；仅 manifest 时报 UNKNOWN 是正确的（manifest 自称 complete）。诊断自身的 `registrySource` 字段甚至同时列出了 caveat 来源（"Built-in OpenCode TUI commands are not covered by this adapter … Registry is partial by design"），与 `"complete"` 自相矛盾。
- **复现 2（Gemini，/tmp/t013-probe2）：** 目标 `gemini`，adapter `gemini`（`help.ts` 静态命令 + `dyn.ts` 动态 `name: makeName()`，adapter 记 gap、片段 partial）+ complete manifest。文档写 `/dyn`。扫描结果同样为 `DCL-SLASH-UNKNOWN` / confirmed / complete / exit 1。
- **影响：** 这是计划 §10 定义的 P1 类别（"partial registry 被误判"）。凡是真实 adapter（非 generic+manifest）与 complete manifest 合并使用的配置，都会把 adapter 未覆盖的命令误判为确定性不存在；且在默认双目标真实 adapter 配置下，slash 判定本已因 opencode 恒 partial 而永远只能是 UNVERIFIABLE，唯一能让 slash 得到确定性判定的路径（补 manifest）恰好就是触发本 bug 的路径。60 份语料未命中，因为语料配置只用 generic adapter + complete manifest，未覆盖 adapter+manifest 合并场景——oracle 100% 对该配置真实，但不覆盖本场景。
- **修复方向（供修复卡参考，不由审查者实施）：** 让片段声明其不完整性的性质：entry 级缺口（可被其他片段的同 `(kind, path)` 条目闭合，如 help 快照的子命令 partial 条目）与 coverage 级缺口（缺失的条目本身，如 opencode 内置命令、gemini 动态命令）必须区分；coverage 级缺口在无明确“已被其他来源闭合”的证明前，必须把合并后 registry 降级到至多 `partial`。最小可行修法：`normalizeRegistry` 在任一非空片段自身完整性 < complete 且其缺口未被证明闭合时降级（需片段提供缺口描述，或保守地一律降级并让 help-snapshot 的子命令场景由条目级闭合证明来豁免）。修复后须补回归测试：上述两个复现场景均应只出 `DCL-REGISTRY-INCOMPLETE`；同时确认 root 快照 + 各子命令快照合并仍可得 complete（不把合法合并也堵死）。

### P2

#### R-02 — slash 引用带的 `--option` 被按 CLI option 误判为确定性错误

- **位置：** `src/compare/commands.ts`（`checkOptions` 对已匹配的 slash 条目同样执行）；`src/docs/extract.ts`（`splitPathAndOptions` 把 slash 后的 `--x` 记为 option）。
- **复现（/tmp/t013-probe3，complete manifest）：** 文档 `/team/review --json` → `DCL-OPTION-UNKNOWN`，error，confirmed。slash registry 条目的 `options` 恒为空数组（两个 adapter 都不产生 slash option），所以 slash 后的任何 `--flag` 在 complete registry 下必然是确定性错误。但 slash 命令接受的是自由文本参数而非 `--option`（Gemini/OpenCode 均如此），`--json` 更可能是参数而非 option。规格 §5.4 的 option 作用域规则针对 CLI 命令，slash 条目本无 option 作用域可言。
- **建议：** slash 引用不做 option 判定（将其后 token 视为参数），或为 slash 条目建立明确的 option 模型后再判定。触发面窄（slash 引用 + `--` token + complete registry），语料无此形状，oracle 不受影响，故定 P2。

#### R-03 — 单段系统路径（`/usr`、`/etc`、`/bin` 等）被误认为 slash command

- **位置：** `src/docs/extract.ts`（`extractFromSlashToken`）。
- **根因：** `FILESYSTEM_ROOTS` 守卫只在 token 含第二个 `/` 时生效（`first.value.includes("/", 1)`）；单段 `/usr` 无第二个 `/`，直接通过 `SLASH_TOKEN_RE` 被当作 slash command。
- **复现（/tmp/t013-probe3，complete manifest）：** 文档行 `` `/usr` `` → `DCL-SLASH-UNKNOWN`，error，confirmed。`gemini -- --bogus`（`--` 后内容不再作 option）与 `gemini config --bogus`（未知命令优先、不级联判 option）经同一探针验证行为正确。
- **建议：** 对单段 token 同样查 `FILESYSTEM_ROOTS`（`/usr`、`/etc`、`/home`、`/var`、`/tmp`、`/bin` 等）。触发面窄（裸单段系统路径须出现在 fenced/inline code 行首或独占 inline code），语料 61 条干扰项无此形状，故定 P2。

#### R-04 — `probeHelp` 是已启用即被静默忽略的配置项；README 同时错误描述其行为

- **位置：** `src/cli/scan.ts`（`loadTargetRegistry` 全程不读 `target.probeHelp`，仅在模块头注释说明“不探测”）、`src/config/schemas.ts` + `src/core/types.ts`（配置接受 `probeHelp: {enabled: true, executablePath, fixedArgs: ["--help"]}`）、`README.md`。
- **事实：** T009 RESULT 明确记录“`probeHelp` 启用时不做探测（不在本卡范围）”，但后续没有任何任务实现探测；T012 报告 §1.4 实测“即使改成 enabled 仍不执行”。于是：用户按文档启用探测后，工具静默地不探测、无警告，相关引用只出 UNVERIFIABLE——安全方向是 fail-closed（从不 spawn，反而更安全），但属于规格 §3.2 来源 #4 的已文档化能力缺失，且配置被接受本身会让用户误以为探测已生效。
- **README：** 仍为 T001 骨架文案（"No extraction, registry, comparison or reporting logic exists yet"），且写明“when explicitly enabled, only runs a configured absolute executable path with the fixed argument `--help`”——与实际行为（永不运行）不符。README 重写属 T014 所有权，故此处只登记、不由审查者改。
- **建议：** 二选一并经 ADR 记录：(a) 实现探测（按项目书 §10.1 约束：`execFile`、`shell:false`、固定 `["--help"]`、短超时、输出上限、最小环境、空 stdin）；或 (b) 在配置加载/扫描时对 `enabled: true` 明确告警“本版本不支持探测，registry 将按 unknown 处理”，并修正 README。定 P2（功能缺口、fail-closed、无误报）。

### P3

#### R-05 — `shell-quote` 是声明了但从未被 import 的运行时依赖

- **事实：** `package.json` `dependencies` 含 `shell-quote@^1.12.0`，`src/` 内无任何 import（T004 RESULT 已记录“自写 lexer，`shell-quote` 依赖未使用”；项目书 §8 允许“shell-quote 或等价纯解析库”，自写属于允许的等价实现）。许可为 MIT，无合规问题，仅为死依赖。建议 T014 清理或在 `THIRD_PARTY_NOTICES.md` 注明未使用。

#### R-06 — `relativizePath` 对 Windows 盘符路径的相对化依赖运行平台

- **事实：** `src/report/json.ts` 的 `relativizePath` 对 `C:\Users\sam\secret.md` 在 Linux 上调用 `isAbsolute` 得 false，直接原样返回 `C:/Users/sam/secret.md`（本人用 tsx 实测）；在 Windows 上则会正确相对化/脱敏。`relativizeRegistrySourceLabel` 另有 Windows 分支，但文件路径分支没有。实际泄漏只在跨平台场景（Windows 风格路径出现在 Linux 运行的报告里）出现，且 `Diagnostic.file` 正常来自本机扫描路径，故定 P3。建议统一用与平台无关的盘符检测。

#### R-07 — glob 不支持 `[...]` 字符类（按字面匹配）

- **事实：** `src/cli/scan.ts` 的 `globToRegExp` 与 `src/compare/commands.ts` 的 `matchesFilePattern` 均把 `[` 当字面字符；T009 已记录为已知限制。`documents` glob 与 suppression `file` glob 中含 `[abc]` 时不按字符类展开。影响面小，定 P3。

## 逐项核对（任务书要求）

### 1. 安全边界

- **默认扫描不 spawn、不执行文档命令：** 通过。`src/` 与编译后 `dist/` 中无 `child_process`/`execFile`/`execSync`/`spawn`/`eval`/`fetch`/`http` 调用（grep 仅命中注释行）；`src/shell/tokenize.ts`、`src/docs/extract.ts` 为纯字符串处理；`src/docs/markdown.ts` 的 MDX 只解析不执行；两个 adapter 只做 `readFile`/`readdir`/`stat` 与 AST/JSONC 解析；T012 的 strace（execve 仅 node 自身）与 fake sentinel 结论与源码一致。`!` shell 块、MDX 组件、复杂 shell 均只作文本处理。
- **`probeHelp` 默认关闭且仅固定 `--help`：** 默认关闭通过（`probeHelp?: ProbeHelp`，缺省即 `false` 等价）；“仅固定 `--help`”的执行路径根本不存在——见 R-04（P2，无执行、无风险，但能力缺失）。
- **HTML 报告转义：** 通过（见 `src/report/html.ts` 结论与探针验证；0 外部资源）。
- **报告路径相对化：** 通过（POSIX 绝对路径逃逸 → basename；registry 来源标签同规则；本人实测报告 JSON 不含测试用的私有绝对路径；仅 R-06 的 Windows 盘符跨平台边角为 P3）。

### 2. 完整性门禁

- **complete/partial/unknown：** 基本通过，但 R-01 证明合并层存在 partial 被误判为 complete 的通道（P1）。单片段场景均正确：partial/unknown 引用只出 `DCL-REGISTRY-INCOMPLETE`，绝无确定性 UNKNOWN（oracle 0 条 `DCL-REGISTRY-INCOMPLETE` 是因为语料双 registry 均为 complete，符合预期）。
- **option scope：** 通过（最深匹配条目自身 options、`min(registry, entry)`、长短同 ID、组合短 flag 按字符展开）；例外是 R-02（slash 无 option 模型却被判 option，P2）。
- **slash 匹配：** 通过（name + aliases、逐段别名展开、跨全部 registry、仅全部 complete 才报 UNKNOWN）；例外是 R-03（单段系统路径误判，P2）。
- **suppression 要求 reason：** 通过（schema 强制 `reason` 非空 + 至少一个选择器；无选择器 suppression 永不匹配）。

### 3. 契约遵守

- **通过。** `src/core/types.ts` 与计划 §4.1–§4.3 及项目书 §5.3/§6.1/§6.3 逐项一致；schemas 全部 `z.ZodType<T>` 标注 + strict 对象，未发现私自增字段或放宽校验；`schemas/*.schema.json` 由 zod 派生且同步测试通过；`ScanReport` 未被 T012 的 `htmlOptions` 接线污染（源码行只在内存与 HTML 中，不进 JSON 报告）。

### 4. 差异化边界

- **通过，无宣称首创。** `README.md` 无 "first"/"首创"/"pioneer" 类表述；源码与文档中 DOCER 仅出现在项目书 §2.3（已承认先例、不主张首创）；`README.md` 未提及 DOCER 或 Gemini #30396——不构成贬低或误述，但 README 整体仍为 T001 骨架（见 R-04）。
- **Gemini #30396：** 项目书 §1.4 已按“草稿 PR issue、证据较弱”如实表述（"提交 PR 前准备的草稿 Issue"、"不是已确认的广泛用户投诉"）；实现中无任何与该 issue 相关的夸大表述。核查通过。

### 5. 依赖许可

- **通过。** 直接运行时依赖 9 个（commander、jsonc-parser、remark-gfm、remark-mdx、remark-parse、shell-quote、typescript、unified、zod），已安装包的 `package.json` 许可与 `THIRD_PARTY_NOTICES.md` 逐一一致（8×MIT + typescript Apache-2.0，均与 MIT 分发兼容）。`npm ls --omit=dev` 得运行时闭包 9 个包，无 MIT/Apache-2.0/ISC/BSD 之外的许可；BlueOak-1.0.0（minimatch 等）与 MPL-2.0（lightningcss 系）只出现在 dev 依赖闭包中，不进入运行时分发。全文 SBOM 由 T014 完成（已计划）。

### 6. Oracle 独立性

- **通过，无虚增。** Golden labels（`tests/golden/labels.json`：330 条引用 = 199 valid + 131 invalid；19 unverifiable；61 distractors；16 anchors）由手写 `labels.spec.json` 经 `build-labels.mjs` 纯文本搜索生成，该脚本不 import `src/`、不运行实现；`oracle.ts` 只用实现跑扫描、再用 `(file, line, column)` 查表比对，不复制实现代码作真值。防作弊设计真实有效：每条提取引用与每条 unverifiable 行都必须有标签、每条 error 诊断必须落在已标注 invalid 引用上、语料中不得出现 `DCL-REGISTRY-INCOMPLETE`；UNVERIFIABLE 仅占 19/330（5.8%）且另行 19/19 全查，不存在“大量 UNVERIFIABLE 充数”；无删除难例的迹象（60 文件、330 引用与 T011 冻结数一致，本人重跑数字与 T011/T012 完全一致）。

### 7. 已记录的偏差是否合理

| 偏差 | 结论 |
|---|---|
| T004：`ExtractionResult.unverifiable → DCL-PARSE-UNSUPPORTED`（冻结 `CommandReference` 无 confidence 字段） | 合理。未改冻结类型，复杂 shell 全部落为 info/unverifiable 诊断，不猜测、不升级、不丢弃；T008 已消费。 |
| T002 ADR-002：ruleId 收窄为 7 值枚举；suppression 强制 reason+选择器；complete registry 须 ≥1 来源与 ≥1 命令；报告 schemaVersion 为字符串、配置/registry 为数字 1；`registrySources` 可为空 | 合理。均与项目书 §5.5/§6.3/§7.2 原文一致或为其直接推论；无放宽。 |
| T006：跨文件常量不支持（只解析同文件 const 绑定） | 合理。跨文件绑定无法解析时记 gap → partial，fail-closed；未伪造完整性。 |
| T007：JSON/JSONC 优先级（jsonc > json > md） | 合理。上游只规定“后者覆盖前者”与项目优先全局，具体文件间顺序为已记录的 adapter 决定，模块头与 handoff 均有说明。 |
| T008：历史示例只能走 suppression | 合理。冻结 `CommandReference` 无 deprecated/history 标记，comparator 不在 raw 文本上做启发式猜测是正确选择；suppression 机制完整。 |
| T010：snippets 可选参数（报告本身不含源码行） | 合理。未改冻结报告契约；T012 已把源码行与 registry 条目透传进 HTML，截图证实真实源码行与别名证据均渲染。 |

## 未复现 / 未采信的既往结论

- T012 报告“无 P0/P1 发现”：不成立——R-01 在 T012 已合并的代码上复现，属集成后仍存在的合并层问题，非 T012 测试造假（其语料配置未覆盖 adapter+manifest 合并场景）。
- T012 报告“`probeHelp` 开启也不探测”：复现确认（代码层面根本无探测路径），但其表述易被误读为“探测功能存在且被正确禁用”；实际是功能未实现，见 R-04。

## 修复卡建议（供协调员派发，审查者不实施）

1. **FIX-T013-R01（P1）：** 修复 `normalizeRegistry` 的 coverage 缺口丢弃问题；回归测试须含本报告复现 1、复现 2 及 root 快照 + 子命令快照合并仍 complete 的对照；修复后重审 `src/registry/normalize.ts`、`src/cli/scan.ts`、`src/registry/adapters/opencode.ts`、`src/registry/adapters/gemini.ts`。
2. **FIX-T013-R02（P2）：** slash 引用不做 option 判定（或建立 slash option 模型）；重审 `src/compare/commands.ts`、`src/docs/extract.ts`。
3. **FIX-T013-R03（P2）：** 单段系统路径守卫；重审 `src/docs/extract.ts`。
4. **FIX-T013-R04（P2）：** `probeHelp` 二选一（实现探测并按 §10.1 约束，或明确告警 + 修正 README）；README 重写并入 T014 时须覆盖本条；重审 `src/cli/scan.ts` 与 `README.md`。
5. **FIX-T013-R05/R-06/R-07（P3）：** 清理 `shell-quote` 死依赖；`relativizePath` 盘符检测平台无关化；glob 字符类支持或文档化（可与 R-04 或 T014 合并处理）。

## 关键文件 SHA-256（HEAD 37cadec，审查时）

```
4ee5afcfd0df261dbbe3b493ad56f646f7d4a4ca29aafffd4021c95b044af42a  src/core/types.ts
2b43cf60d44af9ff37f6990e8d8bf0ef2c6ab0ce19f3e79e8c2e353674500e9e  src/config/schemas.ts
167827eb3fcb2ada202c710efd4893ca5b332dfdbb57eae1b720a8b9fe7ba358  src/config/load.ts
753a1092a314a192e3dfac95cbe76a75749d7aae47c47b7a2b4c4ea4c06ccdf6  src/config/index.ts
21e3281dd27bfe47673f47e4aa6726a80bdcfe1dad15bddeb8c5bbcba78155c6  src/docs/markdown.ts
5a4e60ee37c9f94d60b33a41616a3fc17e11df02e2ff707cda31cdb8ae5ce8b1  src/docs/extract.ts
5e6a61b0c5a7d994aa99dd49004e47c2f469b3bfdfe9e41d98840e8e9c0a3af4  src/docs/anchors.ts
a0d7f761310a7451ad77282d27b996c444bfb2ec47ac431d5842a9759bf72f5e  src/shell/tokenize.ts
b86eb464eae239d3a06ed4fdb39664490b821ad403a9b49314fda241994b5e76  src/registry/normalize.ts
5e56b7eadcc9df815d0ad4ad318a5e67d2812c48005a5f76c25a8ec14e7730ee  src/registry/help-parser.ts
f96874e8750a3d87f327050fb1f3d295ec525894e5e62a45e5ae3afb382307b9  src/registry/manifest.ts
5755022567b3aa20046f45d4f96d70689e3b4d5cde32ef97ff4ef19e90577f6c  src/registry/adapters/gemini.ts
8020a843d8a546adaab7b97cfaeef5a836a8c506c4b39c49bc76aa22e230b9a1  src/registry/adapters/opencode.ts
67d792ece715b8edc08c6a8962bce35db4556447da84606b9a7b9b87e26a2796  src/compare/commands.ts
7469d84eae0d33235679a63b5c35a1029f92844e2fabef364d4c8bbb88bebea5  src/compare/index.ts
cc36a63fa92594bb937fd2b38ccb12263c25db86b56d0a8c4a2d322fcff0fb0a  src/report/json.ts
9aa1ab342fcfd54a62f6d8c6b668cd5aab55faffa0909cf06be082d4a37c6be8  src/report/terminal.ts
c467e4efa7446630e2972a2040d511183d7cdd78dbcf9a989a8e5bdd23e15e4a  src/report/html.ts
d2a561f952010e253966d1e5beac57c581eb1ed897511c4c72d1ed8ba3a78f4e  src/report/types.ts
2a66322e5b6a6c0ca5f707f0666179ddccb1b1a4c7ccdeadf20f5c71b1c52477  src/cli/scan.ts
df3bcfe191bdfacd1179a0963adcee7e315b258969b289cfd204dd5909d86a9a  src/cli/index.ts
31cf2418c7097f364a7fef4f9fa0dc3a7e6f2cf9973c56079c558c775833a07d  package.json
2fdefbc799fc865a5834e28673705cd4742ba584cf741f4cc0be34d64b216e00  package-lock.json
010ab319d665cf49a37f61c358fe15aeb1b41de231681003d5556666efc8ae37  THIRD_PARTY_NOTICES.md
841da07b9e83e4bd10ce6bfa54eb314f5a3194036bb0890dd2159db1736a3816  README.md
```

（注：`src/docs/extract.ts` 与 `src/shell/tokenize.ts` 的 SHA 与 T004 RESULT 记录一致，确认自 T004 后未被改动。）
