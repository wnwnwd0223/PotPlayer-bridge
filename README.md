# PotPlayer-bridge

在 Windows 上把 **网页版哔哩哔哩（B站）** 与 **网页版抖音（www.douyin.com）** 的视频一键送入本地 **PotPlayer** 播放，**零改动沿用你现有的 LAV + DmitriRender / SVP 补帧 + madVR 画质渲染链路**，并提供 **B站 + 抖音统一弹幕控制面板** 与 **真·165Hz 高刷同频弹幕**。

---

## 核心特性

- **零侵入 PotPlayer 配置**：不修改 PotPlayer 注册表、解码器、补帧滤镜或 madVR 渲染设置，也不强制升级旧版便携 PotPlayer（实测兼容 2023 版 PotPlayer）。
- **B站一键起播与高刷弹幕**：集成开源 [kuuhaku1314/BiliBridge](https://github.com/kuuhaku1314/BiliBridge)（v0.1.7 + 本地 165Hz 联动补丁），支持高画质 / 大会员 / 多 P / 番剧 / 独立透明弹幕叠加。
- **抖音网页版一键起播（Edge / Chrome MV3 扩展）**：
  - 网页右上角悬浮 **`▶ PotPlayer`** + **`弹幕`** 按钮，支持快捷键 **`Alt + P`**；
  - 三层取流策略（`<video>` 直链 / 页面 React & API 数据 / `webRequest` 网络嗅探）+ 自动暂停网页 + 同步播放进度；
  - 本地 HTTP Range 代理（`127.0.0.1:17864/stream/...`），自动附带 `Referer` / `User-Agent` 并支持多镜像 CDN 故障切换，兼容 `LAV Splitter Source`。
- **B站 + 抖音统一弹幕控制面板（`http://127.0.0.1:17864`）**：
  - **全局快捷键（默认 `Alt + D`，可自定义）**：PotPlayer 全屏看片时不用切出窗口，一键实时开关当前弹幕（看 B 站切 BiliBridge 弹幕，看抖音切抖音弹幕）；
  - **真·165Hz 同频高刷抖音弹幕**：直接复用 BiliBridge 的原生显示器刷新率（`VREFRESH` + Windows 1ms 定时器）透明叠加引擎，彻底解决传统 ASS 字幕在 165fps 补帧画面下仅 30fps 卡顿的问题；
  - 同时保留 **ASS 字幕轨模式**（集成开源 [m13253/danmaku2ass](https://github.com/m13253/danmaku2ass)）作为可选切换，并支持不透明度、字号、显示区域、屏蔽词与实时热更新。

---

## 项目结构

```text
PotPlayer-bridge/
├── douyin-potplayer-ext/            # 抖音网页版 Edge/Chrome MV3 扩展（取流 + 弹幕采集 + 一键按钮）
├── danmaku-hub/                     # 统一弹幕本地服务 (127.0.0.1:17864) + 网页控制面板 + 本地 Range 流代理
│   ├── danmaku_hub.py               # Python 3 零第三方依赖后台服务（Win32 全局快捷键 + 流代理 + 弹幕控制）
│   ├── panel.html                   # 统一弹幕控制面板前端
│   └── vendor/danmaku2ass.py        # 开源 m13253/danmaku2ass（ASS 备用模式）
├── patches/
│   └── bilibridge-v0.1.7-hub165.patch # 基于 BiliBridge v0.1.7 的 165Hz 外部弹幕与本地联动补丁
├── Start_BiliBridge_And_Check.bat   # 一键自检 potplayer: 协议 + 启动 BiliBridge 与弹幕服务
├── Open_Danmaku_Panel.bat           # 一键打开统一弹幕控制面板
├── Restore_Uninstall_Protocol.bat   # 一键停止服务并清理 potplayer: 协议
└── 使用说明.md                       # 完整新手图文级安装、日常使用与排障手册
```

---

## 快速上手

> 详细图文级分步指南请直接查看 [使用说明.md](使用说明.md)。

### 1. 准备第三方开源组件（不随仓库打包二进制）
请在仓库根目录放置以下开源组件（目录名保持一致）：
1. **`BiliBridge/`**：下载 [kuuhaku1314/BiliBridge v0.1.7](https://github.com/kuuhaku1314/BiliBridge/releases) Windows 压缩包解压至此；如需启用统一面板实时联动与抖音 165Hz 高刷弹幕，请应用 `patches/bilibridge-v0.1.7-hub165.patch` 并用 Go 编译 `BiliBridgeDesktop.exe`。
2. **`URLProtocol/`**：下载 [xifangczy/URLProtocol](https://github.com/xifangczy/URLProtocol/releases) 解压至此（作为 `potplayer:` 协议兜底中转）。
3. **`cat-catch/`**（可选兜底）：[xifangczy/cat-catch（猫抓）](https://github.com/xifangczy/cat-catch/releases)。

### 2. 配置 PotPlayer 路径并启动
- 运行 `Start_BiliBridge_And_Check.bat`（可通过环境变量 `POTPLAYER_EXE` 或在 BiliBridge 托盘菜单 **PotPlayer 路径** 中指定你的 `PotPlayerMini64.exe`）。
- 在 Edge / Chrome 打开 `edge://extensions`（开启开发人员模式），加载已解压的扩展：
  - `BiliBridge/browser-extension`
  - `douyin-potplayer-ext`
- 双击 `Open_Danmaku_Panel.bat` 或访问 `http://127.0.0.1:17864/` 打开统一弹幕控制面板。

---

## 致谢与开源协议

本项目站在以下优秀开源项目的基础上组装与扩展，特此致谢：
- [kuuhaku1314/BiliBridge](https://github.com/kuuhaku1314/BiliBridge) — B站 PotPlayer 桥接与原生高刷透明弹幕引擎
- [m13253/danmaku2ass](https://github.com/m13253/danmaku2ass) — 经典弹幕转 ASS 字幕引擎（GPLv3）
- [xifangczy/URLProtocol](https://github.com/xifangczy/URLProtocol) & [xifangczy/cat-catch](https://github.com/xifangczy/cat-catch) — 自定义 URL 协议中转与网页媒体嗅探
