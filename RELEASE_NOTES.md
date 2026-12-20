<p align="center"><img src="https://raw.githubusercontent.com/CyberShadowX/CloudSaver-For-FNOS/v1.1.1/assets/official-logo.svg" width="96" height="96" alt="CloudSaver 官方图标"></p>

# CloudSaver For FNOS v1.1.1

2026-12-20 · x86_64 与 ARM64

**升级后请重新打开 CloudSaver，进入「资源搜索」，点击「最新资源」刷新一次。** 手机端点击「刷新」。刷新前显示的是上次搜索的缓存。

## 频道搜索修复

- 最新资源按设置中的顺序显示所有已启用频道。桌面端同时显示频道总数和有资源的频道数。关键词搜索只展示命中结果。
- 新增移动云盘 `yun.139.com/shareweb/` 和影巢 `re0.me/resource/` 链接识别。打开原站后仍需满足该站的登录和访问要求。
- 公开消息里没有支持的链接时，展开频道可查看原帖。可以继续翻页的频道保留「加载更多」入口。读取失败后可以从原位置重试。
- 频道存在但 Telegram 仅提供介绍页时，检测结果显示「无公开预览」。批量删除异常频道会保留这类频道。请在 Telegram 客户端查看消息。

## 安装与升级

- fnOS 1.2.1202 及以上，按设备架构选择 `CloudSaver-1.1.1-x86.fpk` 或 `CloudSaver-1.1.1-arm.fpk`。安装向导中设置账号和密码，无需注册码。
- 从 1.0.4、1.0.5 或 1.1.0 原位升级，沿用原有账号、频道和配置。建议先备份应用数据与配置。1.0.3 及更早版本请先按[迁移指南](https://github.com/CyberShadowX/CloudSaver-For-FNOS/blob/v1.1.1/docs/USER_GUIDE.md)迁移。
- 飞牛应用中心显示封装版本 1.1.1。网页中的 0.9.3 是上游版本，官方程序仍在安装时按固定摘要获取。搜索依赖设备访问 Telegram 公开网页，无需登录 Telegram。

## 验证范围

已在本地隔离环境使用官方程序和公开页面回放，检查桌面卡片、列表及手机视图，核对两架构的搜索代码与网页。此版本未在飞牛实机上执行安装、升级或网盘转存。

[使用指南](https://github.com/CyberShadowX/CloudSaver-For-FNOS/blob/v1.1.1/docs/USER_GUIDE.md) · [验收记录](https://github.com/CyberShadowX/CloudSaver-For-FNOS/blob/v1.1.1/docs/VALIDATION.md) · [第三方声明](https://github.com/CyberShadowX/CloudSaver-For-FNOS/blob/v1.1.1/THIRD_PARTY_NOTICES.md)
