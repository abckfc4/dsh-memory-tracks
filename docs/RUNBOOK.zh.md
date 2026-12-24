# 升级 / 回滚 / 故障排查 Runbook（草稿）

> 面向 dsh-memory-tracks 用户与维护者的操作手册草稿。全部命令与路径为**通用合成示例**（用户名一律 `you`、目录一律示例值）；不同机器的安装路径以 `npm root -g` / 宿主配置为准。
> 本文档如实标注已实测与未实测的边界；不夸大跨平台覆盖。

---

## 0. 你需要先知道的

- **数据与插件分离**：记忆数据默认在 `~/.dsh/memory-tracks`（Windows 为 `C:\Users\you\.dsh\memory-tracks`），插件本体在宿主 profile 的 `node_modules` 里。**升级/卸载插件不动数据目录**。
- **密钥单独存放**：模型归纳的 API Key 存在用户配置目录的 `distill.json`（Windows `%APPDATA%\dsh-memory-tracks`），**不在记忆数据目录**——所以它不进备份包、不进 `mem_export`。
- **离线边界**：记录、召回、整理、备份这些本地功能不联网，`core` 强制关闭模型路径。联网只发生在显式配置的模型归纳、可选语义模型准备，以及 `full` 下默认开启的 owner 对话压缩（可显式 `owner: false` 或在工作台停用；会把被压缩区间的会话消息发给当前配置的模型）。

## 1. 升级（npm 安装路径）

```bash
# 1) 先备份（永远第一步）
#    在 DSH 对话里执行：mem_backup  label:升级前
#    备份落在 <数据目录>/backup/ 下，形如 dsh-memory-tracks-backup-20260101-120000.tgz

# 2) 升级（宿主 profile 内）
dsh plugin --profile <你的profile> -- upgrade dsh-memory-tracks   # 以宿主 CLI 为准
#    或在你的 profile 目录里：
cd ~/.dsh/profiles/<你的profile>
npm install dsh-memory-tracks@<目标版本> --omit=optional --ignore-scripts

# 3) 验证
dsh plugin --profile <你的profile> -- list | grep memory-tracks
#    重启 DSH 后在对话里：mem_status  → 应显示新版本、edition 与数据计数不变
```

**升级后自检清单**
- [ ] `mem_status` 正常返回，`facts` 计数与升级前一致
- [ ] `mem_recall` 能取回升级前的事实
- [ ] 工作台 `/ui` 打开正常
- 配置了模型归纳的：工作台「自动整理 → 模型归纳设置」显示密钥保护状态（如「Windows DPAPI」），未配置的显示未配置（正常）

## 2. 回滚

```bash
# 回到上一个版本
cd ~/.dsh/profiles/<你的profile>
npm install dsh-memory-tracks@<旧版本> --omit=optional --ignore-scripts
# 数据格式未变时旧版可直接读新版数据（1.x 系列互相兼容，见 CHANGELOG 的兼容性说明）
```

数据不需要回滚动作：升级不会改写数据文件（只追加）。若你怀疑数据出问题，用 `mem_restore`（只补缺、绝不覆盖）：

```bash
# 在 DSH 对话里：
mem_restore  path: C:\Users\you\.dsh\memory-tracks\backup\dsh-memory-tracks-backup-xxxx.tgz  dryRun: true
# 确认「可补 N 个」符合预期后再 dryRun: false
```

## 3. 备份与恢复

- **备份**：`mem_backup` → `<数据目录>/backup/`。建议每周一次；重要操作（升级、大批量导入）前必做。
- **恢复**：`mem_restore` 只补本地没有的文件，不覆盖、不删除已有内容。
- **导出**：`mem_export` 生成可读归档（同样不含 Key）。
- **把备份放两处**：`backup/` 目录在数据目录内；建议定期把 `.tgz` 拷一份到数据目录之外（如移动硬盘/网盘的加密空间）。

## 4. DPAPI 换机 / 换用户后密钥失败的排查

**现象**：换了电脑、重装系统、或换了 Windows 用户后，工作台显示「已保存的密钥无法解密」。

**原因（预期行为，不是 bug）**：Key 用 Windows DPAPI（CurrentUser）加密，密文绑定原机器的当前用户凭据；拷走 `distill.json` 到别的机器/用户解不开——这正是它防「备份被拷走」的设计。

**处理**：
1. 工作台「模型归纳设置」→ 点「清除密钥」；
2. 重新输入 Key 保存（新机器会重新加密）；
3. 或改用环境变量（`DASHSCOPE_API_KEY` / `OPENAI_API_KEY`，按所选 provider）或 `distillKeyPath` 指向的 keyfile，避开本机加密绑定。

**macOS / Linux 用户**：系统保护存储在非 Windows 平台为 fail-closed（`storage_unsupported`）：界面会显眼提示，Key 无法保存到文件，可用环境变量 / keyfile 方式（见 ADVANCED 文档「密钥存储」）。macOS Keychain 路径未在真实 Mac 实测。

## 5. 彻底关闭模型联网

按需选择层级：

1. **关自动归纳**（保留手动测试能力）：工作台「自动整理」关掉「每日归纳」与「自动归纳」两个开关；或 YAML 里 `distillDaily: false`、`autoDistill: false`。
2. **不配 Key**：清除密钥、不设环境变量/keyfile → 归纳功能处于未配置态，永不发请求。
3. **core 档位**：YAML `edition: core` → 模型归纳模块整体关闭（14 个核心工具，无任何联网通道）。
4. **彻底卸载**：
   ```bash
   dsh plugin --profile <你的profile> -- remove dsh-memory-tracks
   # 数据目录 ~/.dsh/memory-tracks 不会被删除；确认不再需要后手动删除即可
   # 如需清除密钥残留：删除 %APPDATA%\dsh-memory-tracks\distill.json
   ```

## 6. 常见故障速查

| 现象 | 先查 | 处置 |
|---|---|---|
| `mem_status` 报数据目录不可写 | 数据目录是否被只读/被占用 | 去掉只读属性；确认没有另一个 DSH 进程在写 |
| 工作台打不开（404/空白） | `mem_status` 的 `web.status` 是否 `listening`；端口是否被占 | YAML 改 `webPort`；放行本机回环防火墙 |
| 召回变慢 | 数据量是否大增 | 正常（万级语料略慢）；`mem_search` 有索引缓存 |
| 归纳报 `no_key` / `no_provider` | 是否选了 provider/model、是否配了 Key | 工作台补配置；本地回环端点可无 Key |
| 归纳报 401/404/429 | Key 有效性、Base URL、模型名 | 按错误提示检查；429 稍后再试 |
| 「旧版 Key 记录未绑定服务目标，已忽略」 | 旧版本升级上来 | 按提示重新输入一次 Key 即可 |
| 备份/恢复报 EUNSAFEPATH | 备份文件路径是否在数据目录外/含 `..` | 把备份文件放回 `<数据目录>/backup/` 再恢复 |

## 7. 维护者：发布后独立验收

```bash
# npm publish 完成后，一条命令验收线上包：
node scripts/verify-published-release.mjs dsh-memory-tracks@<版本>
# 依次校验 registry 元数据、tarball integrity、文件清单、私密标记、CLI smoke；
# --json 输出机器可读结果；--skip-smoke 跳过功能冒烟。

# 拿到真实凭据后的模型服务实机冒烟（绝不默认联网）：
node scripts/provider-live-smoke.mjs --dry-run --provider dashscope --model <模型名>   # 先看计划
DASHSCOPE_API_KEY=<你的Key> node scripts/provider-live-smoke.mjs --yes --provider dashscope --model <模型名>
```

## 8. 已实测与未实测边界（如实）

- **已实测**：Windows 11 + Node 22/24 的升级/回滚/备份/恢复（临时目录隔离演练）；DPAPI 加解密与换绑定拒绝；npm 离线安装路径。
- **未实测**：真实 macOS / Linux 桌面环境的完整流程（含系统保护存储 fail-closed 分支，仅静态审查与注入模拟）；pnpm 安装路径的 `ERR_PNPM_IGNORED_BUILDS` 放行；真实宿主面板 iframe 内的完整回归。
- 示例中的版本号、路径、端口均为合成值，请按实际替换。
