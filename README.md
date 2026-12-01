# Antigravity 一键汉化助手（Windows 桌面版）

仓库地址：https://github.com/seeuyy1/antigravity-zh-helper

基于 Electron 构建的 Windows 10/11 绿色单文件汉化工具，支持：
- 自动检测 `app.asar` 路径、客户端版本与运行状态
- 自动关闭占用进程、原版备份与版本防白屏校验
- 内置离线词典 + GitHub 在线热更新词典 + 自定义词条可视化编辑
- 启动静默检测词典与程序本体更新

## 首次上传并触发云端打包

仓库配置（`seeuyy1/antigravity-zh-helper`）已预填完毕，在项目根目录执行：

```bash
git init
git branch -M main
git add .
git commit -m "feat: init antigravity zh helper v1.0.0"
git remote add origin https://github.com/seeuyy1/antigravity-zh-helper.git
git push -u origin main
git tag v1.0.0
git push origin v1.0.0
```

等待 GitHub Actions 运行完成后，前往 https://github.com/seeuyy1/antigravity-zh-helper/releases 下载 `Antigravity-ZH-Helper-1.0.0-win-x64.exe`。

## 后续仅更新词典（无需重编 .exe）

1. 编辑 `dict/exact.json` 或 `dict/regex.json`。
2. 运行 `npm run dict:manifest -- --notes "更新说明"` 重新生成 `dict/manifest.json`。
3. 直接推送到 `main` 分支，客户端点击“检查更新”即可秒级热更新。
