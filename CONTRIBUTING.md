# 参与贡献（CONTRIBUTING）

感谢愿意贡献！这是一个本地优先的 DSH 记忆插件（Node.js ≥ 22，ESM，**零新增运行时依赖**）。贡献门槛不高，请先读完这页。

## 快速上手（不装任何依赖）

```bash
git clone <本仓库>
cd dsh-memory-tracks
# 核心测试（无需 npm install）
node tests/selftest.mjs
```

本仓库 **npm install 不是必需的**：核心与全部测试只依赖 Node 内置模块。`package.json` 里只有可选 peer dependencies（语义检索运行库与 DSH 宿主包），不装也能开发、测试、打包（`npm pack --ignore-scripts`）。

## 测试全景与前置条件

- **不需要任何前置**：`selftest`、`workbench`、`edition`、`index`、`doctor`、`recall`、`usefulness`、`reflect`、`safety`（无 DSH CLI 时跑 105 项，设 `DSH_CLI_BIN` 后 110 项）、`upgrade`、`shadow`、`bili-import`、`scale`、`meow-import`、`mainline-switch`（`node tests/<名字>.test.mjs`，旧式自计通过/失败）；以及 node:test 套件 `distill-key`、`distill-neutral`、`distill-privacy`、`distill-dpapi`（部分用例）、`http-defense`、`legacy-csrf`、`product-readiness`、`provider-live-smoke`、`verify-published-release`（`node --test tests/<名字>.test.mjs`）。
- **需要浏览器（headless Edge/Chrome CDP）**：`visual`、`a11y-ui`、`distill-ui`、`workbench-ui`、`product-readiness-ui`——在无浏览器的环境（含 CI 容器）会如实 skip 或不可运行，不要假绿。
- **需要 Windows（真实 DPAPI 往返）**：`distill-dpapi` 的真实加密往返用例（`IS_WIN` 之外的部分会跳过）；非 Windows 平台按设计验证 fail-closed 分支。
- **需要 DSH 宿主模块**：`owner`（单 owner 压缩引擎，用 Electron-as-node + `DSH_HOST_NODE_MODULES` 指向宿主 node_modules）与 `safety` 的 CLI 档（`DSH_CLI_BIN`）——维护者环境才有，PR 不要求跑，但请在 PR 里说明「未跑 owner」。

改动后建议：跑与你改动文件相关的套件 + `node --check` 每个改过的 JS/MJS 文件；改了打包内容就 `npm pack --ignore-scripts --dry-run` 看清单。

## 提交的隐私红线（重要）

这个项目处理记忆数据，仓库与所有产物必须保持**公开可用**：

- **只提交合成/中性数据**：测试用例需要的记忆内容用虚构文本（可用 `bench/gen-corpus.mjs` 生成）；不要提交你的真实记忆、原话、导出、备份（`export/`、`backup/*.tgz`、`.repair` 副本等）；
- **不提交任何凭据**：真实 API Key（含截断/尾号/base64）、token、口令；测试里的 Key 必须是明显的 `sk-test-…` 形态占位；
- **不提交个人环境信息**：真实用户目录路径、机器名、主机名（截图里出现也要遮蔽）；
- **不提交内部工作产物**：迭代报告、候选包评审记录、`.tgz`、`bench/results` 生成物、临时脚本；
- **不引入外部依赖**：零新增运行时依赖是硬约束；UI 不用外链资源（无 CDN/远程字体/在线图标）。

PR 描述请写清：改了什么、为什么、跑了哪些测试（真实数字，别只写「全过」）、未测的边界如实说明。

## CI 说明（如实）

仓库带有 GitHub Actions 工作流（`.github/workflows/ci.yml`），但**尚未推送在线验证**——矩阵（Node 22/24 × ubuntu/windows）、Linux 上的 fail-closed 分支、Windows runner 的 DPAPI 真实往返、headless 浏览器安装等，都要等维护者推送后首次运行才能确认。当前所有绿色数字都来自本地实跑，不代表在线 CI 状态。

## Issue / PR 沟通

- Bug 与功能建议请用 issue 模板（版本/系统/复现步骤/脱敏证据）；
- **安全问题不走公开 issue**，按 [SECURITY.md](SECURITY.md) 的私密渠道报告；
- 提交信息用简洁祈使句（中文或英文均可）；一个 PR 聚焦一件事；
- 不要求 CLA；署名按 Git 自身记录即可。
