# P043 DocCommandLint — T013-REVIEW 重审报告

- **TASK_ID:** T013-REVIEW · **PROJECT_ID:** P043 · **SPEC_VERSION:** 1.0.0
- **HEAD（已核对）:** `894f52c1dbafedaed659f52f196cfbf794c3f540`（`git rev-parse HEAD` 与 `git log` 一致；重审期间工作区无源码改动，`git status` 仅有 `evidence/review/` 下的未跟踪文件）
- **修复 base：** `37cadec`（T013 审查时 HEAD）；修复提交 `e3a842a`（FIX-T013-R01-R04）+ `894f52c`（FIX-T013-TIMEOUT，仅测试超时）
- **重审日期：** 2026-12-09
- **重审者：** 独立重审员——全新独立会话的子代理，与构建者、修复者不同会话、无共享上下文
- **重审方式：** 只读重审，未改任何源码、未提交任何改动；除只读验证命令（typecheck / 测试 / lint / build / oracle 重跑 / 真实 CLI 探针扫描）外未做任何写操作

## 总体结论

**重审通过。** R-01（P1）已关闭：两个复现场景均只出 `DCL-REGISTRY-INCOMPLETE`（exit 0），合法 help-snapshot 合并未被堵死；R-02/R-03/R-04 修复正确；全量测试 404/404、oracle Precision/Recall 仍为 100%/100%（≥95% 门槛）；未发现新 P0/P1。

- P0：0 项
- P1：0 项（R-01 已关闭）
- P2：0 项未关闭（R-02、R-03、R-04 均已关闭）
- P3：0 项新发现；R-05/R-06/R-07 仍为已登记的已知限制，未修（符合任务书）

## 本人独立复算的验收数字（非引用修复员结论）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过 |
| `npm run lint` | 0 | 通过 |
| `npm run test:run` | 0 | **404/404**（24 文件；基线 383，新测 21 例） |
| `npm run test:e2e` | 0 | **7/7** 通过 |
| `npm run verify:release` | 0 | PASS |
| `npm run build` | 0 | `dist/cli/index.js` 生成（重审探针即用此构建） |
| `npx tsx tests/oracle/run-oracle.ts`（本人重跑） | 0 | **TP=130，FP=0，FN=0，Precision=100%，Recall=100%**；行列 330/330；unsupported 19/19；干扰项 61 条 0 泄漏；锚点 16/16；failures 为空 |

TP 由 131 变为 130 是 R-02 语义变更的直接后果（valid 199→200、invalid 131→130），不是漏检：见“Golden label 变更核对”。

原始输出：`evidence/review/test-log-rereview.txt`（全量命令原始输出与退出码）；探针原始输出：`evidence/review/REVIEW_REREVIEW_LOG.txt`（探针脚本 `evidence/review/run-rereview-probes.sh`）。

## 逐项复核结果

### R-01（P1）— registry 合并丢弃 partial 片段覆盖缺口 → 已关闭

**代码复核（`src/registry/normalize.ts`）：** 修复与审查报告建议的最小可行修法一致，且为保守版。`normalizeRegistry` 新增第三段降级：任一非空且自身完整性 < complete 的片段，若其缺口未被证明闭合，合并后 registry 降级到至多 partial，并记一条 coverage gap note。闭合证明（`fragmentGapClosedByMerge`）只认条目级、只认 help-snapshot 片段：

- (a) 片段全部 sources 的 kind 均为 `help-snapshot`——已核对真实生产者：`help-parser.ts:385` 的 source kind 确为 `"help-snapshot"`；两 adapter 的 source kind 分别为 `"source-ast"`（gemini）与 `"opencode-config"`（opencode），永不满足豁免条件，无法冒充；
- (b) 至少一个非 complete 条目；
- (c) 全部非 complete 条目在合并后变为 complete；
- (d) `sources[].detail` 不含两类覆盖型缺口记录——已核对 `help-parser.ts` 实际产出的文案与豁免检查逐字匹配：`"no Usage: line found; cannot confirm which command this snapshot covers"`（:274）与 `"line N: unparseable command line: …"`（:340）；`"unparseable option line"`（:324/:330）是条目级的，不阻止豁免，与修复说明一致。

`src/cli/scan.ts` 的 claimed 逻辑未动（`git diff 37cadec e3a842a` 中无 claimed/weakest 相关改动）：任一片段 complete 即 claim complete、由 normalizer 裁决降级——这是 help 合并仍能 complete 所需的设计，改成 weakest 会堵死合法合并。审查报告点名的 `loadTargetRegistry` 问题根在 normalizer 丢弃缺口，不在 claimed 计算；修复员的判断正确。

**本人用真实构建 CLI 重跑审查员的原探针（`/tmp/t013-probe`、`/tmp/t013-probe2`，探针文件未动，沿用其原 `.doccommandlint.json` 合并配置）：**

| 场景 | 修复前（T013 原 `out.json`） | 重审实测（HEAD 构建） |
|---|---|---|
| 复现 1：opencode adapter + complete manifest，`/init` | `DCL-SLASH-UNKNOWN` / error / confirmed / complete，exit 1 | 仅 `DCL-REGISTRY-INCOMPLETE` / info / unverifiable / partial，**exit 0**；`/team/review` 无诊断（referencesExtracted 2） |
| 复现 2：gemini adapter（动态 name）+ complete manifest，`/dyn` | `DCL-SLASH-UNKNOWN` / error / confirmed / complete，exit 1 | 仅 `DCL-REGISTRY-INCOMPLETE` / info / unverifiable / partial，**exit 0** |

**对照（均用真实 CLI 重跑，确认合法合并未被堵死、无回归）：**

| 对照 | 结果 |
|---|---|
| 仅 adapter（`cfg-adapter-only.json`） | 行为不变：`/init` 仅 INCOMPLETE，exit 0 |
| 仅 manifest（`cfg-manifest-only.json`） | UNKNOWN 仍正确：`/init` 与 `/team/review` 均 `DCL-SLASH-UNKNOWN` / confirmed / complete，exit 1（两者都不在只含 cli root 的 manifest 中，报两条是正确的） |
| root 快照 + 各子命令快照合并（自建 `/tmp/t013-rr-ctrl`，与修复测试同构） | 仍为 complete：`gemini config --json` 无诊断；`/bogus` 正确报 `DCL-SLASH-UNKNOWN` / error / confirmed / complete，exit 1 |

**单元测试复核：** `tests/registry/core/normalize.test.ts` 新增 9 例，覆盖 opencode 式降级、gemini 式零条目缺口降级、adapter 片段即使条目闭合也不豁免、manifest 片段不豁免、help 快照豁免、`unparseable command line` 不豁免、`no Usage line` 不豁免——与代码的三段降级逻辑逐一对应，全量通过。

**结论：R-01 关闭。**

### R-02（P2）— slash 引用带的 `--option` 被按 CLI option 误判 → 已关闭

**代码复核：** `src/docs/extract.ts` 的 `extractFromSlashToken` 只取前导裸词作扩展路径，`options` 恒为 `[]`；`src/compare/commands.ts` 的 `compareSlashReference` 命中已知 slash 条目后直接返回 `[]`，不再跑 `checkOptions`（纵深防御：即使引用自带 options 也不判）。CLI 引用的 option 检查路径（`checkOptions` 仍由 CLI 分支调用）完全不受影响。

**本人重跑审查员原探针 `/tmp/t013-probe3`（complete manifest，真实 CLI）：** `/team/review --json` 无诊断；`gemini -- --bogus` 无诊断；`gemini config --bogus` 仍正确报 `DCL-CMD-UNKNOWN`（error/confirmed/complete，exit 1——未知命令优先、不级联判 option 的行为未变）。全探针仅 1 条诊断，exit 1 完全由真实错误导致。**已关闭。**

### R-03（P2）— 单段系统路径被误认为 slash command → 已关闭

**代码复核：** `src/docs/extract.ts` 的 `FILESYSTEM_ROOTS` 守卫去掉了“须含第二个 `/`”的条件，单段 token 同样查表；多段路径行为不变（`includes(".")` 与 `SLASH_TOKEN_RE` 检查在前）。守卫表含 usr/bin/sbin/home/etc/opt/var/tmp/root/dev/proc/sys/boot/lib/lib64/mnt/media/srv/private/System/Library/Users/Applications/Windows，覆盖审查报告列举的全部单段。

**本人重跑原探针 `/tmp/t013-probe3`：** 行内 `` `/usr` `` 不再被提取——`referencesExtracted` 由修复前的 4 变为 **3**，且无 `DCL-SLASH-UNKNOWN`。另有单元测试覆盖 `/etc`、`/bin`。**已关闭。**

### R-04（P2）— `probeHelp` 启用即静默忽略 → 已关闭（选 (b)，ADR-003）

**代码复核：** `src/cli/scan.ts` 的 `runScan` 在配置加载后对每个启用 `probeHelp` 的目标产生一条警告（`ScanOutcome.warnings` 新增字段，内部类型、非冻结报告契约）；`src/cli/index.ts:93-94` 打印到 stderr；`writeScanOutputs` 在 table 报告正文前携带同一条警告。冻结 JSON 报告 schema 无 warnings 字段，故 JSON 内不嵌警告——ADR-003 明确写明这是故意的。警告不改变退出码；`probeHelp: false`/省略时无警告。

**本人用真实 CLI 验证（自建 `/tmp/t013-rr-r04`，probeHelp enabled + 一个真实错误 `gemini --bogus`）：**

- stderr 含警告：`doccommandlint: warning: target "gemini": probeHelp is enabled, but this version does not run --help probing (ADR-003): the configured executable is never started, …`；
- table 报告正文前携带同一条警告；
- 退出码仍为 1（由真实的 `DCL-OPTION-UNKNOWN` 导致，警告未改变退出码）；
- JSON 报告中无 `probeHelp`/`ADR-003` 字样（仅 `warningCount` 指标键——属原有 metrics 字段，非警告嵌入），与 ADR-003 的“故意不嵌”一致；
- `probeHelp` 省略的对照（`/tmp/t013-probe3`）stderr 为空，无警告。

**“永不探测”复核：** `src/` 全量 grep 无 `child_process`/`execFile`/`execSync`/`spawn` 调用（命中仅为注释行），与 T013 的安全边界结论一致；告警文案“可执行文件永不启动”属实。

**ADR-003 合理性：** 决策记录完整——背景（自 T009 起无探测实现、T012 实测确认）、二选一及选 (b) 的理由（默认不 spawn 的安全边界优先；实现探测需一整套新门禁与测试；未来实现须先修订 ADR 并按项目书 §10.1 全部约束执行）、后果（schema/类型/默认值不变；README 修正交 T014，第 4 条已明确要求）。选 (b) 与项目书 §10.1、计划 §10 的安全不变量一致，且 R-04 本身定级 P2（fail-closed、无误报），不实现探测是合理取舍。**已关闭。** 唯一遗留：README 仍为 T001 骨架文案且含“启用即运行”的错误表述——属 T014 所有权，ADR-003 第 4 条已明确交接，不计为本重审的新发现。

## Golden label 变更核对（R-02 语义变更的直接后果，非凑分）

- `git diff 37cadec e3a842a -- tests/golden/labels.spec.json`：仅 1 行语义变更——`/memory show --bogus` 由 `unknown-option` 改为 `valid`；其余 26 条 `unknown-option` 全部为 CLI 引用（本人逐条核对：26 条 raw 均不以 `/` 开头，无 slash 引用），不受 R-02 影响。
- `labels.json` 的 diff 仅为该条期望 + 因语料 prose 多一行导致的行号平移（4 条同文件标签行号 +1）；`tests/fixtures/docs/19-slash-invalid-alias-option.md` 的 prose 已同步修正（原句“has no `--bogus` option”与新规则矛盾，现写明 `--bogus` 是自由文本参数）。
- 总数仍 330（valid 199→200、invalid 131→130：unknown-slash 67、unknown-command 37、unknown-option 26）；`labels.json` 由独立的 `tests/oracle/build-labels.mjs`（不 import `src/`）重新生成，`CORPUS.md` 同步重建。
- 另有 1 处单元测试期望随 R-02 更新：`tests/extract/extract.test.ts` 中 `/project/my-cmd --flag` 的 options 由 `[{name: "--flag"}]` 改为 `[]`——该断言直接描述被修复改掉的旧行为，非删除断言。

**结论：该 label 变更确为 R-02 语义变更的直接后果，范围恰好 1 条，无凑分。**

## 修复范围核对

- `git diff 37cadec 894f52c --stat`：共 15 个文件，全部在任务书列出的受影响范围内（5 个源码文件 + ADR-003 + 4 个测试文件 + golden 3 件 + fixture 1 件）；**无规格文件、无其他源码文件改动**。
- `src/registry/adapters/opencode.ts`、`src/registry/adapters/gemini.ts` 未改（与修复说明一致；缺口描述复用已有的 `sources[].detail`，无需新字段）。
- 关键文件 SHA-256 与修复员 RESULT 记录一致（normalize/scan/commands/extract/index/ADR-003/labels 全部一致；仅 `tests/integration/fix-t013.test.ts` 因 TIMEOUT 提交的 30s 超时而不同，属预期），见 `handoff/T013-REVIEW/RESULT.md`。

## 新发现清单

无新 P0/P1/P2/P3。另记两点观察（非发现、不阻断）：

1. R-04 的 table 报告警告走 stdout（与 table 正文同一流），stderr 另有一份——符合修复说明，CLI 的 `--format table --out` 组合下警告仍可见，无问题。
2. `tests/integration/fix-t013.test.ts` 的 R-04 真 CLI 测试在重跑时耗时约 4.3–4.9s（TIMEOUT 提交记录），30s 上限留有余量；本次全量 404/404 一次通过。

## 未复现 / 未采信的说明

无。修复员 RESULT 中的全部回归断言均已由本人用真实构建 CLI 或全量命令独立重跑验证，未发现与之一致性相悖的结果。

## 关键文件 SHA-256（HEAD 894f52c，重审时）

```
e0a6d9e9829cc4833b1aea24021ec5f34c955f50ca2ecf5b87f70271706d1b37  src/registry/normalize.ts
d37464659212137025c0a334d7b1a4a93e4320b0128bd1e5022866b4e6f11dd3  src/cli/scan.ts
201194816f4a15f027398bf9b59a0b9831854c7119991e18c0263554abe03aa1  src/compare/commands.ts
1298cf28c9dd3eaaeecd04cdbda3fe5e5c4c217cc4c4cb680c6491b4a0b4d327  src/docs/extract.ts
f39d73f544b145395b3fa6416aa81700ec0c8d7b19a9631181190ac369a8c527  src/cli/index.ts
85c71c51eee0f515e607b396bb91dee2822bbe6aecfaacdcf151b9345a3c0ef4  docs/adr/ADR-003.md
782eb97ae832ae1381f4e6d9b686c0c9356590533738af018defe065a34ac3a7  tests/integration/fix-t013.test.ts
ef524223ac07226d4a7d5e8e27a9434a0b1c5572d6d2d7025a8befdad6ec158b  tests/registry/core/normalize.test.ts
6415c749a3968ca1d81aa8a1e233c85190631bf3022248357dff9d7358e6f697  tests/compare/commands.test.ts
c1506b6622f05249272d385c7e96dc679ff74426f1198cd88810a78ea74eb391  tests/extract/extract.test.ts
fb37b2e2cfecf4ea205e968fb6abb236492e68af232140e27452f21c0d5790d8  tests/golden/labels.spec.json
7ce12e1df3a4ca06f8a3fc8275e5b5376ff25e980b62cf3b41f2c7c2340a2663  tests/golden/labels.json
```
