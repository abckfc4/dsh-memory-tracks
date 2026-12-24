# dsh-memory-tracks 发行检查清单

面向维护者与贡献者的通用发布前检查。按当前版本实际状态逐项核对；不写具体机器的路径、账号或历史快照。

## 1. 版本与元数据

- [ ] `package.json` 的 `version` 与本次要发布的版本一致；`description` / `keywords` / `engines` 准确。
- [ ] `CHANGELOG.md` 有对应版本的条目，写清新增、兼容性、已知边界与未实测项；不把未发布版本写成已发布。
- [ ] 工作台显示的发行状态与 `index.js` 中的已发布版本清单一致：未发布的版本如实显示「x.y.z 未发布」，发布后再把该版本加入清单。
- [ ] README 顶部发行状态行、文档地图与实际一致。
- [ ] 版本号变更符合语义化版本：破坏性变更升 major，新增能力升 minor，修复升 patch。

## 2. 打包审查（`npm pack`）

- [ ] 在仓库根执行 `npm pack --ignore-scripts --json --pack-destination <临时目录>`，检查文件清单与大小。
- [ ] 包内**无** `.git/`、`node_modules/`、`*.tgz`、`*.log`、`.agent_history/`、`.model-cache/`、本地基准原始数据、临时文件、凭据或 trace。
- [ ] 必要内容在包内：`index.js`、`client.js`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`、`lib/`、`ui/`、`docs/`、`README.md`、`CHANGELOG.md`、`LICENSE`、`tests/`、`bench/gen-corpus.mjs`、`bench/m4-baseline.mjs`、`models/`。
- [ ] `package.json`：`dependencies` 为空（或不存在）、无 `optionalDependencies`；`@huggingface/transformers` 为可选 `peerDependenciesMeta`；`engines.dsh` 与 `allowScripts` 符合预期。
- [ ] 包内不含 `bench/results/`（含本机路径的基准原始数据）。
- [ ] 模型权重不在包内：`models/` 只留说明文件，`*.onnx` 条目 0；语义回忆需用户自行准备运行库与模型（见 `models/README.md`），插件不联网下载。
- [ ] 记录归档大小与 SHA-256，写在候选旁（不要写进包内文档，否则会改变归档本身）。

## 3. 干净安装（离线、临时 consumer）

- [ ] 临时目录 `npm init -y` 后：`npm install --offline --omit=optional --legacy-peer-deps --ignore-scripts <tgz>` 退出 0，`node_modules` 仅 `dsh-memory-tracks`。
- [ ] `import('dsh-memory-tracks')` 成功；`apply({ dir: 临时目录, edition: 'core' })` 注册 14 个工具。
- [ ] `mem_status` 报 `edition: core`、`toolCount: 14`、`dirWritable: true`、语义回退原因、`web.status: listening`。
- [ ] 安装包自带测试可跑：`node node_modules/dsh-memory-tracks/tests/doctor.test.mjs`。
- [ ] 未覆盖项如实记录（例如 pnpm 安装路径、真实语义模型加载未验证）。

## 4. 冷启动（隔离临时 `DSH_HOME`）

- [ ] 新建临时 `DSH_HOME`，profile 依赖指向安装包，`cordis.patch.yml` 只配临时数据目录、`edition: core`、`webPort`、关闭自动反思/自动归纳；LLM 指向本地 mock，不联网、不下载模型。
- [ ] 首轮工具列表含且只含 core 14 个 `mem_*` 工具。
- [ ] `mem_status` 输出与预期一致（档位、数据目录可写、语义回退、端口监听）。
- [ ] 会话落原文轨 → `mem_note` 落事实 → 重开进程 → `mem_recall` / `mem_read` 取回原话与事实。
- [ ] 验证本地 HTTP 防线：回环 `Host`、`x-wb-request`、非 JSON 415、未知路径 404、安全响应头齐全。

## 5. 回归与自检

- [ ] 在解包后的干净副本中跑全部测试（不依赖工作区未打包文件），逐项记录通过/失败/跳过数。
- [ ] `tests/selftest.mjs`、`tests/recall.test.mjs`、`tests/edition.test.mjs`、`tests/doctor.test.mjs`、`tests/upgrade.test.mjs`、`tests/safety.test.mjs`、`tests/reflect.test.mjs`、`tests/shadow.test.mjs`、`tests/bili-import.test.mjs`、`tests/index.test.mjs`、`tests/scale.test.mjs`、`tests/workbench.test.mjs` 全过。
- [ ] `tests/owner.test.mjs`（需宿主模块，`ELECTRON_RUN_AS_NODE=1`）通过；缺少宿主模块时如实跳过。
- [ ] 新增能力对应套件通过：`usefulness`、`workbench-ui`、`meow-import`、`mainline-switch`、`distill-key`、`distill-dpapi`、`distill-neutral`、`distill-privacy`、`distill-ui`、`http-defense`、`product-readiness`、`product-readiness-ui`、`a11y-ui`、`visual`。
- [ ] UI 套件需要本机 Edge/Chrome（可用 `EDGE_PATH` / `CHROME_PATH` 指定），找不到浏览器时如实 skip；截图目录由 `WB_SCREENS_DIR` 指定，默认写系统临时目录。
- [ ] 偶发失败的套件连续多跑几次确认根因；只修等待/重试或环境判断，不放宽断言。
- [ ] `node --check` 对改动源码/测试及前端脚本通过。

## 6. 数据升级 / 恢复

- [ ] `upgrade.test.mjs`：旧版本数据被新版 `full`/`core` 直接读取，计数/检索/导出一致，只读前后 `raw/`、`facts.jsonl` 哈希不变，无迁移标记；新版用后旧版回读不抛错且可继续写。
- [ ] `safety.test.mjs`：备份 → 拷出 → 清空 → 恢复 → 再检索闭环；只补缺不覆盖；恶意包 `EUNSAFEPATH`、坏包 `EBADARCHIVE`；不可写目录；并发写；隔离 profile 卸载/重装不删数据。
- [ ] 所有测试只使用临时目录；真实用户数据目录不被读写。

## 7. 隐私与安全审查

- [ ] 包内与仓库文档不含个人路径、用户名、主机名、账号、密钥或真实私人数据；测试与 fixture 全部为虚构或中性合成数据。
- [ ] 测试中机器相关路径通过环境变量或临时目录/用户主目录动态解析。
- [ ] 扫描包内所有文本文件：无真实 API Key / token / 口令；示例 Key 均为明显假值（如 `sk-test-…`、`sk-demo-…`）。
- [ ] 模型归纳只发送公开、有效、未被取代、未过期、`audit` 通过的事实；`ns=private` / `ns=isolated` 不外发；原话不外发。
- [ ] API Key 不在数据目录、备份、导出、日志、异常或接口回显中出现；`distill.json` 使用系统保护存储（Windows DPAPI / Electron `safeStorage`）或 fail-closed。
- [ ] 工作台页面全部本地资源、无外链、无内联事件、无 `innerHTML`；CSP 为 `default-src 'self'`。
- [ ] README / SECURITY / FAQ 如实写：记忆读写本地；自动归纳默认关；owner 压缩在 `full` 未显式关闭时默认开启并把被压缩区间的会话消息发给所配置模型，`core` 强制关；不夸「绝对安全」；明文 JSONL、无静态加密；写清威胁模型能防/不能防。

## 8. 发布执行（由维护者在获得批准后完成）

- [ ] 确认用户/维护者批准发布。
- [ ] `git commit`、`git tag v<version>`、`git push`（含 tag）。
- [ ] `npm publish`（dist-tag `latest`）与 GitHub Release。
- [ ] 发布后把新版本加入 `index.js` 的已发布版本清单并更新 README / CHANGELOG 发行状态行。
- [ ] 回滚路径：`npm dist-tag add dsh-memory-tracks@<previous> latest` 并处理 tag；数据格式未变时旧版可直接读新版数据。

## 9. 未覆盖 / 风险（发布前需知情）

1. pnpm 安装路径与 `ERR_PNPM_IGNORED_BUILDS` 放行行为未在真实 pnpm profile 复验（npm 路径已实测）。
2. 语义模型需要用户自备运行库与权重；缺库或权重时退回字面检索，插件不联网下载。
3. 冷启动验收使用本地 mock 模型（不联网），未用真实在线模型；真实宿主内性能基准未覆盖。
4. 视觉与可访问性在 Edge 无头直连 `/ui` 验证，未在真实宿主面板 iframe 内实测；未在 macOS/Linux 浏览器实测。
5. macOS Keychain / Linux 的密钥存储 `unsupported` 分支仅静态审查与注入模拟，未在真实系统实测。
6. 万级语料下 `mem_search` 略慢；首次建索引一次性耗时与事件循环单次阻塞；索引缓存约原文 7 成；十万文件/真实只读卷/网络文件系统未全覆盖。
7. 真实用户数据目录与宿主配置全程未在测试中触碰；真实数据升级/恢复只在虚构 fixture 与临时目录验证。
