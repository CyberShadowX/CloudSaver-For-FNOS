<p align="center"><img src="https://raw.githubusercontent.com/CyberShadowX/CloudSaver-For-FNOS/v1.1.0/assets/official-logo.svg" width="96" height="96" alt="CloudSaver 官方图标"></p>

# CloudSaver For FNOS v1.1.0

2026-12-11 · 取消注册码、新增 ARM 版、安装更快更稳。

## 变化

- **不再需要注册码。** 安装向导第一步直接设置登录用户名和密码，装好打开就能登录。服务首次启动时由封装在本机创建这个管理员，用户看不到也用不到注册码。
- **忘记密码可在飞牛里重设。** 「应用中心 → 已安装 → CloudSaver → 设置」填写用户名和新密码，几秒内生效，无需重启。只有一个管理员时，填写新用户名会同时改名。
- **关闭公开注册。** 网页的「注册/重置」入口已隐藏，网关拒绝公开注册接口，局域网里的人不能再用默认注册码自行注册。
- **新增 ARM 版本。** `CloudSaver-1.1.0-arm.fpk` 适用于 ARM64（aarch64）飞牛设备，使用作者官方 arm64 镜像。
- **安装更快、更少失败。** 安装时先并行测速 Docker Hub 和国内镜像，从最快的可用来源开始下载，失败自动换源并整体重试一次，不再卡在 Docker Hub 超时上。内容仍按固定摘要逐层校验。
- 上游 CloudSaver 仍固定为 `0.9.3`，安装包不分发上游程序。

## 升级

- 1.0.4 / 1.0.5：在应用中心直接升级，原账号、密码、频道和全部设置保持不变。当初没注册成功的，升级后在「设置」里填写用户名和密码即可创建管理员。
- 1.0.3 及更早：先按 [README](https://github.com/CyberShadowX/CloudSaver-For-FNOS#从-103-及更早版本升级) 执行一次 `migrate_legacy_layout.py --apply`，再安装本版。

## 验证范围

fnOS 1.2.1202 / x86_64 实机：全新安装（向导账号自动创建并可登录）、设置里重设密码与改名、公开注册被拒、重启后账号保持；数据文件和服务进程环境中均找不到明文密码。维护者实例 1.0.5→1.1.0 应用中心原位升级，签名 `verified`，data、config、运行模式与升级前逐字节一致，37 个频道保留。**ARM 版没有在 ARM 实机上运行过**：它与 x86 版代码相同，只是平台声明和固定的官方 arm64 镜像不同（加载器 `ld-musl-aarch64.so.1` 已从官方镜像核对）。遇到问题请提 Issue。

[使用指南](docs/USER_GUIDE.md) · [验收记录](docs/VALIDATION.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
