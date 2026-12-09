<p align="center"><img src="https://raw.githubusercontent.com/CyberShadowX/CloudSaver-For-FNOS/v1.0.5/assets/official-logo.svg" width="96" height="96" alt="CloudSaver 官方图标"></p>

# CloudSaver For FNOS v1.0.5

2026-12-09 · 注册码提示与报错改进。

## 变化

- **直接告诉你注册码。** 根据飞牛应用中心的用户评价，登录页、注册页和安装向导都会显示：第一个管理员使用注册码 `230713`（创建管理员后自动失效），其他用户默认 `9527`，管理员可在「系统设置 → 注册码设置」修改或关闭注册。提示只是页面上的文字，不改动上游程序，也不会泄露管理员修改后的注册码。
- **商店介绍补充说明。** 写明注册方法，以及国内网络需要在「系统设置 → 代理设置」填写代理才能搜到 Telegram 频道资源。
- **报错更准确。** 端口占用、下载内容未通过摘要校验、上次停止未完成清理等情况，在应用中心分别显示具体原因；多个下载源共用一个总超时。
- 其余与 1.0.4 相同：应用专用账户运行、签名安装包、随包运行依赖、Docker Hub 不通时自动用国内镜像。上游 CloudSaver 仍固定为 `0.9.3`。

## 升级

- 1.0.4：在应用中心直接升级，配置全部保留。
- 1.0.3 及更早：先下载本页附件 `migrate_legacy_layout.py`，在 NAS 上执行 `sudo python3 migrate_legacy_layout.py --apply`，再安装本版 FPK。见 [README](https://github.com/CyberShadowX/CloudSaver-For-FNOS#从-103-及更早版本升级)。

## 验证范围

fnOS 1.2.1202 / x86_64：维护者实例 1.0.4→1.0.5 应用中心原位升级，签名校验 `verified`；停机状态下 data、config、运行模式与升级前一致，数据目录无 root 文件，服务为应用账户，两个代理应用保持运行。实际网页确认登录页与注册页提示显示。Windows 测试 149 项（143 通过、6 项 POSIX 跳过）。

[使用指南](docs/USER_GUIDE.md) · [验收记录](docs/VALIDATION.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
