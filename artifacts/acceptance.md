# Axure集成版MCP验收记录

日期为2026年12月2日。桌面目标为Windows Axure RP9.0.0.3727。

| 项目 | 实测结果 |
| --- | --- |
| Codex接入 | `axure_integrated`已启用，stdio握手返回18个工具。 |
| 原生文件 | 生成「词法分析闯关」和「提交反馈」两页。在独立文件中改标题及按钮宽度，读回修改和原生交互结构。 |
| 元件库 | `Default.rplib`索引出39个条目、73个元件。将`Box 1`克隆到工作副本，并读回新增元件。 |
| 浏览器交互 | Studio HTML在浏览器通过7步回放，覆盖提示显示、隐藏和双向跳转。 |
| Studio往返 | 文件修改可预览并回填。两边改到同一字段时识别出1处冲突。 |
| RP9桌面桥 | 真实RP9进程曾通过MCP管道握手。修订版通过编译、管道烟测和独立启动测试，已部署到重装后的RP9目录并核对SHA-256。 |
| RP9桥接启动与授权显示 | MCP启动RP9.0.0.3727。首次连续采样12秒均显示`Unlicensed`，后续复查同一进程已稳定显示`Licensed to <User>`。MCP成功读取当前文档。 |
| RP9桌面编辑 | 在已授权的桥接窗口内用MCP修改提交按钮、移动提示卡、撤销重做、保存重开，并将按钮文案回填Studio。重开后读回文案及坐标，原生交互通过结构核对。 |
| 官方HTML导出 | 当前 Windows RP9 构建暂缺无头导出配置，返回`E_ASSEMBLY_PROFILE`，交互回放使用 Studio HTML 浏览器引擎。 |

已核对本次工作的AxureRP9.exe和两份原始测试稿的SHA-256。

[可编辑RP9原型](offline/lexical-quiz-reviewed.rp) · [离线验收数据](offline/acceptance.json)
