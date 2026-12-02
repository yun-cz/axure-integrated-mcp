# Changelog

All notable changes to `axure-integrated-mcp` are documented in this file.

## [1.0.0] - 2026-12-02

### Added
- 统一三模式 MCP 工具暴露层（`target = file | studio | live`），共提供 18 个分域工具。
- Windows Axure RP 9.0.0.3727 进程内桌面实时桥接（`live/`）：支持 `launch`、`status`、`document`、`set_text`、`move`、`undo`、`redo`、`save`、`open`，通过命名管道 ACL 鉴权与 RP9 UI 线程安全事务运行。
- 双层工作区目录守卫（workspace guardrails）：强制托管工作区边界、显式副本签出（`axure_file_checkout`）、禁止原位覆盖、拦截符号链接/Junction/硬链接与只读文件。
- Studio 往返同步工作流（`studio_merge`）：强制 `preview` 校验 `previewHash` / `baseRevision` 与冲突检测后再携带幂等键执行 `apply`。
- 离线验收脚本（`scripts/verify-offline.mjs`）、真实桌面端到端验收脚本（`scripts/verify-live.mjs`）及单元测试套件。
