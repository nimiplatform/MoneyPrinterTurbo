# MoneyPrinterTurbo 开发指南

## 运行边界

受管 Electron 应用在 Windows x64 电脑上执行制作，浏览器和 Android 通过清单声明的通道访问已有任务。Nimi 负责账号、模型和推理。应用负责脚本、素材来源、裁切、混音、字幕、批量制作和发布确认。语音与图片请求只使用用户选定的配置。

创作参数可以跨项目导入和导出。只传递脚本、版式、速度、时长、音量等共用输入。模型、凭据、媒体文件和本机路径不随参数迁移。更换制作配置前请检查正在进行的任务。

## 本地开发

使用 Node 24.24.0 至 25 之前的版本和 pnpm 10.34.9。根锁文件解析公开依赖。在 Windows 上准备媒体工具，再运行应用测试。

```powershell
pnpm install --frozen-lockfile
pnpm run media:prepare
pnpm exec nimi-app check --production
pnpm exec nimi-app check --storefront --production
pnpm run test:app
pnpm run build
pnpm run build:web:release
pnpm run build:mobile
```

在 Nimi Home 登录并开启开发者模式。用 `pnpm dev` 打开桌面应用。要继续已有项目，先运行 `pnpm exec nimi-app dev --list-registrations`，再运行 `pnpm exec nimi-app dev --resume <selector>`。使用新的开发登记会得到独立存储空间。

网页入口为 `pnpm run dev:web`。用 `pnpm exec nimi-app build --target windows-x86_64 --production` 生成 Windows 包。移动资源构建完成后仍需单独验证 Android 的系统文件保存和重连。

## 检查任务恢复

在脚本、配音或字幕阶段停止一次制作，重开后检查原任务的进度与已保存文件，再选择是否继续。提交结果不明确时，请先按原任务编号查询。停止调度后仍需确认正在运行的媒体进程和模型任务是否结束。

Host 自动化操作见 [操作指南](docs/skill/SKILL.md)。向[问题跟踪器](https://github.com/nimiplatform/MoneyPrinterTurbo/issues)反馈时，请提供版本、失败的阶段和已脱敏的错误信息，移除账号凭据和原始媒体。
