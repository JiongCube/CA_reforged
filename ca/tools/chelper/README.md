# CHelper 数据快照（命令库生成器的输入）

本目录保存从 [Yancey2023/CHelper](https://github.com/Yancey2023/CHelper) 的 `CHelper-Resource` 仓库复制过来的命令数据快照，仅供 `ca/tools/build-library-26.mjs` 生成命令库使用。

| 项 | 内容 |
| --- | --- |
| 快照目录 | `beta-26.70.26/` |
| 来源 | `CHelper-Resource/resources/beta/vanilla/`（分支 `beta` / `vanilla`） |
| 版本 | `1.26.70.26`（测试版原版，内容与 26.70 / 26.71 正式版一致，含「至深寒意」更新） |
| 文件 | `command/*.json`（命令定义）、`id/*.json`（ID 表与属性说明）、`manifest.json` |
| 许可证 | GPL-3.0（CHelper 项目） |

> 为什么用 `beta` 而不是 `release`：截至 0.4.0 开发时，CHelper-Resource 的 `release` 数据尚停留在 1.26.62.1，而 `beta` 已更新到 1.26.70.26（包含 26.70 正式版的全部命令与 ID）。

## 更新快照

```bash
# 例：升级到 CHelper 更新版本
rm -rf ca/tools/chelper/beta-26.70.26
cp -r /path/to/CHelper/CHelper-Resource/resources/beta/vanilla ca/tools/chelper/<新目录>/
# 然后修改 ca/tools/build-library-26.mjs 中的 CH_DIR（以及 CHelper 数据版本文案）
node ca/tools/build-library-26.mjs
```

生成的文件：
- `ca/modules/builtinLibrarys/default.json`（26.70 命令库）
- `ca/modules/builtinLibrarys/versions/1.21.json`（仅在首次生成时创建，之后作为 1.21 经典库保留）
- `ca/tools/last-build-report.json`（生成报告）
