# Changelog

All notable changes to `axure-integrated-mcp` are documented in this file.

## [Unreleased]

### Added
- `rp_inspect`（`interactions`、`widget`、`interaction-lint` 视图）新增原生分支条件解析（`src/rp-inspect-ext.mjs`）：保留 `hasCondition` 与 `conditionHash`，补充可读表达式 `conditionExpression`、结构化谓词 `conditionPredicate` 及解析状态 `conditionStatus`（`none` / `parsed` / `partial` / `unsupported`），并在 `human` 摘要中标注触发条件。

### Fixed
- 区分 `.rp` 文件格式/解析错误与工具参数校验错误：对旧版 ZIP 封装（如 RP 7/8 `GettingStarted.rp`）返回 `E_UNSUPPORTED_RP_FORMAT`，不支持的原生版本（如 RP 10）返回 `E_UNSUPPORTED_RP_VERSION`，损坏或非 Axure 容器返回 `E_FILE_CORRUPT`，主消息直接指出失败原因而不再误归类为 `E_TOOL_INPUT`。
- 自动为未配置本机空白模板时合成的 Axure RP 9 `.rp` 工程补齐 `Axure:HtmlPrototypeGeneratorConfiguration` 的 22 项原生默认字段（`src/rp9-preview-template.mjs`），修复在 Axure RP 9 中点击原生 `Preview` 触发 `WindowException` / `NullReferenceException` 的问题；保留用户显式配置的模板与 RP 11 文件不受影响。

## [1.0.0] - 2026-12-02

### Added
- 统一三模式 MCP 工具暴露层（`target = file | studio | live`），共提供 18 个分域工具。
- Windows Axure RP 9.0.0.3727 进程内桌面实时桥接（`live/`）：支持 `launch`、`status`、`document`、`set_text`、`move`、`undo`、`redo`、`save`、`open`，通过命名管道 ACL 鉴权与 RP9 UI 线程安全事务运行。
- 双层工作区目录守卫（workspace guardrails）：强制托管工作区边界、显式副本签出（`axure_file_checkout`）、禁止原位覆盖、拦截符号链接/Junction/硬链接与只读文件。
- Studio 往返同步工作流（`studio_merge`）：强制 `preview` 校验 `previewHash` / `baseRevision` 与冲突检测后再携带幂等键执行 `apply`。
- 离线验收脚本（`scripts/verify-offline.mjs`）、真实桌面端到端验收脚本（`scripts/verify-live.mjs`）及单元测试套件。
