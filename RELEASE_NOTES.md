<p align="center"><img src="https://raw.githubusercontent.com/CyberShadowX/CloudSaver-For-FNOS/v1.1.3/assets/official-logo.svg" width="96" height="96" alt="CloudSaver 官方图标"></p>

# CloudSaver For FNOS v1.1.3

2026-12-20 · x86_64 与 ARM64

**升级后请重新打开 CloudSaver，进入「资源搜索」，点击「最新资源」刷新一次。** 手机端点击「刷新」。刷新前显示的是上次搜索的缓存。

## 可选的 Telegram 扫码登录

- 公开频道继续使用网页。仅当已保存且启用的频道没有公开预览时，绑定它的管理员可通过账号读取消息。网页超时、普通空页或关键词未命中不会触发账号读取。
- 在「搜索频道」使用自己的 [Telegram 应用参数](https://my.telegram.org/apps) 生成二维码，再用手机扫码确认。支持两步验证。请通过 HTTPS、本机 SSH 转发或直连 Tailscale 地址操作。
- 这是非官方客户端。建议使用专用账号。用户会话和应用参数保存在本机应用私有目录，可退出并解除绑定。应用不会自动加入频道或发送消息。读取范围受账号权限及频道设置限制。

## 外链频道也能看图文

- 外链帖子和网盘资源采用相近的图文布局，显示原帖配图、标题、发布时间、简介和主链接域名。有些帖子还会列出集数、容量、评分或主演。
- 图片跟随原有直连和代理设置。没有图片或图片加载失败时，仍可查看正文摘要、打开原帖和展开更多链接。
- 只有外链时直接显示帖子。遇到既有网盘资源又有普通外链的频道，可展开外链区。普通外链不参与网盘转存，请在访问前核对目标域名。
- 最新资源按配置顺序展示全部已启用频道。桌面端分开统计有资源、仅外链、无公开预览等状态。加载更多时同步更新帖子，读取失败时可以重试。
- 频道存在但 Telegram 仅提供介绍页时，检测会提示「存在 · 无公开预览」。批量删除异常频道会保留此类频道。绑定后请在「资源搜索」中查看账号读取结果。
- 桌面网页版显示飞牛封装版本，读取旧版缓存时会提示刷新。关键词搜索继续只展示命中的资源。

## 安装与升级

- fnOS 1.2.1202 及以上，按设备架构选择 `CloudSaver-1.1.3-x86.fpk` 或 `CloudSaver-1.1.3-arm.fpk`。安装向导中设置账号和密码，无需注册码。
- 从 1.0.4 或更新版本原位升级，沿用原有账号、频道和配置。建议先备份应用数据与配置。1.0.3 及更早版本请先按[迁移指南](https://github.com/CyberShadowX/CloudSaver-For-FNOS/blob/v1.1.3/docs/USER_GUIDE.md)迁移。
- 安装后可在应用中心和桌面网页版左下角核对封装版本 1.1.3。上游仍为 0.9.3，官方程序在安装时按固定摘要获取。搜索依赖设备访问 Telegram 公开网页。可选的账号读取还需设备能连接 Telegram 客户端服务。

## 验证范围

已在 x86_64 飞牛 NAS 上原位升级并核对配置、频道和公开搜索。桌面与手机视图、两个安装包的模拟登录和分页均已检查。ARM 尚未在实机安装，未使用个人 Telegram 账号验收或执行网盘转存。

[使用指南](https://github.com/CyberShadowX/CloudSaver-For-FNOS/blob/v1.1.3/docs/USER_GUIDE.md) · [验收记录](https://github.com/CyberShadowX/CloudSaver-For-FNOS/blob/v1.1.3/docs/VALIDATION.md) · [第三方声明](https://github.com/CyberShadowX/CloudSaver-For-FNOS/blob/v1.1.3/THIRD_PARTY_NOTICES.md)
