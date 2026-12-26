# Sevqo 代码审查与修复

审查日期：2026-10-14。依据用户提供的 Agent 记录与当前本地源码。

## 判断

这是一个具备实际推理、索引和检索链路的桌面原型。Rust 引擎、SQLite、Python sidecar 与 Tauri 前端的职责划分较清楚，也已有真实模型评测和冒烟测试。但此前的验证主要覆盖引擎，遗漏了桌面任务生命周期、媒体文件名检索、筛选与增量更新等路径，不能据此判定完整应用已完成。

## 已修复的问题

| 优先级 | 原问题与触发条件 | 本轮修复 |
| --- | --- | --- |
| P1 | 桌面全量和增量索引处理完文件后，仍持有 Indexer 的进度发送端；`join()` 永远等待转发线程退出，任务一直占用运行标志。 | 在等待转发线程前释放 Indexer 和所有发送端；任务运行标志用 RAII guard 管理，错误和线程启动失败也会释放。 |
| P1 | 推理请求失败或批次取消后，文件停在 `indexing`，本次运行无法再次取到它；连续错误还可能被报告为成功结束。 | 未完成的文件自动返回 `pending`；连续推理失败返回错误；向量写入并刷新后才发布 Done 状态。 |
| P1 | 文本模式扫描只标记文档/代码，却对整个目录执行清理，会删除已有媒体索引。遍历错误也可能被当成文件删除。 | 扫描标记所有已启用类型，处理模式仅决定本轮处理哪些类型；扫描不完整时保留未见记录。 |
| P1 | 图片、视频和无正文文档没有 FTS 文件名记录，输入准确文件名也可能搜不到。 | Done 时补元数据 FTS；打开旧索引时补缺失记录，保留现有正文和向量。 |
| P1 | 停用目录仅停止监听，关键词、语义及最近文件仍可返回该目录内容，待处理队列也未排除它。 | 所有检索通道与工作队列统一限制为已启用目录。 |
| P1 | 语义候选未应用目录、大小和时间筛选；文档和代码共用 chunk 类型导致类型筛选混淆。空输入与媒体查询在前端还会丢掉筛选。 | 在语义打分前应用完整文件筛选；空输入和媒体查询传递同一筛选条件。 |
| P1 | 监听器收到重命名/目录变动的 NeedsRescan 却不扫描；索引忙时丢掉 dirty 状态；一轮 64 个文件后不继续；排除目录规则也未用于监听。 | 暂存变更，空闲后统一处理；执行必要重扫；分批排空；扫描与监听共用排除规则。 |
| P1 | 保存 Python 路径、线程数或维度只修改设置 JSON，仍使用旧 Client；首启配置解释器后无法立即使用。 | 相关配置变化时重建推理 Client 并刷新状态；维度变更保护现有向量；运行中的索引/维护操作互斥。 |
| P1 | 视频采样允许约 0.6 秒间隔，却按采样数量提前退出，默认 16 秒窗口只覆盖前约 10 秒；非零 start 的隐式结束时间也计算错误。 | 根据时间戳按目标 fps 采样，遍历到窗口结束后统一限帧；隐式 end 使用绝对时间。 |
| P1 | 压缩向量原地截断文件，与正在读取的 mmap 冲突，可触发 SIGBUS；视频重建还会删除向量映射并复用尾部行号。 | 压缩写到临时文件后替换；应用内维护与搜索互斥；数据库重映射使用事务；旧视频向量保留墓碑。 |
| P1 | 视频 Range 的大后缀请求不受 8 MiB 限制，可能一次分配整部视频；倒序范围可能触发长度下溢。 | 后缀与普通请求统一限流，拒绝零长度/倒序/非法结束值，并使用饱和加法。 |
| P1 | 手动模型校验会删除校验失败的权重，包含用户通过环境变量指定的目录；同尺寸损坏文件又会被下载器当缓存跳过。 | 校验只读并保留文件；校验失败后清除就绪状态；下载时核对已有记录的校验和，成功下载后替换损坏副本。 |
| P2 | 默认自动线程数 0 被设置表单拒绝；轮询每隔数秒用新对象覆盖未保存的草稿；模型仓库字段可编辑但实现固定使用一个仓库。 | 接受 0；草稿只在打开设置时初始化；固定仓库字段只读，后端拒绝不支持的仓库。 |
| P2 | 关闭图片/视频后，自动索引永远走文本模式，文档无法获得语义向量；模型到齐后旧文本记录也不自动补向量。 | 模型可用就执行 Full 模式；完整索引前将缺失向量的 Done 文件重新排队。 |
| P2 | 拖入媒体后，之前排队的文本防抖查询仍会执行并覆盖媒体结果。 | 主窗口与悬浮框按当前查询意图决定是否执行延迟文本查询。 |

## 验证

新增 20 项回归测试。最终验证通过，完整输出保存在 [.research/review-2026-10-14-xu7bxik8](/Users/guofeng/Code/solo/Sevqo/.research/review-2026-10-14-xu7bxik8/summary.txt)。

| 验证 | 结果 |
| --- | --- |
| Rust 引擎 `cargo test -p sevqo-engine --lib` | 92 通过，0 失败 |
| 桌面壳 `cargo test -p sevqo-desktop --release` | 11 通过，0 失败，1 忽略；主程序及文档测试退出 0 |
| 前端 `npm run typecheck` 与 `npm run build` | 通过；使用 bundled Node v24.19.0，Vite 成功构建 55 个模块 |
| Python 视频采样回归 | 4 通过，0 失败 |
| 真实模型端到端 smoke | 15 通过，0 失败，`SMOKE OK`；MPS/bfloat16/512 维，17 个素材、21 个向量、3 个视频切片 |
| 补丁格式 `git diff --check` | 通过 |

被忽略的测试需要正式发布脚本生成的签名更新包，本轮没有把它计入通过项。第一次桌面文档测试遇到共享 target 的 rlib 缺失，停止并发编译后完整复验通过。系统默认 Node 14 不满足项目要求，其 Vite 错误即使退出码为 0 也不算成功；使用 bundled Node 后确认实际生成了 HTML、CSS 和 JS 产物。

## 尚未完成的产品范围

- 打包版仍依赖用户自行配置装有 torch 等依赖的 Python；内嵌 sidecar 源码并不等于独立运行时。
- 移动端尚未实现。CPython sidecar 无法直接作为 iOS 的交付方案。
- 本轮没有完成 Windows/Linux 真机验证、十万级素材压力测试或打包后 GUI 全流程验收。
- Sevqo v0.1.2 已于 2026-10-14 21:27（北京时间）发布到 [GitHub Release](https://github.com/misswell/Sevqo/releases/tag/v0.1.2)。tag 指向发布提交；GitHub Actions 前端和 Rust 验证成功，本机负责签名、公证、打包与发布。
- 2026-10-15 起发布路径切到 GitHub Actions：仓库变量 `RELEASE_PROVIDER=github`，签名、公证、装订、更新包与 Release 全在 runner 上完成，推 `v*` 标签即发版，不再依赖本机的钥匙串；本机两个脚本降级为离线兜底。CI 的 `latest.json.notes` 与 Release 正文改读 `RELEASE_NOTES.md`，与本机路线同一个来源。
- Sevqo v0.1.3 已于 2026-10-15 23:58（北京时间）发布到 [GitHub Release](https://github.com/misswell/Sevqo/releases/tag/v0.1.3)，是第一个完全由云端发出的版本（run `38762869057`：双架构构建 → Developer ID 签名 → Apple 公证 → 装订 → minisign 更新包 → `latest.json` → Release）。Apple 侧两条 `Sevqo_v0.1.3_macos_*.dmg` 都 `Accepted`；`releases/latest/download/latest.json` 回读为 `0.1.3`、两个平台各带签名、`notes` 非空。本机复核：dmg 自身与更新包解出的 `Sevqo.app` 带票据，`flags=0x10000(runtime)` + Developer ID 链。**但这一版有缺陷**：挂载 dmg 后验包内那份 `Sevqo.app`，两个架构都报 `does not have a ticket stapled to it`——CI 先造镜像、后给 `.app` 装订，镜像里的副本追不上票据；Apple 侧也只收过两条 dmg，`.app` 本体从没提交公证。走应用内更新的用户不受影响，走 dmg 首装的有离线风险。
- Sevqo v0.1.4 已于 2026-10-16 00:42（北京时间）发布到 [GitHub Release](https://github.com/misswell/Sevqo/releases/tag/v0.1.4)（run `38769213489`），修的就是上面那条：`.github/scripts/sign_notarize_macos.sh` 改成先公证并装订 `.app`、再从带票据的 `.app` 造 dmg，并在挂载后复核包内票据；本机路线 `tools/release_macos.sh` 补上同一断言。前端与引擎相对 v0.1.3 零改动。复核四个包全部通过：挂载 dmg 后包内 `Sevqo.app` 两侧都 `The validate action worked!`，`lipo -archs` 与包名一致，`flags=0x10000(runtime)` + Developer ID 链，`.sig` key id `CEE9A3B0F135A93F` 对得上仓库公钥、trusted comment `version:0.1.4`，`release_packages_verify_with_the_configured_pubkey` 一次过两平台；Apple 侧本版四条记录（2 个 `.notarization.zip` + 2 个 dmg）全 `Accepted` 且 zip 早于 dmg。同一台联网机器上 `spctl` 对无票据的 v0.1.3 包内 app 也报 `accepted`，所以这条缺陷只能靠 `stapler validate` 或断网双击发现——已作为人工验收项写进 README。Intel 真机仍未验证。
- Sevqo v0.1.5 已于 2026-10-22 08:47（北京时间）发布到 [GitHub Release](https://github.com/misswell/Sevqo/releases/tag/v0.1.5)（run `39699807513`，提交 `26ac31b`）。本版是整体代码审查后的修复版：不可用的根目录不再拖死整轮扫描与监听重试；退出不再等待在途嵌入请求；单文件上限的下限收到 1MB；被丢弃的向量会记录原因；前端修掉清空/ Esc 后的防抖回填、暂停态按钮、设置保存失败不可见与 `alive` 引用不重置。更新通道启用 `requireSignedVersion`，并在每个构建矩阵任务里用 `release_packages_verify_with_the_configured_pubkey` 断言更新包能用仓库公钥验签、签名内版本等于 `tauri.conf.json`；手动 `workflow_dispatch` 勾选 publish 也必须通过标签版本检查。复核 7 个产物：两个 dmg 挂载后包内 `Sevqo.app` 与两个更新归档解出的 `.app` 都 `The validate action worked!`，`lipo -archs` 分别为 arm64 / x86_64，`CFBundleShortVersionString` 为 `0.1.5`，`flags=0x10000(runtime)` + Developer ID 链；`.sig` key id `CEE9A3B0F135A93F`、trusted comment `version:0.1.5`，两个 `.sig` 与 `latest.json.platforms[*].signature` 逐字一致；本机跑同一 ignored 测试通过；CI 两个构建任务该步骤均 `1 passed`。Apple 侧本版四条记录（2 个 `.notarization.zip` + 2 个 dmg）全 `Accepted` 且 zip 早于 dmg。CI 日志里的 Vite 产物 `index-CF3MEWzm.js` / `index-BMIx_VAr.css` 与本地构建一致。Intel 真机仍未验证。

## 2026-10-25 复审：v0.1.5 之后的存量缺陷

审查日期：2026-10-25。通读引擎、桌面壳、前端与 Python sidecar 全部源码，聚焦 v0.1.2–v0.1.5 未覆盖的逻辑与操作漏洞。

### 本轮修复

| 优先级 | 原问题与触发条件 | 本轮修复 |
| --- | --- | --- |
| P1 | `invalidate_stale_rows` 定义后从未被调用：嵌入失败只预留了向量行、字节从未落盘，这些行 alive=1 一直被当作活行。后果有二：`compact` 把它们拷贝成零向量，永远收不回；当向量文件尚未建立（首个文件就失败）时，`Store::compact` 读到越界行直接报错，**压缩功能整体不可用**。 | `compact` 先调用 `invalidate_stale_rows` 再计算活行映射；新增两条回归钉住「失败预留行被回收」与「无字节时压缩不报错」。 |
| P1 | 停用再启用目录（或对既有目录重复 `add_root`）把 done 文件全部重置 pending，整个目录**全部重新嵌入**——即使 size/mtime 未变、向量仍有效；几千张图的目录一次误操作就是数小时 GPU 时间。 | 启用目录时：done 且仍有活向量的文件保持 done；done 无向量的置 stale（与 `mark_missing_vectors` 同一套补齐语义）；failed 置 stale 重试并清旧错误。`add_root` 冲突分支不再动文件状态。 |
| P1 | 添加（或重新启用）目录后不触发任何扫描：新目录里的既有文件不进库，用户必须自己找到「开始索引」按钮，首用体验是加完目录后索引一直为 0。 | 从 `index_start` 抽出 `spawn_index_thread`；`add_root` 与 `set_root_enabled(true)` 在许可释放后自动开跑一轮（扫描+索引，模式走 `auto_mode`）。拿不到许可（监听增量在跑）只记日志不算失败。 |
| P2 | `purge_files` 删索引行但不删缩略图文件，`thumbs/`、`clip-thumbs/` 随库的增删只增不减。 | 删除行前收集 `file.thumb` 与 `clip.thumb` 指向的文件并尽力删除；缺文件不阻断。 |
| P2 | `mark_missing_vectors` 不过滤停用目录：停用目录的 done 文件被标 stale，进度里永远挂着处理不完的队列（`pending()` 只取启用目录，它们永远不会被消费）。 | SQL 限定 `root_id IN (SELECT id FROM root WHERE enabled=1)`。 |
| P2 | `update.rs install` 在下载完成后、换包前就 `end_update()`，安装窗口期可触发第二次安装，竞争替换同一 bundle。 | `updating` 标志保持到 `install` 结束（成功、失败、取消三条路径各自释放）。 |
| P2 | 前端 `invalidateFileCache` 只清缓存 Map，已挂载的行组件不会重新拉取，重建/重索引后界面继续显示旧缩略图，直到滚动移出再移入。 | 引入模块级缓存版本号 + `useSyncExternalStore`，`useThumb`/`useClipThumb`/`useMoments` 订阅版本变化后重取。 |
| P3 | `.mts/.m2ts` 在 `media.rs` 有 MIME 映射却不在 `Kind::from_ext` 的视频扩展名表里，被归为 Other 永不索引。`.ts` 与 TypeScript 冲突，维持归为代码。 | 视频表补 `mts`/`m2ts`（不含 `ts`），前端 `VIDEO_EXTS` 同步。 |
| P3 | `search.rs run()` 残留一行 `* 0.0` 死代码。 | 删除。 |

### 明确不修（说明理由）

- `ram_budget_mb` 设置项全链路无人读取：属预留字段，删除会动设置序列化，留待真正实现内存预算时接上。
- 嵌套目录（父/子同时入库）会重复遍历但行唯一、不会误删：只浪费遍历，收益不大，暂不加重叠检测。
- `compact` 与 DB 重映射跨文件无原子性（崩溃在两者之间会留下错位映射）：桌面单进程下由许可与写锁串行化，崩溃窗口极窄，重建索引即可恢复，维持现状。

### 验证

新增 6 条回归测试（db.rs 3 条、jobs.rs 2 条、scan.rs 扩展名断言并入既有用例）。

| 验证 | 结果 |
| --- | --- |
| Rust 引擎 `cargo test -p sevqo-engine --lib` | 99 通过，0 失败 |
| 桌面壳 `cargo test -p sevqo-desktop --release` | 13 通过，0 失败，1 忽略；主程序及文档测试退出 0 |
| 前端 `npm run typecheck` 与 `npm run build` | 通过；Node v22.13.0（volta），Vite 构建成功 |
| 补丁格式 `git diff --check` | 通过 |

被忽略的测试仍需正式发布脚本产出的签名更新包。Python sidecar 本轮零改动，`inference/.venv` 不在本 checkout，视频采样回归未重跑。本轮改动未发版；发版走既有 `v*` 标签流水线。

## 2026-11-05 Sprint A：索引数据正确性与崩溃恢复（P0 全项）

按《Sevqo 完整实施任务书》（2026-11-04，基线 `e8bdbc1`）的 Sprint A 执行。五个 P0 任务全部实施并各自独立提交。

### 本轮修复

| 任务 | 内容 | 提交 |
| --- | --- | --- |
| P0-05 | mmap 边界保护：头信息/行号全部 checked 运算，溢出头与半截头、坏 magic 显式报错不再静默当作空库；`MmapView::row` 先验证 `row < header 行数` 再进入 unsafe；`Store::put_many/row/compact` 拒绝异常行号 | `f4f49b8` |
| P0-02 | 向量行三步协议：reserve 只建 staging 行（alive=0），`put_many + fsync` 后 `activate_vec_rows` 发布映射；嵌入响应校验抽成纯函数 place_vectors（坏键/负行号/跨键抢行/维度不符/NaN/Inf/缺 key 全部拦下）；激活幂等 | `9d0696f` |
| P0-01 | 向量压缩 generation 协议：活动文件带 `vectors.gNNNNNN.f32` 编号，SQLite meta 记录活动 generation/行数/维度/压缩时 SHA256；压缩流式写新代文件→fsync→原子 rename→单事务提交行号重映射+代翻转→清理旧代。提交前崩溃=旧代有效+孤儿清理；提交后崩溃=新代有效。启动一致性检查（缺失/截断/维度/SHA256 不符显式报错）。旧 `vectors.f32` 首次解析收编为 generation 1。无可回收行时压缩跳过 | `3ee9081` |
| P0-03 | chunk/clip 级索引状态 + migration：正式迁移框架（逐版本、迁移前 `VACUUM INTO` 备份、每步独立事务、高版本拒绝打开）；v1→v2 给 chunk/clip 加 status/retry_count/error，已激活向量=persisted、其余回 pending，带未完成单元的 done 文件回 stale；sync_chunks/sync_clips 保留未变单元的状态；prepare 只取未持久化单元；文件状态由单元终态聚合（全持久化=done，可重试失败=stale 带「N/M 片段」解释，重试 3 次耗尽=failed 带原因）；响应按单元记账 | `ede653c` |
| P0-04 | 模型可信 manifest：固定 revision `f9972ac2`（下载 URL 不再追 main）；每个文件内置上游可信 SHA256（3 个 LFS 大文件取自 HF tree API 的 LFS oid，其余从 pinned revision 下载复核）；下载先验后换（SHA 一致才原子替换，不一致丢 .part 重试、绝不删旧文件）；verify 按 manifest 全量校验，本地 checksums.json 降级为诊断；model_ready 不再由尺寸置位——启动后台完整性校验通过才 Ready；ModelStatus 暴露 revision | `374a14c` |

### 兼容性说明

- **数据库**：v1 索引首次打开自动迁移到 v2，迁移前在同目录生成 `index.bak-v1.sqlite` 一致性备份；带未完成单元的 done 文件会回队列补嵌入。更高版本数据库拒绝打开并提示升级程序。
- **向量文件**：旧 `vectors.f32` 首次解析改名为 `vectors.g000001.f32`，内容不变；此后压缩产出新代文件，旧代在提交后清理。
- **模型目录**：README.md 等小文件若与 pinned revision 不符会在下次启动自动重新下载（本机已验证：13/14 一致，README 按修复路径替换后 14/14 一致）。
- 升级不需要删除任何索引、向量或模型文件。

### 验证

新增 30 条回归测试（迁移/代协议/单元状态/边界/manifest 等）。

| 验证 | 结果 |
| --- | --- |
| Rust 引擎 `cargo test -p sevqo-engine --lib` | 122 通过，0 失败 |
| 桌面壳 `cargo test -p sevqo-desktop --release` | 13 通过，0 失败，1 忽略 |
| examples（smoke.rs）编译 | 通过 |
| 前端 `npm run typecheck` 与 `npm run build` | 通过 |
| manifest 对真实权重复验 | 14/14 SHA256 一致（model.safetensors 1.49GB 含内） |
| `cargo clippy -p sevqo-engine --lib` | 本轮改动零新增警告（存量 13 条未动） |

**未运行**：真实模型端到端 smoke（`inference/.venv` 不在本 checkout，Python sidecar 本轮零改动）；磁盘写满注入（协议上由 staging 保证「写失败不留有效映射」，未做真实盘满模拟）。

### 已知限制与剩余任务

- `cargo fmt` 全仓存在存量偏差（含本轮未触碰的文件），按任务书「不做无关重构」未统一格式化；建议引入 PR CI（P1-14）时做一次性 normalize 提交。
- 部分索引文件的已持久化片段在文件级 done 之前不参与语义搜索（保守语义，沿用 v0.1.x 行为）。
- 单元重试上限 3 次为代码内常量（`UNIT_RETRY_MAX`），尚未暴露为设置。
- 任务书 Sprint B–F 未开始：启动对账、外置盘恢复、隐藏文件策略、RAM Budget 生效、视频有界流水线、FormatRegistry、PR CI 等。

## 2026-11-05 第二轮：新审查（针对 GitHub main 的独立复审）新发现处理

新复审依据的是 GitHub main（仍在 `e8bdbc1`），其 P0-01/P0-02/P1-01/P1-03 与上节 Sprint A 修复一一对应，本地已全部完成——**本地领先远端 9 个提交，尚未推送**。本轮处理其中真正的新发现，并补上「重建污染」回归钉。

### 本轮修复

| 问题 | 内容 | 提交 |
| --- | --- | --- |
| 重建旧向量污染（新审查 P0） | 分析确认：staging 协议下该通道已关闭（新预留行必须等本轮字节落盘并激活才可见）。补回归测试钉死：保留向量文件重建后，同一行号旧行字节不得冒充新向量 | `49c0208` |
| 目录删除留下子文件记录（新审查 P1-02） | watch 删除事件改走 `db.delete_tree`：目录级删除连带清掉子文件的行、FTS、向量映射；名字同前缀不同名的文件不受影响 | `49c0208` |
| chunk_text 24 片硬截断（新审查 P1） | 上限改为 2048 片并全部进入嵌入队列；超出预算时 done 状态注明「语义索引覆盖前 2048 片，全文仍可按关键词检索」 | `b161ce7` |
| 嵌入请求无界（视频/长文档取消慢的根因之一） | 单请求 ≤256 项的有界子批，逐子批落盘/激活/记账单元状态；文件级聚合延迟到最后子批，计数不放大。视频解码流式化仍归 Sprint C（P1-06） | `b161ce7` |
| PDF 提取被模型加载阻塞（新审查 P1） | sidecar 惰性加载：serve() 不再先 load()；probe/text 只要 pypdf 即可用，TextOnly 真正独立于 torch 与权重；info 健康检查语义不变 | `b161ce7` |

### 验证

| 验证 | 结果 |
| --- | --- |
| Rust 引擎 `cargo test -p sevqo-engine --lib` | 126 通过，0 失败 |
| 桌面壳 `cargo test -p sevqo-desktop --release` | 13 通过，0 失败，1 忽略 |
| 前端 `npm run typecheck` | 通过 |
| clippy（本轮改动） | 零新增警告 |
| sidecar 冒烟 | Service 可实例化，serve 不再立即加载模型 |

**未运行**：Python pytest（无 venv，本轮 sidecar 改动仅 3 行惰性加载，以 import 冒烟验证）；真实模型端到端 smoke（同前）。

### 明确不修/顺延（与任务书批次对应）

- 重叠根目录归属：沿用 2026-10-25 复审「明确不修」结论（浪费遍历但行唯一不错删），规范化与拒绝重叠归入 Sprint B P1-04。
- size+mtime 内容指纹、设置原子保存、启动对账、外置盘恢复：Sprint B。
- 长视频候选挤占（P2-01）、视频详情命中片段（P2-02）、前端 LRU（P2-03）：Sprint D。
- DOCX 解压安全与 RTF Unicode：Sprint C（P1-11/P2-12）。
- PR CI：Sprint F（P1-14）。

## 2026-11-05 第三轮：全仓库重构方案（六/十一/十四章节）

收到第三份方案（全仓库治理）。先做逐章对账，再实施缺口——方案自身要求「遇到不一致先查明实际调用链，选兼容性最好的实现，不机械增加字段」。

### 与方案的逐章对账

| 方案章节 | 状态 | 说明 |
| --- | --- | --- |
| 二 generation 存储 | **已实现（简化等价）** | `3ee9081`：generation 文件 + meta 表记录活动代/行数/维度/SHA256。未建 `vector_generations` 表、vec_map 不带 generation_id：单活动代设计下，压缩持 `vector_access.write()`、搜索持读锁，代切换不可能与搜索交错，无跨代读取问题；旧代文件在提交后、写锁内删除，不存在读者仍附着的情况。多代映射保留+保护期 GC 属重一份的方案，暂不引入 |
| 二 2.3 写入顺序 | **已实现** | staging→fsync→激活（`9d0696f`）；「按物理行数分配而非 MAX+1」在本协议下不必要：staging 行本身占据 vec_map 的 row_id，MAX+1 永远指向未写过的区域，重建清映射后旧行字节无映射不可见（有回归测试） |
| 二 2.5 损坏处理 | **已实现（部分）** | 启动检查头/维度/行数/长度/SHA256（未追加时）；启动全文件 NaN 扫描是 O(向量总量)，暂缓 |
| 三 单元状态 | **已实现（简化等价）** | 状态列挂在 chunk/clip 上 + 文件级聚合；未建独立 `embedding_unit` 表与 partial/keyword_only 枚举值——语义由 stale/failed + error 说明承载，改枚举值会波及 UI 与全部查询，列为后续演进 |
| 三 3.4 file_revision | 未实现 | 大型改造（影响全部调用链），独立批次 |
| 四 Job Scheduler / sidecar 协议升级 | 未实现 | 有界子批已缓解单请求过大；request_id+cancel+独立读线程属协议重写，独立批次 |
| 五 模型 manifest | **已实现** | `374a14c`；逐文件 .part+原子替换 vs 方案的整目录 staging 切换——两者都满足「失败保留旧版」，逐文件方案在断点续传上更优，保持现状 |
| 六 6.2 扫描事务 | **本轮实现** | scan_run 履历表（migration v3，每根目录留 50 条）+ 取消/失败绝不 sweep（取消在 `?` 处短路本就安全，现显式记录） |
| 六 6.3 删除对账 | **已实现** | `49c0208` delete_tree |
| 六 6.4 外置盘恢复 | **本轮实现** | 启动后台健康检查：30s 起步指数退避（封顶 5 分钟），离线→重新挂载后自动重注册 watcher + 增量对账 |
| 六 启动对账 | **本轮实现** | resume_on_launch=true 时启动即跑完整一轮（扫描全部启用根目录+索引队列，模式随当前能力）；模型就绪后下载线程自动补一轮语义向量 |
| 七 7.1 PDF 独立 / 7.4 chunk 截断 | **已实现** | `b161ce7` 惰性加载 + 2048 片上限与诚实说明 |
| 七 7.2 DOCX ZIP / 7.3 RTF | 未实现 | Sprint C |
| 八 搜索公平性 / moments | 未实现 | Sprint D |
| 九 前端缓存 | 未实现 | Sprint D |
| 十 迁移机制 | **已实现** | `ede653c`（VACUUM INTO 备份+逐版本事务） |
| 十一 配置安全 | **本轮实现** | 临时文件+sync+原子替换，留 .bak；加载时统一 validate；坏文件留档 .bad.json |
| 十二 Doctor | 未实现 | 独立批次 |
| 十四 PR CI | **本轮实现** | `.github/workflows/ci.yml`：cargo test --workspace 阻塞；clippy/fmt 先非阻塞（存量偏差待 normalize）；前端 typecheck+build；Python 轻依赖（numpy/pillow/pypdf，不装 torch）+ ruff(E9,F) + pytest |

### 本轮验证

| 验证 | 结果 |
| --- | --- |
| Rust 引擎 `cargo test -p sevqo-engine --lib` | 127 通过，0 失败 |
| 桌面壳 `cargo test -p sevqo-desktop --release` | 13 通过，0 失败，1 忽略 |
| 前端 typecheck/build | 通过（本轮零前端改动） |
| Python 语法 | AST 解析通过；pytest 本机无依赖未跑，CI 首跑验证 |
| clippy 本轮改动 | 零新增警告 |

### 本轮未做（如实记录）

- file_revision、embedding_unit 独立表、Job Scheduler、sidecar 协议重写（request_id/cancel/独立读线程）、Doctor、搜索公平性、前端 LRU、DOCX/RTF：按上表归入后续批次。
- 启动对账的端到端行为（关应用改文件→重开自动出现）属 GUI 流程，本轮只以代码路径+单元测试保证，未做真机验收。
- Sevqo v0.1.6 已于 2026-11-05 09:00 前后（北京时间）由云端发出（Release run `41940917446`，19m35s，提交 `8a3ac71`，标签 `v0.1.6`）。本版覆盖 2026-11-05 的三轮修复：向量 generation 压缩协议、数据库 v1→v3 逐版本迁移（含 VACUUM INTO 备份）、模型可信 manifest（固定 revision `f9972ac2` + 上游 SHA256）、chunk/clip 级索引状态与独立重试、长文档完整分片与截断说明、有界分批嵌入、目录删除子树清理、启动对账、外置盘自动恢复、配置原子保存、PR CI。复核 7 个产物：两个 dmg 挂载后包内 `Sevqo.app`（可执行名 `sevqo-desktop`）`The validate action worked!`，`lipo -archs` 分别为 arm64 / x86_64，`CFBundleShortVersionString` 为 `0.1.6`，`flags=0x10000(runtime)` + Developer ID 链（TeamIdentifier `U8U443D7ZL`）；两个更新归档解出的 `.app` 同样装订通过；本机 minisign 用 `tauri.conf.json` 内置公钥（key id `CEE9A3B0F135A93F`）验签 `Signature and comment signature verified`，trusted comment `version:0.1.6`；`latest.json` 版本 `0.1.6`、notes 非空、两平台 `signature` 与 `.sig` 文件逐字一致。Release 工作流内的 `release_packages_verify_with_the_configured_pubkey` 门禁通过。
- 新增 PR CI 首日三跑：run `41940907652` 失败于 ruff E9,F（三处未使用导入，`3f41ac6` 修复）；run `41943625908` 失败于 pytest 收集（仓库根跑时 `sevqo_embed` 不在 sys.path，改为在 `inference/` 内运行，本地 venv 实测 4 passed，`ba75963`）；run `41944198031` 全绿（rust / frontend / python 三 job）。

## 2026-11-06 第四轮：v0.1.7 审查修复（数据一致性专项）

审查确认 v0.1.7 的架构方向正确，但指出若干真实缺口。逐条核实后全部属实，本轮修复：

| 问题 | 修复 |
| --- | --- |
| P0 零字节向量文件 + 有效映射被当合法空库 | `check_active`：0 字节且 `alive>0` → 按损坏报错，绝不放行让 Store 重初始化；0 字节且无映射才放行。新增映射行号越界校验（`MAX(alive row) < header 行数`） |
| P1 压缩回收「进行中文件」已成功的向量 | `invalidate_stale_rows` 改为按单元状态判定（chunk/clip 按 `status='persisted'` 保留，image 仍按文件状态）；`commit_compaction` 增加保险丝——被清映射却自称 persisted 的单元就地回 pending 自愈 |
| P1 TextOnly 把部分语义完成标成 Done | 新增 `keyword_only` 文件状态（schema v4 迁移中顺带处理负行号，见下）；TextOnly 下含未持久化单元的文件标 `keyword_only` 并附说明，不再伪装完整；`mark_missing_vectors` 按单元完整性（而非「有无向量」）重排队，覆盖 done 与 keyword_only；模型就绪后的补齐轮自动接上 |
| P1 搜索 moments 全候选过量查询 + 参数上限 | 新增 `moments_by_clip_ids`：只查最终结果文件的命中片段，分批 IN（400/批）；语义补全不再拖全候选时间轴 |
| P1 负数行号折叠到第 0 行 | 搜索侧负行号得 -1 分绝不冒充第 0 行；压缩遇负行号报错；migration v4 重建 vec_map 增加 `CHECK(row_id>=0)`，迁移时丢弃负行并让引用单元回 pending |
| P1 排除规则变更后旧内容仍可搜（隐私） | `set_settings` 检测排除规则变更 → 用与扫描一致的匹配器清理已排除文件（FTS/正文/chunk/clip/向量/缩略图）→ 自动跑一轮对账 |
| P1 watcher 30 秒竞态 + 注册失败无重试 | 健康线程启动即初始化离线集合；「目录存在但不在监听集合」一律重注册（覆盖竞态与注册失败）；对账请求在线程内持久化，许可被占用时下一轮补跑，不再只记日志 |
| P1 模型 revision 未与向量库绑定 | DB meta 记录 `model_revision`；启动比对，变更即清空向量与单元状态（保留 FTS），由 Full 对账用新模型重建；校验成功后登记 |
| P1 父子根目录归属丢失 | `add_root` 拒绝重叠目录（canonicalize 后判父子关系） |
| P2-04 向量库损坏拖垮关键词搜索 | 新增 `Searcher::new_keyword_only`；纯关键词请求与最近文件浏览不再加载/校验向量文件 |

### 测试

新增 10 条回归（引擎 137 / 桌面 17）：零字节+映射损坏、零字节+空库放行、行号越界损坏、负行号不冒充第 0 行、压缩保留未完成文件的已持久化单元、TextOnly→keyword_only→补齐、moments 分批查询、排除清理、模型 revision 重置、关键词搜索容错、父子目录重叠判定。迁移测试更新至 v4。

### 纠正此前的过时陈述

- 第三轮对账表中「七 7.2/7.3 DOCX ZIP 与 RTF、八 搜索公平性与 moments、九 前端缓存 | 未实现」已由 v0.1.7（`132aae1`）实现，本轮另修复其 moments 过量查询回归。
- 2026-10-25 复审「明确不修：嵌套目录只浪费遍历、不会误删」判断有误——单值 root_id 下删除父目录确会清掉子目录范围的索引，本轮以拒绝重叠根目录修复。
- 仍未完成（下批）：内容指纹与 file_revision、视频有界流水线与 sidecar 取消协议、截断状态透出 UI、RAM Budget 接入调度、put_many 连续写入、搜索 Top-K 聚合。

## 2026-11-07 第五轮：全面整改方案 v0.1.8-A 批（数据安全收尾 + 门禁转硬）

方案四批次（A 数据安全 / B 生命周期 / C 性能资源 / D 文档模型 UI）中，A 批主体与 B/C/D 的多项已在 2026-11-05/06 各轮落地（见上两节）。本轮按方案第 17.1–17.3 条先对照再补真实缺口：

| 方案条目 | 状态 | 本轮动作 |
| --- | --- | --- |
| 2.2 旧 Generation 延迟清理 | 补齐 | compact 不再立即删旧代；`ensure_generation_store` 在活动代深度校验通过后才清理——新代损坏时旧代保留为恢复来源。注：自动回滚到旧代需要按代分隔的 vec_map（方案 2.2 的 generation_id 列），当前单活动代设计下数据库只存一份映射，回滚会造成映射与文件错位，故只保留文件并明确报错，不做自动回滚 |
| 2.4 IntegrityChecker | 新增 | `integrity::check_and_repair`：persisted 失联→pending 自愈、孤儿映射→失效、done 缺单元→stale；不可判定项只上报不改动；启动序列调用并记日志 |
| 8.3 put_many 连续写入 | 新增 | 相邻行合并整块、行内单次 write_all，乱序/交错行语义与旧版等价（含测试） |
| 5.4 离线不得永久 Skipped | 补齐 | `requeue_skipped_existing`：文件重新出现即回 pending；健康线程恢复时与启动对账时各调一次 |
| 十 纯文档配置不触发模型校验 | 补齐 | `wants_media` 改为任一索引类型开启即触发模型校验/下载 |
| 17.14 clippy/fmt 非阻塞 | 转硬 | 全仓（含 --all-targets 与 smoke 示例）警告清零、rustfmt 全仓规范化；ci.yml 两项改为 `-- -D warnings` 阻塞门禁 |

### 本轮测试

引擎 141（新增 IntegrityChecker 3 条、put_many 乱序 1 条）、桌面 17、前端 typecheck+build、`cargo clippy --workspace --all-targets -- -D warnings` 与 `cargo fmt --check` 本地全过。

### 批次状态（如实）

- **A 数据安全**：完成。
- **B 生命周期**：完成主体（keyword_only、mark_missing_vectors 按单元、重叠根目录拒绝、排除对账、watcher 状态修复、离线 Skipped 重排）。未做：内容指纹与 file_revision（八/四）。
- **C 性能资源**：完成 moments 精确查询、put_many 连续写入。未做：视频有界流水线与批量推理、sidecar 取消协议、RAM Budget 接入调度、搜索 Top-K（百万级）。
- **D 文档模型 UI**：完成模型 manifest/revision 绑定、关键词容错、keyword_only 标签。未做：截断状态透出 UI、Office/EPUB 解析器、根目录显式状态列、完整前端状态面板。

## 2026-11-07 第六轮：v0.1.9 审查修复（生命周期闭环 + P2 清尾）

审查确认上一轮核心修复全部落地后，指出 6 条 P1 与 5 条 P2。逐条核实处理：

| 条目 | 核实结果 | 处理 |
| --- | --- | --- |
| P1-01 强杀后 indexing 永久卡死 | **不成立**：`Db::open` 启动时已有 `indexing→pending` 重置（:347）。补回归测试钉住 | `indexing_left_by_a_killed_process_recovers_on_reopen` |
| P1-02 set_settings 自动对账必然失败 | **属实**：许可双取自锁 | 两阶段重构：block 内只做保存/清理，闭包释放许可后在外层启动对账 |
| P1-03 排除清理不可恢复、无事务 | **属实** | `purge_by_ids` 整批一个事务；启动对账前按当前规则幂等重跑排除清理（自愈） |
| P1-04 IntegrityChecker 只查 row_id 存在性 | **属实** | 升级为双向归属校验：`target_kind/ref_id/file_id` 三元组必须与单元一致；image 纳入 done 完整性；同单元多活映射全部失效重嵌；未知 target_kind 上报 |
| P1-05 指纹/Revision | 未做（维持记录） | 独立批次，见批次状态 |
| P1-06 视频资源上限/暂停 | 部分属实 | 子批边界暂停生效；`MAX_CLIPS_PER_VIDEO=1000` 截断超长视频；完整流水线/批量推理/sidecar 取消协议仍为下一批 |
| P2-01 skipped 无差别重排 | **属实** | 引入 `[missing]` 稳定错误码；仅该类 Skipped 参与重排，格式不支持保持终态 |
| P2-02 大小限制变更不对账 | **属实** | `max_file_bytes` 纳入索引范围变更检测，超限文件清理并对账 |
| P2-03 根目录 `/` 边界误判 | **属实** | 改用 `Path::starts_with` 组件级比较 |
| P2-04 追加路径缺 u32 上限 | **属实** | `put_many` 写入前拒绝超限行号 |
| P2-05 旧代无限累积 | **属实** | 压缩后仅保留紧邻上一代作为恢复窗口，其余由启动清理；启动清理仍以深度校验通过为前提 |
| 发布门禁 | **属实** | release.yml verify 补齐 clippy/fmt/pytest/ruff，与 CI 同一硬门槛 |

测试：引擎 143（新增 3 条）/ 桌面 17 / 前端全过；`clippy --workspace --all-targets -D warnings` 与 `fmt --check` 全过。

## 2026-11-07 第七轮：内容指纹落地（方案 B/D 批核心项）

| 方案条目 | 实现 |
| --- | --- |
| 5.2 BLAKE3 内容指纹 | `file.content_hash` 列（migration v5）；`scan::content_fingerprint` 流式计算，前后元数据校验防「计算期间被改」；prepare_* 索引时补齐；旧行为 NULL 时 size+mtime 快速路径保持不变 |
| 4.1 检测策略 2 | Watcher 明确 Modified 事件即使 size+mtime 未变也强制重算比对，变化即失效旧派生数据回队列（同尺寸覆盖/rsync 场景回归测试） |
| 3.2 scope_rules_hash | 影响资格的全部设置统一指纹并持久化；set_settings 落库；启动指纹不一致才自愈清理（保存后崩溃可恢复），一致则跳过 |
| 9.3 截断状态透出 | `doc_meta` 命令 + 详情页显示「已索引正文 N 字符 / 正文较长已索引前 N 字符」 |

**仍未完成（下一批，如实）**：file_revision 全量表机制（当前以 purge→rebuild + 单元状态承担等价语义，旧数据不保留）；视频批量推理与 sidecar 取消协议；RAM Budget 调度；搜索 Top-K；Office/EPUB 解析器。

## 2026-11-07 发版：v0.1.11（首个自托管 runner 版本）

- v0.1.8/v0.1.9/v0.1.10/v0.1.11 四次发版工作流连续被秒取消的根因查明：**GitHub Free 账号无付款方式、默认消费上限 $0，托管 macOS runner 的累计用量（$128.66）触顶后账号下所有运行被系统取消**，与代码无关。
- 解法：在本机注册自托管 runner `guofeng-mac`（labels: self-hosted/macOS/ARM64），ci.yml 与 release.yml 全部 job 切到 `runs-on: self-hosted`，构建零计费。安全配套：ci.yml 移除 `pull_request` 触发（公共仓库 fork 代码不得在自托管机执行）。
- 自托管适配三连修：移除 npm/rust 缓存步骤（本机 3.7GB npm 缓存上传卡死 post 步骤）；移除 setup-python（自托管 macOS 写 /Users/runner 无权限），改本机 Homebrew Python 3.12 + venv 跑 pytest/ruff；release 门禁 pytest 改在 inference/ 内收集。
- v0.1.11 内容 = 0.1.8（向量损坏边界/压缩语义/keyword_only/moments 精确查询/排除对账/模型绑定）+ 0.1.9（IntegrityChecker/延迟清理/连续写入/门禁转硬）+ 0.1.10（P2 清尾）+ 0.1.11（BLAKE3 指纹/scope_rules_hash/截断状态 UI）。
- 复核 7 个产物：双架构 dmg 挂载后包内 `Sevqo.app` `The validate action worked!`、`lipo -archs` 分别 arm64/x86_64、`CFBundleShortVersionString` 0.1.11；双更新包 minisign 验签 `Signature and comment signature verified`（trusted comment `version:0.1.11`）；`latest.json` 版本 0.1.11、notes 非空、双平台签名与 `.sig` 逐字一致。
- 运维提示：runner 以 `nohup ./run.sh` 方式常驻；Mac 重启后需重新执行 `cd ~/actions-runner && ./run.sh`（或自行 `sudo ./svc.sh install` 装成系统服务）。

## 2026-12-26 · v0.1.12 发版前回归

- 真实图片索引曾在向量写入后丢掉成功记录，文件误报「模型未返回向量」。用 `cargo run -p sevqo-engine --example smoke -- <语料目录>` 检查图片可见、以图搜图第一名和重开后搜索。对首次失败库的副本执行修复 SQL，32 条误报全部恢复，8 条未激活映射保持不变，向量文件摘要不变，重复执行影响 0 行。`db::tests::reopen_repairs_false_failed_image_with_valid_live_vector` 和 `reopen_leaves_other_failures_and_inactive_image_rows_alone` 覆盖重开修复和不应修复的情况。
- 暂停时取消曾漏发 Idle，进度总数也会一直为零。`cancel_while_paused_emits_idle_and_preserves_queue`、`progress_frames_keep_the_running_totals` 和 `max_files_limits_the_pass` 检查恢复、总数和上限。真实测试暂停取消后 134 个文件均保留在队列中。
- 模型下载脚本曾跟随 main 且只凭长度接受本地文件。`python3 -m unittest discover -s tools -p 'test_fetch_model.py'` 的 9 项检查覆盖固定版本、哈希、续传和原文件保护。真实模型 14 个文件均匹配 Rust 清单，推理模块的 4 项 pytest 通过。
- 在仓库外启动 smoke，使用内嵌的 7 个模块、独立 Python 3.12、EmbeddingGemma 2（MPS、bfloat16、512 维）。128 张 Flickr30k-CN 照片、项目文档与源码、Markdown、GBK 文本、PDF 和 40 秒合成视频共 134 个文件。初测环境中途缺失 av 和 pypdf，改用独立依赖目录并加强空切片和跳过文件断言。最终空库重测 22 项通过，0 失败、0 跳过，128 个图片向量、24 个文本向量、3 个视频片段向量，重扫新增 0 条。视频自匹配带 3 个时间点，目录停用与恢复、重开检索、子进程退出、SQLite 完整性均通过。
- `SEVQO_SMOKE_CAPTIONS` 使用语料目录外的 256 条中文人工标注，在上述 128 张照片内逐条检索。R@1 232/256，R@5 255/256，R@10 256/256。该子集与 README 中的千图基准规模不同。
- `cd apps/desktop && npm run test:ui` 在 Chrome 通过，覆盖主窗口、窄窗口、悬浮搜索、筛选、键盘和异步状态。界面测试使用模拟 IPC。已安装旧版本原地升级、系统快捷键和离线首次启动仍需单独验收。

## 2026-12-26 · v0.1.12 正式包自测与本地修复

使用隔离 HOME、独立模型副本和安装版 v0.1.2 的副本。旧版通过原生界面添加文件夹并完整索引 8 个文件、10 条向量。旧版能检查到 v0.1.12，解开已发布的 arm64 更新包后，用同一份隔离数据启动。未执行覆盖安装或自动更新重启。

- **迁移后第二次启动退出**。正式包将 v1 迁到 v5，重启时却只接受到 v2，退出码 2。统一从最后一项迁移读取版本号，兼容已带 content_hash 的错标 v2，并在重试时保留原备份。运行 `cargo test -p sevqo-engine db::tests`，覆盖旧库重开、错标与真正的 v2、未来版本拒开和备份保护。验收要连续打开两次，并比对目录、文件、设置、向量字节和数据库完整性。
- **首次语义请求失败**。正式包能查到 lighthouse.pdf，但在获取运行时信息前直接中文搜图会报 NoneType.encode。修复后在编码入口按需加载，全部失败的批次也明确返回失败。`cd inference && python -m pytest tests/test_cold_start.py` 覆盖文字、图片、视频和加载失败后重试。smoke 首次请求现为查询，随后才请求模型信息。真实模型 134 个文件、256 条标注重测通过 23 项。原生窗口仅筛选图片，直接搜索「两个人在沙滩上散步，带着一只黑色的狗」，6666012297.jpg 排第一，方向键选择后预览正确。
- **迁移后新增文档和视频漏建向量**。旧表默认状态 persisted，新增片段没有 vec_row 却显示已完成。在 sync_chunks 与 sync_clips 插入时明确设为 pending。迁移单测同时检查新增片段立即进入队列。最终本地 arm64 包启动自动补齐 1 条文本和 3 条视频向量。实际监听新增视频、新增文档、同大小同修改时间改写、移出目录均通过。清理测试增量后原有 10 个文件、14 条有效向量连续重开两次不变，旧版原库与 134 文件库也分别重开两次通过。

本地验证使用临时签名包。升级安装器自动替换、全局快捷键唤起悬浮框、Intel 原生运行和断网首次启动未确认。以上修复未包含在已发布的 v0.1.12 中。

## 2026-12-26 · v0.1.13 发版回归

以 main 的 386003b 为基线，在 Apple Silicon Mac 上用独立 HOME、测试目录和真实模型验收。arm64 临时签名候选可执行文件 SHA-256 为 `5fe6cb36cc0a85c834c2360af9fb1fbcfff0ae7ebc3f8a362a822eb15ab53785`。

- 从旧版 v1 库迁移时新增的文档和视频分别写入 1 和 3 条向量。错标 v2 的 134 文件库迁移至 v5，迁移前备份与源库一致。最终候选分别连续重开两个迁移后的库两次，10 个文件、14 条向量和 134 个文件、155 条向量均保持不变，设置及向量文件逐字节相同，SQLite 完整性检查通过。
- 实测新增 Markdown 后立即把正文的「红色」替换为「蓝色」，恢复原修改时间，曾等待 60 秒仍命中旧正文。创建与修改合并时也要检查指纹，旧索引缺指纹时重新入队。候选复测确认正文、指纹更新且仅一条有效向量。移出文件后有效向量回到 14，侧栏和最近文件均为 10，移出的文件已消失。覆盖合并事件、重命名、无指纹旧库、图片指纹和短任务结束时列表刷新。
- 旧版 v0.1.2 点击安装更新和 v0.1.12 点击移除目录都没有确认框。修复后，原生主窗口可分别取消移除目录、清空向量，两次取消后数据完整。相同确认逻辑的测试客户端仅覆盖版本为 0.1.11，读取 GitHub 的 0.1.12 清单后可弹框并取消安装。侧栏悬浮搜索命中 lighthouse.pdf 并返回主窗，关闭主窗后进程存活。最终候选搜图首位为 6666012297.jpg。
- Rust workspace 177 项通过，1 项更新签名测试留给正式包工作流。fmt、Clippy、模型下载 9 项、推理 8 项和 ruff 通过。Node 22 下 npm run test:ui 使用模拟 IPC，覆盖确认及取消、焦点、悬浮入口、短任务、监听刷新、预览保持和无变化轮询不重复搜索。
- 在仓库外用内嵌推理模块及 EmbeddingGemma 2（MPS、bfloat16、512 维）重跑 smoke，23 项通过。暂停取消保留 134 项，134 个文件均有内容指纹，155 条向量重扫无新增。128 张 Flickr30k-CN 照片和 256 条中文标注的 R@1、R@5、R@10 分别为 232、255、256 条。原始图片与标注留在本机。
- 未覆盖 Intel 原生执行、物理全局快捷键、程序坞恢复和完全断网首次安装。没有覆盖用户正在使用的应用或个人索引。旧版若无法弹出更新确认，请用对应架构 DMG 升级。

## 2026-12-27 · v0.1.13 在线更新实装回归

- 标签 `cf969da` 的首批更新归档通过签名和公证检查，应用安装时却在解包顶层 `._Sevqo.app` 失败。用 Python tarfile 检查，两种架构各有 10 条 AppleDouble。重打时禁用 macOS 元数据，排除 `._*`，重签更新包。归档中的应用文件与原版一致，DMG 和标签保持不变。
- 修复归档时曾将签名重复编码，实装返回 `Invalid encoding in minisign data`。修正后清单的 signature 与对应 .sig 文本逐字相同。原始问题包和错误清单均被新增检查拒绝，修复后的两架构更新包和清单均通过。运行 `python3 -m unittest discover -s tools -p 'test_updater_archive.py'`，6 项通过。
- 使用包含新确认框且测试版本号设为 0.1.11 的隔离客户端，从 GitHub stable 在线下载、安装并自动重启到 0.1.13。核对运行路径、PID 变化、版本和签名，运行的二进制与已验收的 arm64 归档一致。原有 134 个文件、155 条向量均保留，lighthouse.pdf 可检索。再重开两次，设置和向量字节不变，SQLite 完整性检查通过。未改动 /Applications 下的用户副本。
