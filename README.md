# Sevqo

完全离线的本地多模态搜索引擎：用一句中文、一张图或一段视频，找到电脑里的图片、视频、文档和代码，并直接跳到视频里的那一秒。

不联网检索、不接 API、不上传文件。模型权重在首次启动时按需下载，之后全程本地运行；推理仍需要配置装有项目依赖的 Python 环境。

## 能做什么

| 能力 | 说明 |
| --- | --- |
| 自然语言搜图 | 「海边日落 有人骑自行车」→ 命中图片，无需文件名匹配 |
| 以图搜图 | 把图片拖到窗口（含悬浮框）或填本机路径，找相似画面 |
| 以视频片段搜视频 | 拖入或填入一段视频，用它的开头若干秒作为查询，找同类片段 |
| 视频内容搜索 | 每个视频按滑动窗口切片，逐段编码 |
| 视频时刻定位 | 结果里直接给出命中时间点，点击在应用内从该秒开始播放 |
| 文档全文搜索 | PDF / DOCX / RTF / HTML / MD / TXT（含 GBK 老文件），CJK 逐字索引 |
| 精确文件名搜索 | BM25 对文件名/路径加权，找 `invoice_2026.pdf` 这类目标 |
| 混合检索 | 关键词 + 语义双通道，RRF 融合 |
| 自动增量索引 | 目录监听，改动先合并再索引，不重复劳动 |
| 悬浮搜索框 | 全局快捷键唤起的 Spotlight 式输入框，另有完整窗口 |

## 架构

```
crates/sevqo-engine        Rust 引擎：扫描 / 抽取 / FTS5 / 向量文件 / 混合检索 / 索引调度 / 模型下载 / 目录监听
apps/desktop/src-tauri     Tauri 2 桌面壳：IPC 命令、窗口与全局快捷键、后台任务编排
apps/desktop/src           React 18 + TypeScript 前端：悬浮搜索框 + 主窗口
inference/sevqo_embed      Python 推理 sidecar：EmbeddingGemma 2 编码、媒体解码、PDF 文本
models/google/embeddinggemma-2   本地权重（首次启动时下载，sha256 校验）
tools                      质量评测与冒烟数据集生成
```

数据面：

- **精确通道** SQLite WAL + contentless FTS5，BM25 列权重 `bm25(fts, 12.0, 2.0, 6.0, 1.0)`（文件名 > 路径 > 标题 > 正文）；中文按字切索引、按短语查询，摘要在 Rust 侧从 `text_store` 生成。
- **语义通道** 一个扁平 f32 文件（`vectors.f32`，16 字节头 + 行存储），查询时 mmap + rayon 精确余弦；`vec_map` 保存「向量行号 ↔ 文件/分块/切片」映射。删除只打墓碑标记，`compact` 一次性回收。
- **融合** 两通道各取排名，RRF（k=60）合并；视频命中按文件聚合，并把命中的切片展开成时间点。
- **媒体流** `sevqo-media://video/<file_id>` 自定义协议只服务索引内的视频（所属目录停用即 403），按 Range 每次最多给 8 MiB，播放器的 `#t=` 负责跳到那一秒。

为什么不用现成的向量库：语料规模在十万级向量以内时，顺序扫描的精确余弦比任何 ANN 都更快、更准，且零索引维护成本。

## 模型

EmbeddingGemma 2（740M 总参数，文本 + 视觉塔约 439M）输出 768 维统一空间向量，按 MRL 截断到 512（默认）/ 256 / 128 后重新 L2 归一化。约束：

- 只用 bfloat16 或 float32，**绝不使用 float16**（激活溢出会产生 NaN）。
- 查询带 `task: search result | query: ` 前缀，文档带 `title: … | text: …`，媒体不带前缀。
- 单图 280 token；视频每帧 140 token，处理器硬上限 32 帧 ⇒ 单个切片不超过 32 秒（默认窗口 16 秒、步长 12 秒）。
- 权重从 `models.google/embeddinggemma-2` 的镜像端点下载，可在设置里改端点顺序；下载可随时取消，断点续传。

### 怎么把模型取回本机

启动 Sevqo 就会自动开始下载这约 1.49 GB 权重（14 个文件，落在 `~/Library/Caches/Sevqo/models/google/embeddinggemma-2`）。没自动跑起来时，下面任意一处点「一键下载」就行，进度、速度、剩余字节就地显示，可中途取消并在下次续传：

| 位置 | 说明 |
|------|------|
| Spotlight（⌥ 空格）输入框正下方 | 弹出来就能点，不用先去完整窗口 |
| 完整窗口里「模型未就绪，仅按文件名与正文匹配」这行提示下面 | 搜索结果告诉你缺模型，就地就能补上 |
| 设置 → 模型 分组顶部 | 和端点、Python 路径在一起 |
| 完整窗口侧栏「模型」卡片 | 另外带文件明细、校验完整性、运行时信息 |

下载权重只需要网络，**不需要 Python**；Python 只是推理要用，没配好也会先把权重取回来。直连不通就在设置里填代理（默认 `http://127.0.0.1:7890`），只在确实有进程监听时才走代理，否则自动直连。

## 快速开始

前置：Rust ≥ 1.85、Node ≥ 20、Python ≥ 3.11（运行 sidecar 需要）。

```bash
# 1. 推理环境
python3 -m venv .venv
.venv/bin/pip install torch sentence-transformers av pillow pillow-heif pypdf psutil numpy

# 2. 权重（也可跳过，交给 App 首启自动下载）
#    默认落在 App 真正读取的缓存目录；给参数就是指定目录，SEVQO_MODEL_HOME 两边都认
.venv/bin/python tools/fetch_model.py

# 3. 桌面端开发运行
cd apps/desktop && npm install
npm run tauri dev

# 4. 打包
cd apps/desktop && npm run tauri build -- --bundles app   # 产出 Sevqo.app
../../tools/make_dmg.sh                                  # 产出可拖到「应用程序」的 .dmg
```

`tauri build` 默认的 DMG 步骤会调用 `bundle_dmg.sh`，那脚本让 Finder 排版图标，因此每次都要给终端授予「控制 Finder」的自动化权限；在干净或无人值守的环境里它会以 `failed to run bundle_dmg.sh` 结束。`tools/make_dmg.sh` 用 `hdiutil` 直接做同样的镜像（含 `/Applications` 快捷方式），不依赖权限，也不需要打开桌面窗口。

关键环境变量：`SEVQO_MODEL_HOME` 指定权重目录（默认 `~/Library/Caches/Sevqo/models/google/embeddinggemma-2`），`SEVQO_PYTHON` 指定 sidecar 解释器。索引数据在 `~/Library/Application Support/Sevqo/index.sqlite`，向量在缓存目录的 `vectors.f32`，日志在 `logs/`。

`Sevqo.app` 里内嵌了 sidecar 的 7 个 Python 模块（`crates/sevqo-engine/src/sidecar_assets.rs`），首次启动写到缓存目录的 `sidecar/` 并挂到 `PYTHONPATH`，所以装到「应用程序」后不依赖仓库布局；开发时仓库里的 `inference/` 优先，改模块不用重新编译。torch 这类体积巨大的依赖不能内嵌，打包版仍然需要一个装好依赖的 Python：在「设置 → Python 路径」里指到上面那个 `.venv/bin/python`，或让 `SEVQO_PYTHON` 指向它。

## 常用操作

- 用 ⌘K（Windows / Linux 用 Ctrl+K）聚焦主搜索框。用 ↑ ↓ 选择文件，回车打开，⌘⏎ 或 Ctrl+Enter 显示所在位置。未选中时回车打开首条结果。
- 直接拖入图片或视频，或点「图片或视频」粘贴路径。按 Esc 退出媒体搜索，回到原来的文字查询。
- 类型可以多选。「筛选」中可设置目录、大小、修改时间和结果数。停用当前筛选目录后，范围自动回到全部启用的目录。
- 窗口宽度不超过 1000 像素时，侧栏默认收起。点击搜索框左侧按钮可展开，管理搜索范围、索引和模型。重建索引、补建向量等操作在「索引维护与统计」中。

## 验证

桌面交互测试使用本机 Chrome、临时 Vite 服务和模拟 IPC 数据。先在 `apps/desktop` 安装依赖，再执行 `npm run test:ui`。可用 `CHROME_PATH` 指定 Chromium 可执行文件，用 `SHOTS=/tmp/sevqo` 保存主窗口、窄窗口与悬浮框截图。此测试不访问个人文件索引，实际模型推理、媒体解码和系统快捷键仍需单独验收。

```bash
python3 -m unittest discover -s tools -p 'test_fetch_model.py'   # 下载清单、校验、失败保护和续传
cargo test -p sevqo-engine                     # 单元与管线测试
cargo test -p sevqo-desktop --release          # 桌面壳：媒体协议的范围解析
.venv/bin/python tools/make_fixtures.py 12     # 生成可肉眼核对的冒烟语料
cargo run -p sevqo-engine --example smoke -- .research/fixtures   # 端到端：索引 + 关键词/语义/以图搜图/片段搜视频 + 视频切片
.venv/bin/python tools/eval_retrieval.py --images 1000 --queries 2000   # 检索质量与吞吐
```

`smoke` 默认使用独立临时索引。第二个参数可指定语料目录之外的空数据目录。测中文搜图时，把命名为 `<id>.jpg` 的图片与冒烟语料一起索引，另设 `SEVQO_SMOKE_CAPTIONS` 指向语料目录外的 JSON 文件，格式为 `{"captions":{"123":["一只狗在草地上奔跑"]}}`。它会在重开索引后用真实模型逐批编码标注，并在仅限图片的搜索结果中统计 R@1、R@5 和 R@10。

`eval_retrieval.py` 在 Flickr30k 的中文人工标注子集上测 t2i / i2i 的 R@1/5/10、768/512/256 三种维度、前缀消融，以及单图编码耗时与内存峰值。

<!-- BENCHMARK_TABLE -->

### 检索质量：Flickr30k 中文人工标注子集，1000 图 / 2000 查询

设备 Apple M1（8 核 / 16 GB），MPS + bfloat16，原始数据见 `.research/eval_results.json`。

| 配置 | t2i R@1 | R@5 | R@10 | i2t R@1 | 2000 查询 |
| --- | --- | --- | --- | --- | --- |
| 中文 + 查询前缀 · 768 | 0.790 | 0.943 | 0.970 | 0.975 | 35.0 s |
| 中文 + 查询前缀 · **512（默认）** | 0.783 | 0.937 | 0.967 | 0.973 | 32.0 s |
| 中文 + 查询前缀 · 256 | 0.757 | 0.932 | 0.963 | 0.963 | 31.8 s |
| 中文 · 无前缀 · 768 | 0.783 | 0.933 | 0.965 | 0.983 | 25.1 s |
| 中文 · 无前缀 · 512 | 0.783 | 0.924 | 0.962 | 0.983 | 23.3 s |
| 中文 · 无前缀 · 256 | 0.748 | 0.915 | 0.950 | 0.963 | 23.0 s |
| 英文原文 + 前缀 · 768 | 0.848 | 0.974 | 0.989 | 0.953 | 30.3 s |
| 英文原文 + 前缀 · 512 | 0.845 | 0.975 | 0.989 | 0.949 | 29.1 s |

- **512 是划算的那一档**：比 768 只丢 0.7 个百分点 R@1，向量文件和每次相似度扫描直接砍到 2/3；256 掉 3.3 个百分点，只留给内存极紧的设备。
- **切片是安全的**：截断到前 N 维再重新 L2 归一化，与模型原生低维输出等价（query 向量余弦 0.99997，R@1 0.8594 = 0.8594），所以换维度只是重写向量文件，不需要重新推理。
- **前缀消融在这个规模上几乎无差**（0.790 vs 0.783，R@10 0.970 vs 0.965）；查询前缀仍然保留，因为它对文档侧毫无代价、对长尾查询略有帮助。
- **英文比中文高 5.8 个百分点**（0.848 vs 0.790）：中文口语描述更依赖关键词通道兜底，这正是混合检索存在的理由。
- **吞吐**：单图 1.52→1.74 s（p50 1.67，p95 2.31），约 34 张/分钟；进程常驻峰值 ~1.07 GB。测速期间有 Rust release 构建抢占 CPU，纯索引时按 1.5 s/张 估算更准。

## 发布与应用内更新

发布默认由 GitHub Actions 完成：推一个 `v*` 标签，云端就依次做双架构构建 → Developer ID 签名 → 公证 → 装订 → minisign 更新包 → `latest.json` → GitHub Release。签名材料全在仓库 secrets 里，**不依赖任何一台机器的钥匙串**，所以从哪台电脑推标签都一样能发出去。为什么这么配、验收要实测哪几步，见 `docs/github-release-runbook.md`。

云端已实测（2026-10-15 dry run `38749873546`，不发任何东西）：Runner 上装证书、真试签、`notarytool submit` 到 `Accepted`（Apple 侧可查两条 dmg 记录）、装订之后才出 `.app.tar.gz` 并签名。唯一还没在云端跑过的是 `release` 任务本身，所以第一次正式发版要盯到 Release 资产与 `latest.json` 回读通过为止。

本机的两个脚本留作离线兜底（runner 排队、凭据轮换、断网时用），产出与云端同构：

```bash
bash tools/release_macos.sh      # 构建 → Developer ID 签名 → 公证 → 装订 → .dmg + .app.tar.gz + .sig + latest.json
bash tools/publish_release.sh    # gh 发布 Release，并回读 releases/latest/download/latest.json 确认生效
```

开关是仓库变量 `RELEASE_PROVIDER`：`github`（当前值，2026-10-15 起）走云端；`local` 让标签触发的 Actions 只跑前端和 Rust 验证，构建与发布任务跳过，由上面两个脚本在本机发。`publish_release.sh` 会检查产物、更新清单与远端 Release；发现同名 Release 时退出，不覆盖附件或说明。`SKIP_BUILD=1` 复用已构建的 `.app`，`SIGN_ONLY=1` 只签名不公证（自检用，不能用于正式发布）。

版本说明只有 `RELEASE_NOTES.md` 一个来源：本机脚本和 CI 都把它写进 `latest.json` 的 `notes`（更新卡片上唯一的文字），CI 还把它当作 Release 正文的开头。发版前先更新它，否则说明会停在上一版。

本机那把 Developer ID 不在登录钥匙串里，直接跑 `release_macos.sh` 会在签名这一步报 `no identity found`。发布时把证书导进一个一次性钥匙串，**追加**到用户搜索列表（`security list-keychains -d user -s 新钥匙串 原有钥匙串…`）并 `security set-key-partition-list -S apple-tool:,apple:,codesign:` 放行 `/usr/bin/codesign`，跑完删掉并还原搜索列表与默认钥匙串；只 `security create-keychain` 而不挂列表是不够的。

更新包用 minisign 签名，`cargo tauri signer sign --app-version` 会把版本号写进签名的 trusted comment：

- 私钥 `apps/desktop/src-tauri/.tauri/sevqo-updater.key`（连同 `.password`）已 gitignore，不进仓库。
- 公钥内嵌在 `tauri.conf.json` 的 `plugins.updater.pubkey`，更新源是 `https://github.com/misswell/Sevqo/releases/latest/download/latest.json`。
- 清单形状是 `{version, notes, pub_date, platforms:{"darwin-aarch64":{signature,url}}}`；签名与公钥不符的包不会被安装。
- `createUpdaterArtifacts` 刻意关着：本机的免签构建也能照常跑，签名由脚本自己完成。

`tauri signer` 没有 verify 子命令，所以加了一条 `--ignored` 测试来证明「发出去的包确实配得上仓库里那个公钥」：

```bash
bash tools/release_macos.sh && cargo test -p sevqo-desktop -- --ignored
```

CI 在 `.github/workflows/release.yml`。云端发布路线需要的仓库 secrets：签名的 `APPLE_DEVELOPER_ID_P12_BASE64` + `APPLE_DEVELOPER_ID_P12_PASSWORD`；公证二选一，`APPLE_API_KEY_BASE64` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER` 或 `APPLE_ID` + `APPLE_TEAM_ID` + `APPLE_APP_SPECIFIC_PASSWORD`（脚本优先用 API key，配了 API key 时后一条路线是死代码）；更新包的 `TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。这批已在 2026-10-14 由本机已有材料配齐，Runner 上的证书导入、真试签与公证接口连通都在 `probe-credentials` 里验过。想确认凭据是否还有效，手动跑一次 Release 并勾 `probeCredentials`：它只花十几秒，不构建也不发布。Windows / Linux 暂时不在发布线里；sidecar 依赖的 Python 打包在那些平台还没验证。

CI 的矩阵出 `aarch64` 与 `x86_64` 两个包，但 **Intel 包至今没被任何人在真机上打开过**——v0.1.2 及以前的正式产物只出过 arm64。在拿到一台 Intel 机器实测之前，`RELEASE_NOTES.md` 里不要写「支持 Intel」。

## 实跑验收清单

自动化回归见上面的验证命令和 [REVIEW.md](REVIEW.md)。以下项目需要在桌面应用或发行包中单独验收。

- [ ] **首启下载**：使用独立的空模型目录启动，自动开始下载并显示 14 个文件 / 1.49 GB 的进度；Spotlight 输入框下方、搜索结果的「仅按文件名与正文匹配」提示下方、设置 → 模型 顶部这三处都能就地看到「一键下载」并点它开始；能取消、能续传；**没配 Python 时也允许下载**；完成后悬浮框搜索不再提示「模型未就绪」。
- [ ] **装到应用程序后仍可用**：从 [Releases](https://github.com/misswell/Sevqo/releases/latest) 下最新那个 `Sevqo_v<版本>_macos_aarch64.dmg`，拖进「应用程序」并从那里启动（不是在仓库里跑），在设置里把 Python 路径指向装好依赖的解释器，语义搜索即可用；启动后缓存目录出现 `sidecar/sevqo_embed/`，日志里没有 `ModuleNotFoundError`。
- [ ] **断网也能双击打开**：把上面那个 dmg 拖进「应用程序」后**先断网**再双击。这一条查的是公证票据有没有进镜像——票据只装订在 dmg 上、镜像里那份 `.app` 没带时，第一次打开要联网查 cdhash，离线或验证服务不通就会被 Gatekeeper 拦下（具体文案随系统版本不同，没实测过哪一种，所以这条只能你断网点一次）。v0.1.3 及之前正是这个状态（`xcrun stapler validate <挂载点>/Sevqo.app` 报 `does not have a ticket stapled to it`），v0.1.4 起 CI 会先公证并装订 `.app` 再造镜像，并在挂载后复核。**注意这条和"功能对不对"是两件事**：公证只保证装得上，界面与检索的验收在下面 PO 各条里。只跑 `tauri build` + `make_dmg.sh` 的本机产物是 adhoc 签名、没公证，发给别人要 `bash tools/release_macos.sh`。
- [ ] **应用内更新**：启动约 20 秒后侧栏「关于与更新」自己显示检查状态；当前版本与 `tauri.conf.json` / Release 标签一致；手动「检查更新」在已最新时不动作，有新版本时显示版本号、发布时间和更新说明；「下载并安装」有进度条且下载途中可取消，装完自动重启，重启后版本号变化、索引与设置不受影响；把 `latest.json` 的签名改一个字符后再检查，应报签名校验失败而不是安装。
- [ ] **代理与直连**：在设置里填一个不通的代理后检查更新，日志出现「改走直连」并且最终仍拿到结果；填本机可用代理则走代理。关掉「启动时检查更新」后，启动不再发请求。
- [ ] **索引速度**：添加一个几百张图的目录，进度持续推进，实测约 1.5 s/张；期间搜索仍可用。
- [ ] **自然语言搜图**：用一句图里没出现的中文描述（「黄昏的海滩 有人骑车」）能命中对应图片。
- [ ] **精确文件名**：输入 `invoice_2026` 这类片段，目标排在第一且标为 keyword/both 通道。
- [ ] **文档全文**：PDF 正文里的一句话能搜到并显示摘要；GBK 老 txt、DOCX、HTML 同样命中。
- [ ] **以图搜图**：把一张已索引的图拖进主窗口或悬浮框，松手即出结果，且它自己排第一。
- [ ] **以视频片段搜视频**：拖入一段已索引的视频，标题变成「以视频片段搜视频」，结果里该视频排第一并带时间点；填入 `~/Movies/x.mp4` 这类路径同样可用。
- [ ] **视频时刻定位**：搜视频内容 → 结果里给出时间点；点击后在应用内从那一秒开始播放，进度条可拖（Range 请求）。
- [ ] **悬浮搜索框**：Alt+Space 在任意应用上唤起；空输入显示最近文件；Esc 依次退出「输入内容 → 图片 → 隐藏窗口」。
- [ ] **混合与降级**：关掉混合只剩关键词通道，语义无命中时仍能按文件名找到；停用某目录后其结果与视频流一起消失（403）。
- [ ] **增量索引**：新增 / 改名 / 删除文件后约半分钟内自动反映，重复扫描不会产生新向量行。
- [ ] **退出干净**：关闭应用后 `pgrep -f sevqo_embed` 无残留 Python，活动监视器里 sidecar 常驻约 0.7–1.0 GB。
- [ ] **失败面**：损坏图片 / 加密 PDF 标为失败并给出原因而不是崩溃；缺 HEVC 解码器时播放器提示而不是黑屏。

## 已知边界

- 音频索引未开启（模型有 300M 音频塔，接口已预留）。
- 移动端（Stage 05）尚未开始：引擎侧已按可复用设计，但 sidecar 依赖 CPython，iOS 需要换成 LiteRT-LM 的移动端运行时。
- 语义检索的召回率与图片密度相关：一张图里东西越多，越依赖关键词通道兜底，这也是混合检索存在的原因。
