# WindowRecipe 品牌图标（2026-12-18 更新）

旧版应用图标与托盘图标为墨绿色底、白色 W 与橙色圆点，与迭代四的深蓝黑/白主题不一致，本目录保存新图标的资源副本、预览与校验依据。

## 设计

- 应用图标：512×512 深蓝黑 `#131926` 对角渐变底（`#212F52 → #131926 → #0A0E18`）、右上柔和靛蓝光晕、圆角 + 细内描边、白色圆头 `W`、右上亮蓝紫录制点 `#6884FF`（取代旧橙色点）。
- 托盘图标：32×32 与 48×48 使用加粗 `W` 与小边距版本，不画细描边，保证在浅色与深色任务栏上均清晰；保留录制点的蓝紫色识别。
- 与产品界面一致：侧栏与主按钮使用 `#131926`，主色调为白色，辅助强调色为蓝紫；全仓库应用/托盘资源不再保留墨绿色版本。

## 文件

| 文件 | 说明 |
| --- | --- |
| `icon-512.png` | 应用图标源（512×512 RGBA），仓库路径 `resources/icon.png` |
| `tray-32.png` | 托盘图标 1x（32×32），仓库路径 `resources/tray.png` |
| `tray-48.png` | 托盘图标 1.5x（48×48），仓库路径 `resources/tray@1.5x.png` |
| `contact.png` | 预览：512 图标、48/32 托盘尺寸与托盘深浅背景合成 |
| `tray-on-dark.png` / `tray-on-light.png` | 托盘图标在深色 / 浅色背景上的 1x 与 1.5x 预览 |
| `extracted-installed-exe.png` | 覆盖安装后从安装版 `WindowRecipe.exe` 提取的 32×32 关联图标（新图标） |

## SHA-256（与 `resources/` 当前文件一致）

| 文件 | 字节数 | SHA-256 |
| --- | --- | --- |
| `resources/icon.png` | 68,580 | `A7D0F472A083344E15D9A8464833634E24D2FFD2BA0F3012B06287CBE5FB494C` |
| `resources/tray.png` | 2,195 | `69FA05084FB5CCFD530E5E4272886706ABD55D8DC4300C2F49EFC3D51121CC62` |
| `resources/tray@1.5x.png` | 3,552 | `4880489AB51D915C75B7187C28F91EB4282F9D3184A05343937BD84A6760F697` |

## 打包与安装验证

- `npm run package` 重新打包成功（2026-12-18 20:06:49，日志 `../logs/icon-repackage-20261218.log`）：
  - 安装包 `release/WindowRecipe-1.0.0-x64-setup.exe`：128,817,153 字节，SHA-256 `9A564FED372034844E4BFE6F9E52E71A707812F39314D99EA5E1C1F03BEEB8A5`。
  - `resources/UiaHelper.exe` 随构建重新编译，哈希 `24C3D78D0ED53BDC3820A010EB3FCB7345719EF89985597FC24E8A8A1BE82036`（`UiaHelper.cs` 源码无改动，仅 PE 时间戳变化）。
- `/S` 静默覆盖安装退出码 0；安装目录下 `resources/icon.png`、`tray.png`、`tray@1.5x.png`、`UiaHelper.exe` 以及安装版 `WindowRecipe.exe` 的哈希均与仓库/打包版一致；`extracted-installed-exe.png` 确认 exe 内嵌图标已变为新图标。
- 本次仅更换图标资源并重新打包，**未修改功能源码，未重跑单测/E2E/彩排**；功能测试结果来自 2026-12-17 迭代四构建，详见 `../logs/` 与 `../../../test-report.md` §13。
- Windows 可能缓存旧图标：若开始菜单/任务栏仍显示旧图标，可重启资源管理器、重新固定快捷方式，或等待系统刷新图标缓存。
