# 常见问题与避坑指南（Troubleshooting）

本文档汇总在 Windows + Axure RP 9.0.0.3727 与多类 AI 客户端（Codex / Antigravity 等）联动过程中实际遇到并验证解决的典型问题。

---

## 1. 命令行沙箱启动 Axure 显示 `Unlicensed`，但手动双击正常

- **现象**：在开启 `windows_sandbox_service=true` 或 MSIX 隔离的终端里执行 `Start-Process AxureRP9.exe` 后，窗口标题稳定停在 `Unlicensed`；在同一终端内读取 `HKCU\Software\Axure\RP9`，可见键值数量少于普通宿主进程且缺少授权键值。
- **原因**：命令沙箱使用受限令牌 / 注册表隔离视图（或 MSIX 私有虚拟层），子进程读取不到宿主真实 `HKCU` 中的授权信息。
- **解决**：
  - 一律通过宿主客户端原生挂载的 MCP 工具调用 `axure_live`（`{"target":"live","op":"launch"}`）启动 RP9，**不要在沙箱终端里直接 `Start-Process AxureRP9.exe`**。
  - 原生 stdio MCP 进程由宿主直接以普通交互用户令牌启动，经其拉起的 RP9 可正常读取本机授权。
  - 注意：`explorer.exe <AxureRP9.exe>` 虽可读取宿主授权，但不会透传桌面桥环境变量，拉起的窗口无法被 `axure_live` 接管。

---

## 2. 命令拉起 Axure 后进程秒退，或管道正常但桌面看不到窗口

- **现象**：通过 Agent 命令行运行 `Start-Rp9.ps1` 后，立刻查 `status` 返回 `E_LIVE_UNAVAILABLE` 且进程已消失；或在后台保活后管道能正常读回文档，但桌面与任务栏均看不到 Axure 窗口。
- **原因**：许多 Agent 的命令行工具运行在带 Job Object（命令结束即回收子进程）或隔离隐藏桌面会话的环境中，在其内部拉起的 GUI 进程要么随命令退出被终止，要么窗口落在不可见的隔离桌面中。
- **解决**：
  - 将 `axure_integrated` 配置为宿主客户端的**原生 MCP Server** 并重启客户端，直接调用原生工具 `axure_live` (`launch`)。
  - 如果所用客户端暂未提供原生 `launch` 能力，请在普通交互桌面的 PowerShell 终端中手动执行启动器脚本：
    ```powershell
    powershell.exe -NoProfile -File ".\live\Start-Rp9.ps1" -AxureExe "C:\Program Files (x86)\Axure\Axure RP 9\AxureRP9.exe" -WorkRoot ".\workspace"
    ```

---

## 3. 调用无 PID 的 `launch` 仍报 `E_ARGUMENT: arguments.pid 缺失`

- **现象**：本地代码已更新为支持无 PID 的 `launch`，但客户端调用 `{"target":"live","op":"launch"}` 仍提示 `pid` 缺失。
- **原因**：客户端仍连接着代码更新之前启动的旧 `node.exe src/index.mjs` MCP 进程，或当前对话沿用了缓存的旧工具 Schema。
- **解决**：彻底重启 AI 客户端（或重启 MCP Server 并新开会话），确保宿主重新加载最新 `src/index.mjs`。

---

## 4. `status` 返回 `E_LIVE_UNAVAILABLE`，而 `launch` 提示进程已存在

- **现象**：桌面已经开着 Axure RP 9，连接其 PID 返回 `E_LIVE_UNAVAILABLE`；直接调 `launch` 又报错 `Axure RP9 is already running`。
- **原因**：通过桌面快捷方式或双击 `.rp` 文件启动的 `AxureRP9.exe` 未注入桌面桥 DLL；同时启动器检测到已有 `AxureRP9` 进程时会拒绝重复启动，以防多实例干扰。
- **解决**：
  1. 先保存并关闭所有未挂桥的 `AxureRP9` 窗口（若本机同时存在多个 `AxureRP9` 进程，逐个用 `status` 确认哪一个带有桌面桥）。
  2. 确认进程清零后，再通过原生 MCP 调用 `axure_live` (`launch`)。

---

## 5. 刚启动的前几秒标题栏显示 `Unlicensed`

- **现象**：通过 `launch` 正常启动后，最初几秒到十几秒标题栏可能显示 `Unlicensed`，稍后同一进程自动刷新为正常已授权标题。
- **原因**：Axure RP 9 启动过程中的授权状态校验与标题刷新存在异步延迟。
- **解决**：启动后持续观察最多 90 秒；待标题栏稳定显示已授权状态、且 `axure_live` `document` 能正常读回文档后再执行 `save`。

---

## 6. `open` 报 `UNSAVED_DOCUMENT` 或 `save` 报 `WORK_FILE_REQUIRED`

- **现象**：
  - 在画布中不慎拖拽了元素后，调用 `open` 切换文件被拒（`UNSAVED_DOCUMENT`）。
  - 直接在 Axure 里打开项目 `workspace/` 目录之外的 `.rp` 文件，调用 `save` 或编辑被拒（`WORK_FILE_REQUIRED`）。
- **原因**：
  - 为防止未保存改动丢失，`open` 要求当前文档 `dirty: false`。
  - 桌面桥与 Node 调度层双重限制只允许操作受管 `workspace/` 目录下的可写本地 `.rp` 副本（且禁止符号链接、Junction、硬链接与只读文件）。
- **解决**：
  - 误碰导致 `dirty: true` 时，先调用 `undo` 撤回或 `save` 落盘后再 `open`。
  - 需要编辑工作区外的原始 `.rp` 时，先调用 `axure_file_checkout`（`target: "file"`）签出副本到 `workspace/`，再对副本路径调用 `open`。

---

## 7. `set_text` 报 `TEXT_UNSUPPORTED`，或移动 `Group` 分组无效

- **现象**：对多行富文本、含行内链接文本调 `set_text` 失败；对 `type: "Group"` 分组容器调用 `move` 后读回坐标未变化。
- **原因**：
  - `set_text` 仅适用于单行、单文本段、无行内链接且长度不超过 2,000 字符的未锁定元件。
  - 实时 `move` 针对未锁定的单个矩形元件生效，不对 `Group` 容器整体执行位移。
- **解决**：
  - 文案微调与单元件坐标对齐直接走 `axure_live`。
  - 涉及配色、圆角、宽高调整、多行排版、分组重构或增删交互时，使用 `generate_prototype` / `revise_prototype` / `studio_*` 输出新版本 `.rp`，再调用 `axure_live` (`open`) 热加载到同一窗口查看。

---

## 8. 重新编译桌面桥后启动报 DLL 哈希不一致

- **现象**：修改 `live/*.cs` 并重新执行 `live/Build.ps1` 后，`launch` 报错提示 RP9 目录已存在不同版本的 `AxureRp9Mcp.dll`。
- **原因**：`Start-Rp9.ps1` 会比对本机构建产物与 `<RP9安装目录>\AxureRp9Mcp\AxureRp9Mcp.dll` 的 SHA-256，防止静默覆盖未知文件。
- **解决**：先关闭所有 Axure RP 9 窗口，核对并删除 `<RP9安装目录>\AxureRp9Mcp\AxureRp9Mcp.dll`，下次 `launch` 会自动部署新编译的 DLL。

---

## 9. 脚本调用 `WScript.Shell.AppActivate(PID)` 无法将窗口置前

- **现象**：从沙箱终端调用 `AppActivate(PID)` 静默返回 `False` 且不抛异常，但 UIAutomation 读取窗口正常。
- **原因**：`AppActivate` 底层调用 `SetForegroundWindow`（失败仅返回布尔值）；Windows 前台窗口锁叠加沙箱低完整性级别跨 UIPI 限制，会阻止后台/低权限进程抢占高权限窗口焦点。
- **解决**：`axure_live` 通过进程内命名管道直接调度 RP9 主 UI 线程，**不依赖窗口位于前台**即可完成全部读取、编辑与保存操作，无需借助 `AppActivate` 抢焦点。

---

## 10. 在 Axure RP 9 中点击原生 `Preview` 报 `WindowException` / `NullReferenceException`

- **现象**：通过自动合成链路生成（未配置本机空白模板）的 RP 9 `.rp` 文件可以在 Axure 中正常打开、实时编辑并通过无头浏览器校验，但点击 Axure RP 9 顶部原生 `Preview` 按钮时弹窗报错 `Axure.Win32Wrapper.Windows.WindowException`，且 `lasterror.txt` 内部异常指向 `StartPreviewServer()` → `o0.LoadObjectData()` 的 `NullReferenceException`。
- **原因**：空白工程自动合成器默认将 `Axure:HtmlPrototypeGeneratorConfiguration` 记录写入了 0 个字段；所有 Axure RP 9 安装在启动原生预览服务器时都会反序列化该记录中的 22 项 HTML 预览默认配置字段，空对象会直接触发空引用异常。
- **解决**：
  - `axure-integrated-mcp` 已在启动层（`src/rp9-preview-template.mjs`）自动处理：当用户未显式配置 `AXURE_BLANK_TEMPLATE_RP9` / `AXURE_BLANK_TEMPLATE` 且本机无已有 RP 9 空白模板时，自动在受管 `.scratch` 目录生成补齐全部 22 项原生配置字段的 RP 9 空白模板并挂接；不覆盖用户自备模板，也不改动 RP 11 文件。
  - 若升级前已有旧 `.rp` 文件触发此问题，重启 MCP Server 后重新生成或通过 `patchRp9HtmlPreviewConfig` 补齐即可。

---

## 11. 读取 `GettingStarted.rp` 或损坏 `.rp` 文件失败（`E_UNSUPPORTED_RP_FORMAT` / `E_FILE_CORRUPT`）

- **现象**：Axure RP 9 安装目录 `DefaultSettings\Training\` 中，`RP9 Tour.rp` 可被 `rp_inspect` 正常读取，但同目录的 `GettingStarted.rp` 无法解析；或者向工具传入非 Axure 容器 / 损坏的 `.rp` 文件时报错。
- **原因**：
  - 原生文件引擎仅支持新版容器格式（文件头魔数 `ac ef`，Axure RP 9 / RP 11）。
  - `GettingStarted.rp` 实际采用旧版 Axure RP 7 的 ZIP 封装（文件头魔数 `50 4b`，内含 `7.0.0.3159.version`），与 RP 9 / RP 11 容器格式不同。
- **解决**：
  - 当前版本已明确拆分错误码与主消息：旧版 ZIP 返回 `E_UNSUPPORTED_RP_FORMAT`（附带检测到的版本号与处理建议），不支持的原生版本（如 RP 10）返回 `E_UNSUPPORTED_RP_VERSION`，损坏或纯文本伪 `.rp` 返回 `E_FILE_CORRUPT`，不再误报为 `E_TOOL_INPUT` 参数错误。
  - 如需读取旧版 RP 7/8 原型，请在 Axure RP 9 中通过 `File -> Open` 打开后执行 `File -> Save As` 另存为 RP 9 格式（确认新文件头为 `ac ef 09 00`），再调用 `axure_file_checkout` 签出到工作区读取。
