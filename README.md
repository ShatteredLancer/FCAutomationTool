# FC Automation Tool

27.0.145 新增一键日常和本轮奖励开包时机选择。积分 SBC 核对后仍无法定位旧购卡时，可隔离旧记录，再按最新积分与库存生成方案。[版本说明](docs/releases/27.0.145.md)

27.0.144 市场交易：减少搜索命中到首笔购买的等待，正确识别竞购失败，在任务列表显示最近一次购买或出价结果。[版本说明](docs/releases/27.0.144.md)

27.0.143 修复 Gallery 集合超过 256 时首页计分无法稳定完成的问题。[版本说明](docs/releases/27.0.143.md)

27.0.140 积分 SBC：低于最低买价不查市场，库存不足时可一键纳入转会列表重新预览。[版本说明](docs/releases/27.0.140.md)

27.0.139 积分 SBC：生成方案前核对转会卡的 Club 同版本，跳过冲突并保留已确认积分、已购记录和预算。[版本说明](docs/releases/27.0.139.md)

27.0.136 Gallery 为葡超、土超、墨超和 Barclaysmen 显示 EA 官方图标。新集合按目录条件、EA 数据和已同步卡池识别图标，图片暂缺时显示集合简称。 [版本说明](docs/releases/27.0.136.md)

27.0.135 积分 SBC：恢复后按已确认积分只贡献达标所需的卡，多余卡留在库存。[版本说明](docs/releases/27.0.135.md)

27.0.134 积分 SBC：重新生成会跳过近期限价内已确认无可用挂牌的版本，在原余额内找替代或明确提示。[版本说明](docs/releases/27.0.134.md)

27.0.129 修复积分 SBC 手选外部副本时的重复消耗和贡献后原生积分条停滞。购卡方案遇到缺卡时，可核对并结束旧方案，再按剩余积分重算。[版本说明](docs/releases/27.0.129.md)

27.0.128 修复普通评分 SBC 同时缺周黑和普通卡时不查市场的问题，先给整套补卡方案，再由玩家确认购买。[版本说明](docs/releases/27.0.128.md)

27.0.126 积分 SBC 按多个版本报价与合格库存规划补卡，限价内无货时记住该版本，按剩余积分和预算换卡。[版本说明](docs/releases/27.0.126.md)

27.0.119 支持在 EA Web App 11502 启动市场交易任务。保活失败时显示警告并保留定时任务。出售任务先处理 Transfer List 和 Unassigned，再处理 Club，收到每张卡的挂牌回执后立即继续。[版本说明](docs/releases/27.0.119.md)

27.0.118：普通 SBC 同时卡同联赛下限和俱乐部上限时，先查能补位置的同联赛多俱乐部候选，再查价。锁卡、主阵容、评分保护与节点上限不变。见 [116/176 回归](docs/releases/27.0.118.md)。

27.0.115：兼容已核验的 EA Web App 11502 通知、请求、买卡、移卡和仓库读取版本；积分解题显示库存已读／可用／采用，按原因保留匿名排除汇总。材料与交易保护不变，见 [版本说明](docs/releases/27.0.115.md)。

27.0.114：交易任务支持竞价／立即购买及分评分定价、按评分持续扫描可售卡；补齐未决交易的核对与显式隔离出口，修复挂牌拒绝循环。球员姓名搜索复用 EA 原生控件，移除批量填价。交易保活支持一次原生会话续期；交互式选卡的自动续期仍待接入，建议同账号只保留一个 Web App 会话。保留远程 27.0.111–113 的 Puzzle／SBC 恢复修复，见 [版本说明](docs/releases/27.0.114.md)。

27.0.112：修复共用SBC买家将明确的HTTP403/EA461竞购拒绝误判成全局限流。复用已审查bid分类，跳过该已拒绝挂牌，保留原限价与有界尝试；401、验证码、真限流、未知403及矛盾回执仍停。旧暂停不会自动清除；见 [27.0.112 恢复步骤与验证](docs/releases/27.0.112.md)。

27.0.111：修复“至少10银／俱乐部最多5个”解题卡住。优先扩展必需品质的俱乐部骨架，并联合品质人数与俱乐部总数剪枝；保留原3页、节点上限、材料保护及ad最新交易/画廊逻辑。见 [27.0.111 验证与边界](docs/releases/27.0.111.md)。

27.0.110：Gallery 计分与快速选阵对齐 Enhancer，复用本机首任历史并保留未知区间；分类与 Set 顺序、进度、总分加成和奖励展示同步调整，补齐 NWSL 等图标。详见 [27.0.110](docs/releases/27.0.110.md)。

27.0.108：合并远程 .102–.107 的 Streamlined 恢复与 Puzzle 降本优化，保留本地最终库存替换；修复 Club 前置卡贡献后，外部卡残留重复标记导致的移卡拒绝，并显示实际已确认积分。详见 [27.0.108](docs/releases/27.0.108.md)。

27.0.102：修复同价同品质的概念卡无法优先换成安全库存的问题；保存新方案前，用原剩余节点检查最终混合阵容的库存替换，减少不必要的购卡。材料总价值、完整条件与保护不放宽，已有保存阵容不会自动改变。详见 [27.0.102](docs/releases/27.0.102.md)。

27.0.107：修复材料总值模式找到初解后耗尽节点、跳过降本补搜的问题。在原阶段内留出替代比较预算，优先查询贵材料的同国籍低品质候选，并复用已验证初解；不新增85分禁用线，不提高预算/限价。见 [27.0.107 证据与边界](docs/releases/27.0.107.md)。

27.0.106：Puzzle新默认按「最低材料总价值」比较库存与采购，不再默认只省新增购卡钱。以前已保存的「最低购卡支出」仍保留，设置页及结果提示切换位置；原预算/限价与保护不变，不禁用所有85分卡。见 [27.0.106 验证与切换说明](docs/releases/27.0.106.md)。

**FC27 按正式版本持续开发。** 已发布的 `27.0.0` 资产保持只读且不可覆盖；当前源码版本的能力由生产 manifest 和真实验证记录决定，不再被 27.0.0 的历史发布许可锁定。未完成或待实测的能力会明确标注。

当前 main：**27.0.145**。Puzzle 在国籍上限/同俱乐部最低人数/多联赛同时出现时纠正候选方向；尚未找到可行方案的联合搜索分段扩至 5 万→10 万→20 万，保留阶段进度和取消，锁卡/主阵容与交易保护不变，见 [27.0.100](docs/releases/27.0.100.md)。审核一次后，每 60 秒按原清单重查未买到的卡，至原报价到期；零采购明确显示原因，补足逐卡搜索诊断，不抬价、不自动续期，见 [27.0.99](docs/releases/27.0.99.md)。新增显式 X 帖子导入与 EVO 消息仓：逐卡核价、审核纳入总预算、先持有到固定目标再上架；六小时复核，停止/离页/重载取消监测。另修正有可靠缓存证据的 304 前置读取，不用 304 冒充交易回执，见 [27.0.98](docs/releases/27.0.98.md)。交易台分为投资与执行、候选与线索、观察笔记、设置；生成整批清单时对过期候选最多重新分析一次。严格未发送的旧计划可归档后另审新方案，未决买卖仍保护；只读恢复不再空读清除原因。见 [27.0.97](docs/releases/27.0.97.md)。新增整批投资方案与独立真实交易入口：本轮上限预填 20,000、可调，列出球员、数量、买入硬上限、卖出目标和情景税后收益；可移除候选。审核并明确确认后才买入、转入转会列表并上架；首版最多六个版本各一张，不要求花满，未成交不计盈利、不自动追涨/降价/重挂。X 采集器支持隐藏后台启动、状态与停止，仍只按需采集。旧观察笔记与 Gallery/Puzzle/Streamlined 主流程保持独立。详见 [27.0.95 用法及验证边界](docs/releases/27.0.95.md)、[投资方案合同](docs/TRADING_INVESTMENT_PLAN_ZH.md)和[后台管理](docs/TRADING_INTEL_BACKGROUND_ZH.md)。

[![Verify](https://github.com/ShatteredLancer/FCAutomationTool/actions/workflows/verify.yml/badge.svg)](https://github.com/ShatteredLancer/FCAutomationTool/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

FC Automation Tool 是运行在 EA FC Web App 中的 Tampermonkey 自动化工具。FC27 入口包含传统 SBC 单次事务、Puzzle 解题/概念补卡和 Gallery 浏览与规划；旧季 Rolling、开包、Player Pick、通用交易及 Profile 尚未接入新版入口。

项目优先保证材料和库存安全：身份、材料要求、库存去向或提交状态无法确认时会停止，而不是继续猜测。

> 本项目与 Electronic Arts 无关联，也不受 EA 认可。自动化可能违反服务条款并带来账号风险，使用者自行决定是否运行。

## 安装

需要：

- Chrome 或兼容浏览器
- Tampermonkey
- FSU `26.09`，或本仓库维护的 [FSU Local](FSU_mod/README.md)
- FC27 不要求安装 FC26 Enhancer；新版组合兼容性不能沿用旧季声明

FC27 只读首版：

<https://github.com/ShatteredLancer/FCAutomationTool/releases/download/v27.0.0/FCAutomationTool.user.js>

配套 FSU Local：

<https://github.com/ShatteredLancer/FCAutomationTool/releases/download/v27.0.0/FSU-Local.user.js>

冻结 FC26 正式版 `0.8.60` 仅供旧季历史回退，不应安装到 FC27：

<https://github.com/ShatteredLancer/FCAutomationTool/releases/download/v0.8.60/DailyLoopRunner.user.js>

For current main, install [FCAutomationTool 27.0.145](https://raw.githubusercontent.com/ShatteredLancer/FCAutomationTool/refs/heads/main/FCAutomationTool.user.js). It retains the FC27 installation identity and GM storage, without migrating FC26 Runner/Acceptance journals or approvals. Disable old Runner, Preview, Acceptance and Hot Reload scripts; keep FSU Local **26.09.12**. See [development notes](docs/DEVELOPMENT.md) for installation verification. FSU remains independent. A main update is not a new GitHub Release; `releases/latest` can remain on an older tag.

Tampermonkey 首次显示权限确认时，检查脚本来源、版本和网络域名后再安装。旧的 `FC26 Daily Loop Runner - Validation` 与生产版属于不同脚本；安装生产版前请禁用或删除旧脚本。

已发布 `27.0.0` 面板可刷新目标并只读准备阵容，提交按钮保持禁用。当前传统 SBC 仍在整阵校验通过后确认一次提交；Puzzle 解题点击只授权当前阵容填充保存，购买须独立点击，不授权自动提交。Gallery 的方案生成不买卡、不写 EA 阵容。Settings 可导出最近 300 条脱敏 Gallery 诊断事件用于离线调查。

## 自动更新

正式版通过 GitHub Release 提供。当前已发布的冻结 FC26 使用旧名资产：

- `DailyLoopRunner.meta.js`：现有 FC26 Tampermonkey 版本检查
- `DailyLoopRunner.user.js`：现有 FC26 完整脚本

FC27 使用新名资产；旧 FC26 资产只通过固定版本链接获取，不迁移旧身份：

- `FCAutomationTool.meta.js`：Tampermonkey 版本检查
- `FCAutomationTool.user.js`：完整脚本
- `SHA256SUMS`：发布资产校验和

Tampermonkey 按自身的更新检查间隔读取 `releases/latest`。只有 `@version` 增加且 Release 完整发布后才会更新；也可以在 Tampermonkey 中手动检查脚本更新。

## FC26 历史功能参考

以下快速开始、主要能力、Profile 和第三方网络功能描述的是冻结 FC26 实现，不属于当前 FC27 支持声明。FC27 bundle 不包含这些旧工作流、交易和配置库；旧源及测试保留作回归依据。

### 快速开始

1. 确认 FSU 已加载，并等待 Runner 显示 Ready。
2. 在 `Profile` 中选择 Built-in 或需要的官方/用户 Profile。
3. 在 `Loop` 中选择流程。
4. 根据当前 Loop 设置数量；Daily 和受 EA 限次控制的流程可能不显示数量输入。
5. 第一次运行新配置时，在 Builder 中启用对应 Loop/Profile 的 Dry Run 并检查规划。
6. 点击 `Start`；需要停止时点击 `Stop`，Runner 会在下一个安全点结束。
7. 出错后保持当前 Unassigned 状态，使用 Options 中的 `Save log` 导出完整日志。

## 主要能力

- One-click Daily、Provision、库存耗尽和评分型 Upgrade 工作流
- 只读 Dynamic SBC 扫描和逐 SBC Challenge 缓存
- 动态 Player Pick 与安全材料条件解析
- 动态 My Packs Catalog 和 Batch Open fixed/all 队列
- Unassigned、Storage、Transfer、Club 去向确认和恢复策略
- 可视化 Workflow/Loop Builder、Profile、Draft/Saved/Active 状态
- Rare Gold/Special recap、价格查询和可选 Reward Alerts
- FSU Lock（可选）以及不可交易、联赛、Evolution、高分和特殊卡保护兼容
- Trade Scheduler：受保护的 Buy、Club Listing、Transfer Reprice 和 EA 原生 Re-list All，支持秒级调度、Request Pacing、有限授权、可恢复时间片与跨任务公平执行

详细界面和 Loop 行为见 [用户手册](docs/USER_GUIDE_ZH.md)。`10x85+` 的开包、材料消耗和恢复流程见 [Rolling Loop 使用与流程指南](docs/10X85_ROLLING_LOOP_GUIDE_ZH.md)。Builder 的图示操作见 [Workflow/Loop Builder 中文指南](docs/WORKFLOW_LOOP_BUILDER_GUIDE_ZH.md)。手机、平板和触摸屏布局见 [响应式与触摸界面](docs/RESPONSIVE_UI_ZH.md)。

## 官方 Profile

- `Built-in`：当前内置配置，One-click Daily 运行四个 Daily 阶段。
- `Default`：可编辑、跟随当前内置基线的 Profile。
- `Bronze/Silver Inventory Only`：Daily Bronze、Silver、Common 等铜银材料阶段只使用库存。
- `Daily + Rare Pack Recycling`：四步 Daily 后追加 Rare Pack 回收，优先使用当前 Rare Gold Premium，否则使用 Rare Gold Baseline。
- `Daily + Rare Pack to 5x80+`：四步 Daily 后追加 quantity-first Common Gold Premium 回收，但只允许 Rare Gold 填阵；当前目标是允许不限稀有度金卡的 `5x 80+ Upgrade`。

未修改的官方 Profile 会随新的内置基线安全更新；用户修改过的同字段冲突必须在 Builder 中明确选择保留哪一侧。

## 安全和网络

Runner 不包含遥测。以下功能会按需访问第三方服务：

- FUT.GG、FUTBIN、FUTNext：球员 ID 或价格查询
- ntfy.sh：用户显式启用后的远程 Reward Alert
- GitHub Release：由 Tampermonkey 检查和下载更新

ntfy token 保存在 Tampermonkey 的 GM 隔离存储中，不写入 EA 页面 localStorage。生产 Runner 不具有 localhost 网络权限；本地开发权限仅存在于独立的 Hot Reload 脚本中。

提交前的核心边界包括：材料类型和评分检查、特殊卡限制、protected/locked identity、重复 definition 检查，以及 FSU provisional Club 实体的定向 EA 校验。完整工程约束见 [AGENTS.md](AGENTS.md)。

## 问题反馈

先阅读 [故障排查指南](docs/TROUBLESHOOTING_ZH.md)，再使用仓库的 Bug report 表单。报告中至少包含：

- Runner 和 FSU 版本
- Enhancer 是否启用
- Active Profile 和 Loop
- 起始 Unassigned/Storage/My Packs/SBC 状态
- 完整 Save log，必要时附 FSU diagnostics JSON

上传前删除认证信息和 ntfy token。安全问题按 [SECURITY.md](SECURITY.md) 私下报告。

## 文档

- [Android Companion APK 备用方案（尚未启用）](docs/ANDROID_COMPANION_APK_FALLBACK_ZH.md)
- [用户手册](docs/USER_GUIDE_ZH.md)
- [10x85+ Rolling Loop 使用与流程指南](docs/10X85_ROLLING_LOOP_GUIDE_ZH.md)
- [10x85+ Rolling Loop 设计与实施追踪](docs/10X85_ROLLING_LOOP_IMPLEMENTATION_ZH.md)
- [故障排查](docs/TROUBLESHOOTING_ZH.md)
- [开发与发布](docs/DEVELOPMENT.md)
- [Workflow/Loop Builder 中文指南](docs/WORKFLOW_LOOP_BUILDER_GUIDE_ZH.md)
- [Builder 模型和边界](docs/WORKFLOW_LOOP_BUILDER.md)
- [响应式与触摸界面](docs/RESPONSIVE_UI_ZH.md)
- [Trade Scheduler 设计与实施跟踪](docs/TRADE_SCHEDULER_DESIGN_ZH.md)
- [Trade Scheduler v2 设计与实施跟踪](docs/TRADE_SCHEDULER_V2_DESIGN_ZH.md)
- [Trade Scheduler 操作、安全与故障排查](docs/TRADE_SCHEDULER_OPERATIONS_ZH.md)
- [FC27 一键日常规划与实施追踪](docs/FC27_DAILY_ROUTINE_PLAN_ZH.md)：本轮奖励可选不开包、逐次开包后重算、整轮完成后统一开包。
- [FSU Local 使用说明](FSU_mod/README.md)
- [FSU Club Cache 集成](FSU_mod/FSU_CLUB_CACHE_INTEGRATION.md)
- [重构里程碑](docs/REFACTORING_MILESTONES.md)
- [变更记录](CHANGELOG.md)

## 开发

使用 Node.js 22：

```powershell
npm ci
npm run verify
```

修改 `src/` 后运行 `npm run build`。不要手工编辑根目录生成的 `FCAutomationTool.user.js` 或 `dist/`。贡献规则见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

FCAutomationTool 使用 [MIT License](LICENSE)。FSU 上游和本地修改保留其独立 MIT 声明，详见 [Third-Party Notices](THIRD_PARTY_NOTICES.md)。

