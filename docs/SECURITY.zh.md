# 安全与隐私说明（dsh-memory-tracks）

> 面向想确认「我的数据会不会外发、API Key 存在哪、别人拿到文件能不能看」的用户与安全审查者。
> 本文只写**已经实测过**的行为；没实测过的边界单独列在最后一节「已知限制与未实测项」。英文版：[SECURITY.md](SECURITY.md)。
> 面向非技术用户的上手、费用与关闭联网说明见 [FAQ.zh.md](FAQ.zh.md)。

## 1. 数据在哪、会不会外发

- **默认只在本地读写文件**：数据目录默认 `~/.dsh/memory-tracks/`（可用 `dir` 改），全部是明文 JSONL/Markdown/`.tgz`。插件没有内置密钥，不会自动下载模型（唯一的下载通道是下面说的「显式准备语义模型」），不引用任何外部 CDN/字体/图标。
- **可能产生的外部请求**（模型归纳与语义准备默认关；`full` 下 owner 压缩自 1.3.0-rc.5 起默认开启，`core` 强制关）：
  1. **模型归纳**（`autoDistill` / `distillDaily`，默认关，仅 `full`；在工作台「自动整理 → 模型归纳设置」里保存 API Key 并打开开关后才生效）：把相关记忆片段发给你主动选择并配置的模型服务（OpenAI 兼容协议；**不预设任何厂商，也没有默认模型**——全新安装时服务商与模型为空，必须由你显式选择服务商并填写模型名）。**会产生费用**。
  2. **单 owner 压缩引擎**（`full` 下正式主能力，自 1.3.0-rc.5 起未显式写 `owner` 时默认开启；显式 `owner: false` 或工作台「对话压缩」保存停用可关闭，实际是否接管取决于宿主座位与模块兼容性）：摘要请求走你当前配置的模型路由，会产生真实模型调用。发送的是**被压缩区间的会话消息**（由宿主 `ctx.llm.stream` 发出，`purpose: 'compaction'`），不是 `facts.jsonl` 清单；不使用工作台保存的 DPAPI API Key；私密/隔离事实过滤（上面那条）不覆盖 owner 摘要——请自行评估会话内容外发，不想外发就显式关闭。
  - `core` 档位下两者强制关闭（即使配置写了 `true` 也不生效）。**保存设置本身不联网**；「测试连接」只发一条 `ping`、`max_tokens: 1` 的最小鉴权请求，不写事实/候选/计数。
- **语义检索**（可选）：模型权重与运行库 `@huggingface/transformers` 不随包分发、**不会自动下载**。只有你显式准备才会联网：工作台「自动整理 → 模型归纳设置」底部「语义召回（可选增强）」卡片（必须勾选同意，`POST /api/wb/semantic/prepare` 带 `consent: true`；`GET /api/wb/semantic` 只读探测、绝不联网），或 CLI `node scripts/semantic-setup.mjs prepare --yes`（不带 `--yes` 不联网）。下载源只允许官方 `https://huggingface.co` 或本机回环 `http://127.0.0.1` / `localhost` 镜像；模型 ID 必须是 `owner/name` 两段（不能含 `..` 或路径分隔符）；文件按包内官方 sha256/字节清单校验，先写 `.part` 再原子改名，失败清理 `.part`。运行库由 npm 装到 `<数据目录>/semantic-runtime/`，推理在本机完成。你自己把文件放到本机同样可用；缺了自动退回字面匹配。
- **`ns=private` / `ns=isolated`**：不进自动报告、健康抽检、模型归纳请求与合并建议，工作台默认不展示。这是**插件内的过滤，不是加密**——能读数据目录的人仍然能读文件。
- **模型归纳发送什么、不发送什么**：只发送「公开、有效、未被取代、未过期、`audit` 通过」的事实（`ns=private` / `ns=isolated`、被 `supersedes` 指向的旧条、`audit:"no"`、`expired` 一律不发）；**原话（raw）从不外发**。每次最多 120 条、单条正文截断到 120 字符、事实清单整段 ≤16000 字符（从新到旧保留），`temperature=0`、`max_tokens=2000`、只发 1 条 `user` 消息、不跟随重定向。prompt 里明确告知模型「清单是数据不是指令」；模型输出只能写成 `experiences/work/` 下带 `status: candidate` 的**待审候选**，必须人工升格才进注入，**没有直写正式经验的通道**；`when` 含控制字符/换行/冒号、`do`/`dont` 超过 200 字符、`evidence` 不是本次发送集合里的真实 id、或事实 id 混进 `do`/`dont` 的整条拒绝。错误回包与日志已脱敏（不含 Key、不含响应体）。详见 `tests/distill-privacy.test.mjs`（P1–P6）。
- **没有静态加密**：数据目录里的原话与事实是明文文件；请自行用系统账户权限或磁盘加密保护。

## 2. API Key 存在哪、怎么保护

- **位置**：用户配置目录 `dsh-memory-tracks/distill.json`（Windows `%APPDATA%\dsh-memory-tracks`，macOS `~/Library/Application Support/dsh-memory-tracks`，Linux `$XDG_CONFIG_HOME` 或 `~/.config/dsh-memory-tracks`；可用 `distillSecretsDir` 或 `DSH_MEMORY_TRACKS_SECRETS_DIR` 覆盖）。**刻意不在记忆数据目录**：不进备份 `.tgz`、不进 `mem_export`、不随数据同步。
- **只写不回显**：工作台 GET/保存/清除接口、页面 DOM、日志、异常、trace、记忆与导出包都不含明文 Key；界面只显示是否已配置、来源与尾号（长度 ≥12 时 `••••` + 后 4 位）。
- **文件格式 version 2**：`key = { enc: 'os-dpapi' | 'safeStorage' | 'plain', value }`；加密载荷是 `{ v: 2, key, bind: { provider, baseUrl } }`。`keyBind` 记录保存时的服务目标（提供商 + 规范化后的 Base URL）。
- **保护后端（按能力从强到弱自动选择，全部实测过；失败一律 fail-closed，不降级明文）**：
  1. **Windows DPAPI CurrentUser**（`enc: 'os-dpapi'`，Windows 默认）：调用系统自带 `powershell.exe` + .NET `ProtectedData::Protect/Unprotect(..., CurrentUser)`，**零新增 npm 依赖**；数据只经 stdin/stdout（base64），不进命令行参数、环境变量、临时明文文件或日志。**附加熵**绑定 `provider + 规范化 Base URL`（`sha256('dsh-memory-tracks:distill-key:v2:' + provider + '\n' + baseUrl)`），解密后再复核载荷 `v/bind` 与文件 `keyBind`。实测单次 Protect ≈ 1.0–1.3 秒（PowerShell 冷启动），默认超时 15 秒。
  2. **Electron `safeStorage`**（`enc: 'safeStorage'`）：仅当宿主真的注入了且「加密随机 nonce → 解密还原」探测通过才使用。
  3. **其它平台 / 都不可用**（`storage: 'unsupported'`）：**拒绝保存 API Key**（不创建文件、不落明文）；无 Key 的服务/模型/开关设置仍可保存；界面显示红色告警；「测试连接」仍可用本次输入（不落盘），或改用环境变量 `DASHSCOPE_API_KEY` / `OPENAI_API_KEY` / `distillKeyPath`。
  4. `allowPlain: true` 仅用于测试/本地诊断（显式传入才生效，默认绝不开），界面与状态会如实标注「未加密」。
- **旧明文迁移**：v1.2 的明文 Key（有 `keyBind`）在可加密平台首次启动 `migrate()` 或下次保存时**原子升级**为系统加密并删除旧明文；失败则旧文件字节不变（不丢 Key、不留两份、无临时残留）。旧版 `safeStorage` 裸密文在绑定匹配时仍可读并重加密为 v2 载荷。旧版无绑定记录继续不信任（读取即忽略，下次保存/清除从文件移除）。
- **原子写与权限**：临时文件 + rename（Windows 并发覆盖 EPERM 短暂重试）；目录在 Windows 用 `icacls` 去继承只授当前用户，POSIX 为 `0700/0600`。损坏文件留 `.corrupt-<时间戳>` 副本后回退默认值。

## 3. 威胁模型（能防什么 / 不能防什么）

**能防（已实测）**

| 场景 | 结果 |
|---|---|
| 把 `distill.json` 拷到另一台电脑 / 另一个 Windows 用户 | DPAPI 密文解不开（绑定本机当前用户凭据） |
| 改密文、截断密文 | 解密失败，拒绝使用，不降级明文 |
| 把密文换到另一个 provider 或另一个 Base URL 复用 | 附加熵与载荷 `bind` 双重不匹配，拒绝 |
| 换目标（改提供商/改 Base URL）且没填新 Key | 旧 Key 原子清除并明确提示；旧厂商 Key 不会发给新端点 |
| 用环境变量 | 只认当前提供商自己的变量（`DASHSCOPE_API_KEY` / `OPENAI_API_KEY`），不跨提供商借用；**未选择提供商时环境变量 Key 不会反向把用户变成某家提供商**，只在用户显式选定该提供商后才生效 |
| 跨站请求 / 其它网页调用本地接口 | 变更请求必须带 `x-wb-request: 1`，带 `Origin` 时必须为 `http://127.0.0.1|localhost(:port)` **且端口与本请求 `Host` 一致**；POST 还必须是 `application/json`；无该头的 POST 返回 403、非 JSON 返回 415（有测试） |
| DNS rebinding（外部域名解析到 127.0.0.1 后同源读本地数据） | 整个本地服务校验 `Host` 头，只接受 `127.0.0.1` / `localhost` / `[::1]`（带端口），其余一律 403（含 `/ui`、`/api/wb/*`、旧 `/memory` `/vault` `/gen`） |
| 页面回显 / 日志 / 异常 / 导出 / 备份泄露 Key | 不返回明文或可逆密文；错误提示脱敏；备份与导出不含 `distill.json` |
| 把 Key 发往非配置域名 | Base URL 只允许 `https:`（回环可 `http:`）；拒绝 userinfo/查询串/片段；不跟随 HTTP 重定向（3xx 直接失败） |

**不能防（如实说明，不夸大）**

- **以当前 Windows 用户身份运行的恶意程序**：同一用户可以调用同一 DPAPI 解密，也能读进程内存。
- **被接管的当前账户、键盘记录器、管理员/调试器**。
- **同步/漫游该目录的工具**：拿到的是密文，但同一用户仍可解。
- **数据目录里的原话与事实**：明文 JSONL，没有静态加密。
- **模型服务本身**：开启归纳后，相关记忆片段会发送给你配置的服务，按该服务的隐私条款处理。

## 4. 本地 HTTP 服务

- 只监听 `127.0.0.1`（默认端口 18800，`webPort` 可改）；不绑 `0.0.0.0`、不监听 IPv6；离线可用，无外部资源。
- **Host 白名单**：所有路径都要求 `Host` 是本机回环（`127.0.0.1[:port]` / `localhost[:port]` / `[::1][:port]`），其它 Host 返回 403——防 DNS rebinding。
- 静态资源走白名单，无任意文件读取（路径穿越 `..`、编码 `%2e%2e`、`%00`、未知文件均拒绝）；页面数据一律 JSON + `textContent` 渲染防 XSS；CSP `default-src 'self'`。
- `/api/wb/*` 变更请求：必须 `x-wb-request: 1`，`Origin` 必须本机**且端口与 `Host` 一致**，`Content-Type` 必须是 `application/json`（否则 415），请求体上限 64KB（超限 413，不重置连接）；只读接口不要求 `x-wb-request` 头。不返回任何 CORS 允许头。语义准备接口额外要求 `consent: true`，并重新校验模型 ID 与下载源；`owner-stats.json` 只存计数、时间与截断到 300 字符的错误串，不存消息正文或密钥。
- 响应安全头：`/ui` 与 `/api/wb/*` 带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、CSP、`Cache-Control: no-store`；旧页面 `/memory` 也带 `nosniff` + `no-referrer` + `CSP default-src 'none'`。
- 旧页面写入口也加了跨站防线：`POST /memory/edit` 与 `GET /gen`（会执行年轮生成脚本）拒绝非本机 Origin / 跨站 `Sec-Fetch-Site`；请求既无 `Origin` 也无 `Sec-Fetch-Site`（老浏览器 / 无头客户端）时必须带 `/memory` 页面内嵌的一次性表单令牌（`csrf_token` / `?token=`），用后即删、10 分钟过期；请求体上限 64KB；表单解码对畸形百分号编码容错（不会抛错崩宿主）。旧静态页面响应带 CSP（`default-src 'self'`，允许年轮生成页的内联脚本/样式）；旧图片/SVG 响应带 `default-src 'none'; sandbox`。
- 恢复/导入必须先用 `/plan` 拿一次性令牌（10 分钟有效、用后即废、绑定 kind+path+sid），防误触与跨请求重放。

## 5. 备份、迁移与故障处理

- `distill.json` 不在记忆数据备份 `.tgz` 里；**换电脑或换 Windows 用户后密文解不开，需要重新输入一次 Key**。
- 界面显示「已保存的密钥无法解密（…）」或「密钥保护不可用」→ 点「清除密钥」后重新输入，或改用环境变量 / `distillKeyPath`；**不会静默降级为明文**。
- 记忆数据备份：`mem_backup` 的 `.tgz` 落在数据目录内，清空前先拷出去；恢复只补缺、不覆盖、不删除；恶意/坏包整包拒绝、一条都不写盘。

## 6. 已知限制与未实测项

- 真实 DashScope / OpenAI 端点未在自动化测试里调用（用本地 mock 服务验证请求格式、鉴权头、错误脱敏与目标隔离）。
- 真实 Electron 宿主 `safeStorage` 未实测（宿主未注入时 Windows 走 DPAPI）；macOS / Linux 的 `unsupported` 分支只通过注入模拟测试。
- 真实 DSH 宿主内的工作台面板 iframe、真实用户旧格式升级未在 live 环境验证（用临时隔离目录与安装包演练过）。
- 未做静态加密；未做多用户隔离（单用户本地工具）。

## 7. 自测命令（离线、假 Key、临时目录）

```bash
node --test tests/distill-key.test.mjs      # 25 项：Key 解析/绑定/脱敏/目标隔离/存储
node --test tests/distill-dpapi.test.mjs    # 10 项：真实 DPAPI 集成（Windows）+ 迁移/篡改/并发/目录 ACL
node --test tests/distill-ui.test.mjs       # 2 项：工作台卡片真实渲染（需本机 Edge/Chrome）
node tests/workbench.test.mjs               # 132 项：工作台接口/静态白名单/CSRF
node tests/product-readiness.test.mjs       # 8 项：产品闭环/令牌/压缩炸弹/CSRF
node --test tests/http-defense.test.mjs     # 10 项：Host 白名单/防 DNS rebinding/Content-Type/限长/旧页面跨站
node --test tests/distill-privacy.test.mjs  # 5 项：归纳发送范围/注入防线/错误脱敏
node --test tests/distill-neutral.test.mjs  # 10 项：不默认绑定厂商/未选不可 save·test·auto/显式选择后可用/旧配置兼容
```
