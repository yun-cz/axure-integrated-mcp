# axure-integrated-mcp

## 项目简介

`axure-integrated-mcp` 是一个面向 Axure RP 9 的一体化 Model Context Protocol（MCP）集成服务（`1.0.0`），在单一 stdio 入口中提供 **Windows Axure RP 9 桌面实时桥接（live bridge）**、**托管工作区目录守卫（workspace guardrails）**、**Studio 往返同步（round-trip sync）**，并整合 **zee-rp 0.4.8** 的 RP/1 创作、原生文件编辑、图像还原和设计检查能力。

---

## 核心能力

- **Windows Axure RP 9 实时桌面桥接（`live`）**：通过进程内 `.NET AppDomainManager` 与本机命名管道直接连接正在运行的 `AxureRP9.exe 9.0.0.3727`，在 RP9 主 UI 线程上执行可撤销的原生编辑事务，无需键鼠模拟或抢占前台焦点。
- **双层工作区目录守卫（Workspace Guardrails）**：Node 调度层与 C# 桌面桥层双重校验路径边界，强制所有写入落在受管工作区 `workspace/` 内；禁止覆盖原稿，通过显式签出工作副本（`axure_file_checkout`）隔离编辑，并拦截符号链接、Junction、硬链接与只读文件。
- **Studio 往返同步（Round-Trip Sync）**：支持在 Studio 中编辑、导出原生 `.rp` 基线，并在桌面端修改后通过 `studio_merge` 先预览差异与冲突（校验 `previewHash` 与 `baseRevision`），确认无冲突后再以幂等键安全回填。
- **原生原型与元件库工具（`file`）**：支持范例与能力查询、原型生成、图像还原、增量修订、源码/原生文件同步、诊断、原生 `.rp` 结构与交互检查、结构化补丁写入、`.rplib` 元件库索引与元件克隆，以及无头浏览器交互回放验证。
- **Studio 设计工具**：支持阶段规划、视觉审计与修复建议、媒体导入、操作状态查询，并保留导出和原生往返合并。

---

## 架构

```text
AI Client (Codex / Antigravity / MCP Host)
        │  MCP over stdio (JSON-RPC)
        ▼
┌──────────────────────────────────────────────────────────┐
│  src/index.mjs  ──  MCP 工具注册与 Schema 校验层 (29 Tools) │
└──────────────────────────┬───────────────────────────────┘
                           ▼
┌──────────────────────────────────────────────────────────┐
│  src/dispatch.mjs  ──  三模式路由 + Workspace 目录守卫层   │
│   ├─ target="file"   → 副本签出、原生读写、原型生成与校验   │
│   ├─ target="studio" → Studio 工程操作与 preview/apply 回填│
│   └─ target="live"   → src/live.mjs 命名管道客户端与启动器  │
└──────────────────────────┬───────────────────────────────┘
                           │  Named Pipe (Current User ACL)
                           ▼
┌──────────────────────────────────────────────────────────┐
│  live/ (AxureRp9Mcp.dll)  ──  Windows RP 9.0.0.3727 进程内│
│   ├─ Startup.cs    : AppDomainManager 初始化挂载           │
│   ├─ PipeServer.cs : 仅当前用户可访问的命名管道服务端        │
│   ├─ WorkFiles.cs  : 工作区路径、链接与可写性二次守卫        │
│   └─ Rp9Editor.cs  : UI 线程调度与原生编辑/撤销/保存执行器   │
└──────────────────────────────────────────────────────────┘
```

---

## 快速开始

### 环境要求

- **Node.js** `>= 22`
- **Python** `>= 3.10`（用于原型生成与自动化交互校验）
- **Chrome 或 Edge**（用于 Studio HTML 无头浏览器回放）
- **Windows Axure RP 9.0.0.3727**（使用 `live` 桌面桥接模式时需要本机已安装并完成合法授权）

### 安装与初始化

```powershell
npm.cmd ci
npm.cmd test
```

### 编译并测试 RP9 桌面桥（Windows）

```powershell
powershell.exe -NoProfile -File .\live\Build.ps1 -Test
```

首次通过 `axure_live` 的 `launch` 启动时，启动器会将 `live\out\AxureRp9Mcp.dll` 部署到 RP9 安装目录下的 `AxureRp9Mcp\` 子目录并核对 SHA-256。升级桥接 DLL 前，请先关闭 Axure 并移除已部署的旧文件，下次启动会自动复制新版本。

---

## MCP 工具清单

所有工具调用均须显式传入 `target` 字段以隔离执行边界：

| `target` | 工具名称 | 说明 |
| --- | --- | --- |
| `file` | `axure_file_checkout` | 将已有 `.rp` / `.rplib` 复制到受管工作区，返回独立可编辑副本 |
| `file` | `axure_library` | 索引 `.rplib` 元件库（`index`），或克隆库元件到新 `.rp` 文件（`clone`） |
| `file` | `prototype_recipe` / `diagnose_prototype` / `runtime_info` | 查询创作范例、RP/1 诊断和运行时能力 |
| `file` | `generate_prototype` | 从原型规范生成原生 `.rp` 文件并可选执行浏览器行为验收 |
| `file` | `generate_from_image` | 从工作区内的界面截图生成可编辑原型 |
| `file` | `revise_prototype` | 对已有原型执行增量修改并输出新版本 `.rp` |
| `file` | `sync_prototype` | 检查、回填或合并 RP/1 源码与原生 `.rp` 的改动 |
| `file` | `axure_open` / `axure_save` | 管理当前 MCP 文件会话，并将工作副本另存到受管工作区 |
| `file` | `rp_inspect` | 读取原生 `.rp` 页面、元件、定位候选与交互结构 |
| `file` | `rp_patch` | 将结构化补丁写入工作区中的新 `.rp` 文件（禁止原地覆盖） |
| `file` | `export_prototype` | 导出可回放的原型产物 |
| `file` | `verify_prototype` | 在无头浏览器中执行交互步骤断言 |
| `studio` | `studio_open_project` | 打开、列出或关闭受管工作区内的 Studio 工程 |
| `studio` | `studio_describe` | 查询 Studio 命令契约与节点能力说明 |
| `studio` | `studio_inspect` | 检查 Studio 工程页面与节点状态 |
| `studio` | `studio_command` | 按版本与幂等键执行画布结构化命令 |
| `studio` | `studio_scenario` | 运行 Studio 场景检查 |
| `studio` | `studio_screenshot` | 生成 Studio 画布截图 |
| `studio` | `studio_export` | 导出原生 `.rp` 文件及配套回填基线 |
| `studio` | `studio_merge` | 将原生 `.rp` 修改回填到 Studio（须先 `preview` 再 `apply`） |
| `studio` | `studio_history` | 查询 Studio 事务与快照历史 |
| `studio` | `studio_stage` / `studio_design` | 准备设计阶段上下文，执行视觉指标、审计和修复规划 |
| `studio` | `studio_media` | 将工作区内的媒体素材裁剪并导入 Studio |
| `studio` | `studio_operations` | 查询或取消 Studio 长操作 |
| `live` | `axure_live` | 实时操控 Windows RP9：`launch`、`status`、`document`、`set_text`、`move`、`undo`、`redo`、`save`、`open` |

底层 `rp_command` 命令路由不对 MCP 客户端公开；通过受管文件和 Studio 工具提供常用操作，避免绕开路径边界。

### `axure_live` 标准操作流

1. 保存并关闭现有未桥接的 `AxureRP9` 窗口，调用 `{"target":"live","op":"launch"}` 获取新进程 `pid`。
2. 轮询 `{"target":"live","op":"status","pid":<PID>}` 至 `ready: true`，并确认窗口标题已稳定显示有效授权状态。
3. 调用 `{"target":"live","op":"open","pid":<PID>,"path":"<workspace内.rp路径>"}` 打开工作副本，随后通过 `document` 获取最新 `documentId`、`pageId` 与 `widgetId`。
4. 执行 `set_text`（单行、单文本段、无行内链接，≤ 2,000 字符）或 `move` 后重新读回确认；需要落盘时调用 `save`。

### 原生文件格式范围与 `rp_inspect` 读取约定

- **支持的 `.rp` 封装格式与版本**：
  - 原生文件读写（`rp_inspect` / `rp_patch` 等）：仅支持新版原生容器格式（文件头魔数 `ac ef`，LZ4 Manifest + gzip 记录流）的 **Axure RP 9**（`ac ef 09 00`）与 **Axure RP 11**（`ac ef 0b 00`），以及 `.rplib` 元件库。
  - 桌面实时桥接（`axure_live`）：仅支持 **Windows Axure RP 9.0.0.3727**。
  - **不支持直接读取**：旧版 ZIP 封装的 **Axure RP 7 / RP 8**（文件头魔数 `50 4b`，如 RP 9 安装目录 `DefaultSettings\Training\GettingStarted.rp` 实际为 RP `7.0.0.3159` 教程稿）以及 **Axure RP 10**（`ac ef 0a 00`）。旧版 RP 7/8 文件需先在 Axure RP 9 中通过 `File -> Open` 打开并执行 `File -> Save As` 另存为 RP 9 容器格式后再签出读取。
- **交互条件读取（`rp_inspect`）**：在 `interactions`、`widget`、`interaction-lint` 视图中，每条用例在保留原有 `hasCondition` 与 `conditionHash` 的基础上，额外返回 `conditionStatus`（`none` / `parsed` / `partial` / `unsupported`）、可读表达式 `conditionExpression` 及结构化谓词 `conditionPredicate`；遇到暂未支持的表达式节点时保留 `conditionHash` 并返回降级状态。
- **文件/格式错误码区分**：明确区分参数校验错误（`E_ARGUMENT` / `E_TOOL_INPUT`）与文件解析/格式错误——旧版 ZIP 返回 `E_UNSUPPORTED_RP_FORMAT`、不支持的原生版本返回 `E_UNSUPPORTED_RP_VERSION`、损坏或非 Axure 文件返回 `E_FILE_CORRUPT`。

---

## 配置

### Codex

参考 [codex.mcp.toml](codex.mcp.toml)，将路径替换为本机实际绝对路径：

```toml
[mcp_servers.axure_integrated]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\path\to\axure-integrated-mcp\src\index.mjs']

[mcp_servers.axure_integrated.env]
AXURE_APP_RP9 = 'C:\Program Files (x86)\Axure\Axure RP 9\AxureRP9.exe'
AXURE_INSTALL_ROOT_RP9 = 'C:\Program Files (x86)\Axure\Axure RP 9'
```

### Antigravity

参考 [antigravity.mcp.example.json](antigravity.mcp.example.json)，写入 `~/.gemini/config/mcp_config.json` 并重启客户端。

### 环境变量

| 变量名 | 必填 | 说明 |
| --- | --- | --- |
| `AXURE_APP_RP9` | `live` 模式必填 | `AxureRP9.exe`（`9.0.0.3727`）本地绝对路径 |
| `AXURE_INSTALL_ROOT_RP9` | 推荐配置 | Axure RP 9 安装根目录 |
| `AXURE_MCP_WORKSPACE` | 可选 | 受管工作区绝对路径，默认为项目目录下 `workspace/` |

> **Windows 沙箱提示**：请通过宿主原生挂载的 MCP 工具调用 `axure_live` (`launch`) 启动 RP9，不要在开启 Windows Sandbox / MSIX 隔离的命令行子会话中直接启动 `AxureRP9.exe`，以免窗口落在隐藏桌面、子进程随命令退出被终止或因注册表隔离读取不到本机授权。

---

## 开发与测试

```powershell
# 1. 运行单元测试（路由守卫与命名管道协议）
npm.cmd test

# 2. 编译并验证 C# 桌面桥命名管道与路径守卫
powershell.exe -NoProfile -File .\live\Build.ps1 -Test

# 3. 运行离线闭环验收（原生文件、浏览器交互、Studio 往返同步与冲突检测）
node scripts/verify-offline.mjs

# 4. 运行真实桌面端到端验收（需桥接窗口无未保存改动）
node scripts/verify-live.mjs <PID>
```

验收样例位于 `fixtures/`，完整实测记录见 [artifacts/acceptance.md](artifacts/acceptance.md)，常见问题与排障经验见 [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)。

---

## 许可证

本项目采用 **MIT License** 开源，详见 [LICENSE](LICENSE)。  
运行时第三方依赖及其许可证声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
