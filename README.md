> **Nimi 独立适配版** · 原项目 [harry0703/MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo)
>
> 本分支由 Nimi 维护，并非原项目官方发行，也不代表原项目方背书。[向 Nimi 反馈本版问题](https://github.com/nimiplatform/MoneyPrinterTurbo/issues)。
>
> 欢迎原项目方接续维护。即使许可允许继续使用，我们也会按原项目方的意愿撤下适配版。[开源适配原则](https://github.com/nimiplatform/nimi/blob/main/OPEN_SOURCE_ADAPTATIONS.zh-CN.md) · [ecosystem@nimi.ai](mailto:ecosystem@nimi.ai)

# MoneyPrinterTurbo for Nimi

Turn a topic, a finished script or imported footage into a short film. Stop after writing or narration to review a draft, adjust caption timing and render one or more versions. [User guide](NIMI_APP.md) · [中文使用指南](NIMI_APP.zh-CN.md)

本分支合入了 [MoneyPrinterTurbo v1.3.12](https://github.com/harry0703/MoneyPrinterTurbo/releases/tag/v1.3.12)，沿用 [MIT 许可](LICENSE)。应用版本由根目录的 `package.json` 管理。

## 开始制作

在 Windows 电脑上从 Nimi Home 打开应用。可以直接写脚本，也可以点侧边的 Nimi 按钮选择文字、配音或画面模型。选好素材、字幕、配乐和画幅后，决定要先检查哪一步。制作记录里可以查看已完成的脚本、音轨、字幕与视频。

浏览器和 Android 连接已获准的电脑工作区。浏览器的文字模型用于改写文案。实际制作使用电脑端的模型和音色。导入旧项目的参数文件时，先核对预览，再确认替换草稿。账号、凭据、音色身份和素材文件需要分别设置。

库存素材与发布服务由应用的业务设置管理。发布需要单独确认平台、账号和文案。生成视频不会触发发布。

## 开发资料

见 [Nimi 开发指南](NIMI_DEVELOPMENT.md) 和 [Host 操作指南](docs/skill/SKILL.md)。本版使用受管桌面应用及其网页和移动入口。原项目的独立 CLI、独立 API、Streamlit、Tauri 与 Docker 入口不在本版运行范围内。早期接入决策和验收记录见[历史适配文档](NIMI_ADAPTATION.md)。
