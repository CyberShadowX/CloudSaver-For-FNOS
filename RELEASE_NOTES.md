<p align="center"><img src="assets/official-logo.svg" width="96" height="96" alt="CloudSaver 官方图标"></p>

# CloudSaver For FNOS v1.1.14

> [!IMPORTANT]
> **国内网络下搜索资源，请自备 VPN 或代理（翻墙工具）和可用线路。** 搜索请求由 NAS 发往 Telegram（`t.me`）。只给手机或电脑开 VPN，NAS 仍可能连不上。
>
> **x86_64 飞牛 NAS** 可选 [v2rayN 飞牛版](https://github.com/CyberShadowX/v2rayN-For-FNOS) 或 [Clash Verge 飞牛版](https://github.com/CyberShadowX/Clash-Verge-For-FNOS)，二选一，节点或订阅需自备。**ARM64** 请使用适配该架构的网络方案。

2026-12-25 · fnOS 1.2.1202 及以上 · x86_64 与 ARM64

**装好后先检查网络。** 在「搜索频道」点击「网络检测后批量检测」。请确认 **Telegram/t.me** 也通过检测。只有「公共网络」通过时，搜索仍可能失败。[查看网络排查步骤](docs/USER_GUIDE.md#先检查-nas-网络)

## 从公开版 1.1.3 升级后有什么变化

- **每个频道先读最多 40 条原帖。** 点击「加载更多」查看较早内容。公开预览每页帖子少时会自动补页。去重、过滤、频道权限和网络超时都可能使卡片少于 40 张。
- **有网盘链接的帖子只显示一张资源卡。** 夸克等网盘保留转存按钮，其他入口收进「附加链接」。仅有外链的帖子显示图文卡片和目标域名，支持打开原帖。列表分开统计这两类帖子。
- **可选 Telegram Web 登录。** 频道没有公开预览时，管理员可通过同一台 NAS 上的配套浏览器，用手机号或扫码登录，无需申请 API 参数。加载帖子时会等待延迟出现的封面。电脑关机后仍可从其他设备搜索。
- **安装前就能看到网络要求。** 飞牛应用介绍、更新说明与安装向导均说明需要自备的网络条件。应用内 GitHub 和帮助入口已指向飞牛版仓库与使用指南。

## 选哪个附件

| 场景 | 文件 |
| --- | --- |
| x86_64 NAS 手动安装 | `CloudSaver-1.1.14-x86.fpk` |
| ARM64 / aarch64 NAS 手动安装 | `CloudSaver-1.1.14-arm.fpk`（尚未在 ARM 实机验收） |
| 需要用 Telegram Web 读取无公开预览的频道 | 可选 `CloudSaver-Telegram-Web-1.1.14.zip`，按[浏览器部署说明](web-companion/README.md)在 NAS 上安装 |
| 检查文件是否完整 | `SHA256SUMS.txt` |

首次安装会联网获取固定版本的官方程序 0.9.3。用安装向导设置账号和密码，无需注册码。1.0.4 及以上版本可原位升级，保留账号、频道和配置。建议先备份数据。1.0.3 及更早版本请先按[迁移指南](docs/USER_GUIDE.md)处理。

**升级后请重新打开 CloudSaver，在「资源搜索」刷新「最新资源」。** 手机端点击「刷新」。已部署配套浏览器的用户请同步更新服务并保留原会话卷。

## 哪些情况需要登录 Telegram

公开搜索无需登录，也无需安装浏览器容器。仅当已保存且启用的频道没有公开预览时，绑定的管理员可以使用自己的账号读取。超时、普通空页或关键词未命中都不会触发账号读取。

- **Telegram Web** 需在 NAS 上部署配套浏览器并保证容器能访问 Telegram。进入「搜索频道 → 登录 Telegram」，在官方登录页点「Log in by phone number」或扫码。验证后点「启用频道读取」。输入框支持粘贴单行文本。打开频道可能标记已读。解除绑定后可在 Telegram 设备管理中结束网页登录。
- **API 扫码登录** 继续支持自备 [Telegram 应用参数](https://my.telegram.org/apps)的用户，无需部署浏览器。此方式使用非官方客户端。

每个实例选择一种方式。建议使用专用账号，通过受信任的 HTTPS、SSH 本地转发或 Tailscale 直连登录。读取范围受账号权限和频道限制。请勿分享会话、二维码或验证码。

[使用指南](docs/USER_GUIDE.md) · [验收范围](docs/VALIDATION.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
