# Streamlined 外部库存选卡

## 当前行为（2026-11-27）

用户确认：原生 Streamlined 工作区增加一个合并的 `Transfer / Unassigned` 入口，不拆两个页签；保留原生 Club / SBC Storage。展示当前缓存中的两处球员卡、来源、官方积分及不可选原因，用户勾选后复用现有批次预览和贡献执行链。

每勾一张最多贡献一张。Club 已有同版本时，先贡献 Club 卡，独立确认积分与消耗并写入记录，再将勾选的精确外部副本移入 Club。若又勾了一张同版本，下一批可贡献刚移入的副本。最后一张保留。Club 原来没有同版本时，移入并贡献所选卡。达到目标的这一批仍会补回对应副本，其余选卡留在原处。预览列出实际消耗、积分和移入位置。

若贡献已确认、补回卡片时中断，“核对并恢复”读取回执，用户继续后只处理未完成的移卡和余批。每批独立回读后刷新当前原生 SBC 工作区积分条，完成时重画已打开的挑战详情。可重复挑战展示 EA 确认的当前轮积分。

### 实施步骤

1. 纯选卡模型：精确身份、排除原因、Club 前置依赖与分批；不调用经济 Solver 舍弃用户选卡。
2. Session：只读浏览快照、重新读取后冻结所选材料和依赖；上下文/材料变化时要求重选。共用 execution.prepare / contribute / recover，不增加写 Adapter 或 Journal schema。
3. 页面：合并入口，分页卡片和合规状态，选中汇总与批次预览；关闭/切换释放卡面和临时选择。
4. 单测和离线 Chrome 贯通，完整 verify、生成产物一致性、同步 main 后提交推送。真实账户移动和贡献由用户最后验收。

### 场景矩阵

| 前置/动作 | 预期 | 验证 |
| --- | --- | --- |
| 无 Club 同版本，选择外部卡 | 计划包含所选精确实体，预览不移动 | 单测/离线 Chrome |
| Club 同版本及两张外部副本 | Club 在前，外部逐批；不换成其他版本 | 单测/离线 Chrome |
| Club 前置被锁/主阵容/政策排除或历史预留 | 外部不可选，显示前置原因 | 单测 |
| 已挂牌/售出/状态未知、可交易而仅不可交易开启 | 不可选，显示原因 | 单测 |
| 选择后材料/政策/账号/挑战变化 | 不执行旧选择，重新读取/选择 | 单测 |
| 超过一页，分页、关闭、导航 | 选择可跨页，卡面正确释放，无真实写请求 | 离线 Chrome |
| 执行 Club 及两张同版本外部卡 | 贡献 Club → 确认 → 移入 Transfer → 贡献该卡 → 确认 → 移入并保留 Unassigned | 生产模块合成回归 |
| Club 确认后停止，重建事务并恢复 | 恢复只读；继续时跳过已确认 Club，随后才移外部卡 | 生产模块贯通通过；真实验收待执行 |
| 响应 accepted 但 Club 实体仍在 | unknown，阻止外部移入与重复贡献；精确实体消失后只读恢复，再由新点击继续 | 生产模块贯通通过；真实验收待执行 |
| Club 前置已达目标 | 仅移入并保留与该 Club 卡配对的副本，其余外部卡留在原处 | 规划和执行回归 |
| 准备执行器时关闭/停止 | 不恢复已关闭预览、不准备或执行事务 | Session 单测通过 |
| 桌面/移动端与程序点击 | 分页/固定底部可读，无横向溢出；非可信点击不执行 | 离线 Chrome 通过 |

## 证据边界和恢复点

2026-10-24 开始实施，基线 main 27.0.58 / 66675d8，工作区干净。现有 materializer 已提供外部卡→Club 的精确移动、独立读回和未知恢复；现有 splitter 提供 Club 前置与重复版本跨批。

浏览使用 EA 当前已加载缓存，不代表全库存鲜读；空列表应提示先在 EA 原生转会列表/未分配页加载后返回，不自动重复拉库。Club 的缺失缓存不能作为移入许可，执行仍用原生鲜读最终检查。未核实重复提示或前置卡不可用时停止该卡，不修改保护。

代码实现完成。新增 `src/streamlined/external-selection.js`、独立选择视图及 Session/Panel 接线；共享执行 Adapter、采购、Puzzle/Gallery 和 FSU 源码均不改。恢复从既有冻结计划识别手选外部序列，不新增 Journal 字段。

自动证据：

- 定向 5 文件 / 58 项通过（模型、Session、materializer、Provider、生产贯通），`lint:undef` 通过。
- `tests/workflows/streamlined-external-selection.test.js` 使用生产读取、计划、事务、Journal、Provider、materializer 和 validator/reconciler；只有原生响应、方法 hash 和共享锁为合成依赖，不是服务器实测。
- `scripts/browser-inspection/run.mjs --self-test` 完整离线 Chrome 通过；记录 `artifacts/external-browser-check.log`。新增检查包含保留原生 Storage、27 张外部卡、分页/跨页选择、不可选原因、无写预览、顺序审批、可信点击和卡面资源释放。
- 已目视核对 `artifacts/fc27-browser/streamlined-external-selection-desktop.png` 和 `streamlined-external-selection-mobile.png`。合成卡面不证明真实 EA 卡图可用。
- 升版 27.0.59；完整 `npm run verify` 通过（428 文件、5,172 项），含 952 文件语法检查、lint、配置/架构/FSU patch 与 release 检查、构建及 root/dist/版本一致性。日志 `artifacts/external-full-verify.log`。
- `node scripts/verify-fc27-prelaunch.mjs --browser` 通过（87 文件、1,549 项，全部离线 Chrome 检查通过），日志 `artifacts/external-prelaunch-verify.log`。本轮浏览器也通过新增外部选卡检查；未连接 EA 账号。
- root/dist 27.0.59 字节一致，SHA256 `4358a11f2011b600620dc93393458da6b2491aaf153ae4c2a16cc85d183a90c0`。FSU Local 仍为 26.09.10，源码/生成资产无变化。`git diff --check` 通过。

真实账号仍未操作。需安装精确 27.0.59 构建后验收：原生底部入口布局、真实卡面/不可选原因；先 Club 后外部移入/贡献；目标达到提前停止；手动停止与核对恢复。真实交易/贡献由用户点击。旧 Journal 原样保留，未知回执仍先只读恢复，不能重新选卡覆盖。

当前恢复点：main 27.0.58 / 66675d8 上实现，最终再次 fetch 并确认远程无新增；完整自动检查通过，提交推送 27.0.59。未使用真实账号浏览器、未买卡/移卡/贡献。下一步按上文真实账号场景验收；后续不必为重复自动检查要求用户登录。用户追问的 SBC Storage 为 EA 原生入口，本次保留。

## 27.0.60 验收反馈修正

用户反馈外部入口单独占一行、Transfer 中已到期未售出卡不可选。基线 27.0.59 / b5d5f23，工作区干净。

已核对匿名 EA 11414 公开源码：WorkArea 底部为 `.ut-one-click-sbc-work-area-view--tabs .menu-container`，原生按钮使用 `.ea-filter-bar-item-view`；`isExpired()` 精确判断 EXPIRED，`isSold()` 为 tradeOwner + CLOSED，原生 UNSOLD 区包括 expired 或有效 inactive。现有共享快照仅将 inactive + free 映射为 activeTrade=false，因此 expired 在 Streamlined 被误拦；截图本身未导出实际实体字段，不把代码复现当作现场逐字段证明。

计划：入口移至原生菜单容器并沿用原生按钮类，不注册伪 EA tab、不修改 Club/Storage 选择；只在 Streamlined 的 Transfer 投影认可明确 EXPIRED、本人拥有、无出价且 free 的实体，准备/移动前复用同一投影复核。未知/已售/仍挂牌继续停止，Only Untradeable、保护、Journal 与贡献顺序不改。

验收矩阵补充：原生三个入口同排/同高（桌面、窄屏、底部菜单重建及导航清理）；expired 未售出从读取→选择→预览→Club 前置贡献→移入→贡献贯通；预览后变 active/closed/unknown、有出价、所有权/枚举/state 缺失均不移动；普通 Puzzle/Gallery 共享快照行为不改。先失败复现再修正，完整 verify/FC27 离线 Chrome 后提交推送；真实账号按钮和移卡贡献由用户验收，本轮不发真实写请求。

实现与证据：

- 修正前 3 个回归失败（读取 activeTrade=null、materializer 不能移入、外部选卡生产链不能生成有效计划），其余边界通过；`artifacts/external-feedback-red.log`。不是用账号库存推断结果。
- `fc27-streamlined-read.js` 仅在 Streamlined Transfer 投影补明确到期未售出；材料物化复用此投影，未修改共享快照或写 Adapter。`fc27-streamlined-panel.js` 删除独占行容器，把原生 CSS 类按钮放入原生 menu-container。
- 三文件定向 70 项通过后，补 Only Untradeable/其他 pile 不豁免场景；完整 `npm run verify` 通过：428 文件、5,189 项，含 lint/架构/构建、27.0.60 root/dist 一致性及 FSU 26.09.10 原资产检查，日志 `artifacts/external-feedback-full-verify.log`。
- Streamlined 定向离线 Chrome 通过，含 1280/390 宽下三个按钮同排同高、菜单重建、可信点击及原贡献/市场/恢复界面回归；`artifacts/external-feedback-browser.log`。目视核对 `artifacts/fc27-browser/streamlined-external-native-tabs.png`，使用公开 EA CSS 的合成页面，不冒称真实登录页面。
- 公开原生 auction 方法及合成 expired 行保存在 `tests/fixtures/fc27-streamlined-expired-transfer-2026-10-24.json`；未知/有出价/非本人/非 free 仍不能借此选卡。用户启用 Only Untradeable 时，可交易卡显示对应禁选原因，不自动改变设置。
- FC27 专项 `node scripts/verify-fc27-prelaunch.mjs --browser` 通过：87 文件 / 1,549 项及全部离线 Chrome；`artifacts/external-feedback-fc27-verify.log`。root/dist SHA256 一致：`5ae3cfc92fd9bee5503de7f9cb4512cb7fba7c74e1a66a95599174704c237b35`；`git diff --check` 通过，FSU 源码/资产无变化。

恢复点：代码、完整 verify、FC27 专项及全部离线浏览器完成；fetch 后远程无新提交，提交推送 27.0.60。实际账号布局及截图卡是否具备全部字段仍待更新验收；未登录账号或移动/贡献真实卡。旧 Journal 不清空，未知结果仍先核对恢复。

## 2026-12-02 已确认移卡后再次选择同一实体

12 月 1 日的截图中，Set 220 / Challenge 299 确认了 4,400 分。四次提交前校验都停在移卡恢复，四次核对均只读返回。截图显示待核对 0 张。在旧实现中，此组合对应同一实体曾经确认移入 Club，本次按版本查询 Club 却找不到它。导出内容无法确定当时实体的最终位置。

执行已批准的外部卡方案时，遇到这种历史记录就刷新所选来源。只有 EA 成功返回同一实体、卡仍符合保护条件且再次核对 Club 没有同版本时，才建立本次移动记录。随后仍需核实移入及实际贡献。原位置找不到时面板提示刷新后选卡。真正未确认的移动仍按原记录只读核对。

回归涵盖 Transfer 和 Unassigned 两种来源、同版本不同实体、非实时回复、挂牌状态变化、停止、核对期间出现 Club 同版本，以及成功入库后再次执行的移卡次数。

移卡及提示定向 81 项通过。与当日 Gallery 修复合入同一工作区构建后，全量 6,943 项、FC27 专项 2,058 项及完整离线 Chrome 通过。专用 Chrome 已安装并启用 27.0.129，全文与构建一致，根脚本及 dist 的 SHA256 为 `f4fa3c4370027ac51c685441b1272e7c41334899b5f62aabcdd2dab98dd89460`。账号操作留待用户确认。

## 2026-12-20 已接受的外部卡贡献与取消计划

现场：275/375 从 3,140 增至 4,370 / 5,000，三张卡回执和鲜读均已通过，但页面收尾报 PAGE_PROGRESS_UNVERIFIED，旧记录仍为未决。具体哪个页面字段不一致未记录。后续预览和核对都没有再贡献，外部卡窗口没有取消入口。

实施与验收计划：

- 模拟父集合累计分滞后、计次缺失、已重开页面；部分贡献的精确回执、鲜读分数及实体消失均通过时，保留真实分数并清理库存缓存，不用不可靠的页面统计否定贡献。完成轮次和重置仍需原有证据。
- 两个窗口均可取消旧计划。对本题外部库存未决记录，只读核实后只归档未执行余项，取消不再提交，也不把待补位的卡移入 Club。以 4,370 重新规划，剩余 630。
- 负例：实际分数不符、缺少回执、实体仍在、缓存失效失败、未决移卡/采购、记录或账号/子题切换。不得清除未决证据或允许重复消耗，仍可放弃预览。复用原有身份、排他锁、快照校验和购买预算保护。
- 先跑生产组合回归和界面用例，再做全量离线及构建一致性检查。真实交易与贡献仅由用户验收。

补充 05:55Z：另一题在 05:43Z 被 275/375 的未决记录拦截，75,000 分新方案在 05:54Z 仅供预览。跨题时必须显式标明旧 Set 和子题，按旧题的回执及鲜读核对，不以新题页面代替旧题，也不覆盖新题积分。只允许取消被明确展示且与点击时完全相同的旧库存任务；验证后解除预览限制，重新生成新题方案，不自动执行。

跨题分数漂移的兜底：仅在用户显式取消、旧题有完整 HTTP 200 部分贡献回执、实体鲜读消失、旧题规则匹配、但最新分数与回执不同的情况下，独立留存原未决快照，隔离旧题和涉及实体，仅允许其他题使用无关材料。不得将隔离标成已确认。缺回执、鲜读失败、实体仍在、同题或存储冲突均不启用此兜底。

结果（本地 27.0.141）：部分贡献只在精确回执和鲜读通过后同步子题，父集合统计无可靠依据时不累加；重开页面 ±1 秒截止时间差只用于已接受部分贡献的回读，不改变后续写入期限。主窗口和 Transfer / Unassigned 均提供取消。在其他题点“核对并取消旧贡献”时使用旧题 ID 读取，保留当前题分数；成功后点“生成方案”或“刷新列表”。如果显示已隔离，原题及关联实体仍受保护，不能视作已核实或再次提交。未决买卡和移卡仍走各自恢复。

回归：合成回放最初 7 个失败，离线 Chrome 复现按钮隐藏；新增跨题积分冲突用例先红。最终恢复工作流 17 项、外部窗口离线 Chrome 均通过。首次全量发现无历史时返回 null 的兼容问题，修复后定向 194 项、完整 verify 521 文件 / 7,055 项通过。根脚本和 dist SHA256 均为 `44adb40179fc7fd069af2e792a3b193c9dceea86487f9adfd7b6f3a8929524ee`。未操作实际账户；原账号需重新安装本地脚本后核对。未升版、未提交。
