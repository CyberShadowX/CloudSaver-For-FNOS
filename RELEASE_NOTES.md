<p align="center"><img src="https://raw.githubusercontent.com/CyberShadowX/CloudSaver-For-FNOS/v1.0.4/assets/official-logo.svg" width="96" height="96" alt="CloudSaver 官方图标"></p>

# CloudSaver For FNOS v1.0.4

2026-12-09 · 改为应用专用账户运行，签名安装包，提交飞牛应用中心。

## 变化

- **不再使用 root。** 安装、升级、启停钩子和服务全部以飞牛为本应用创建的 `CloudSaver` 账户运行（`run-as=package`），符合飞牛应用中心上架要求。
- **签名安装包。** 使用飞牛开发者证书签名，手动安装不再出现“未经验证应用”提示。商店版与本页附件是同一个 FPK。
- **运行依赖随包提供。** aiohttp 等 10 个纯 Python 包固定版本与 SHA-256 随包携带，安装时不再调用 `apt`。
- **国内网络可安装。** Docker Hub 无法访问时，自动改用 `docker.1ms.run`、`docker.1panel.live` 镜像下载官方程序；清单、配置与每一层仍按固定摘要校验。1.0.3 在无法访问 Docker Hub 的网络中首次安装会失败。
- **失败原因可见。** 端口占用、下载失败、旧版目录未迁移等情况，会在应用中心直接显示中文原因。
- 最低系统版本调整为 fnOS `1.2.1202`（本版实测版本）。上游 CloudSaver 仍固定为 `0.9.3`，应用名称、标识、端口和数据目录不变。

## 从 1.0.3 及更早版本升级

旧版留下的 root 目录需要先执行一次迁移（回滚资料保存在数据目录旁仅 root 可访问的 `CloudSaver-legacy-migration`）：下载本页附件 `migrate_legacy_layout.py`，在 NAS 上执行 `sudo python3 migrate_legacy_layout.py --apply`，再在应用中心手动安装本版 FPK。频道、账号、插件、密钥与运行模式全部保留。步骤与回滚见 [README](https://github.com/CyberShadowX/CloudSaver-For-FNOS#从-103-及更早版本升级)。

## 验证范围

fnOS 1.2.1202 / x86_64 实测：全新安装（Docker Hub 不通，经镜像下载）、新版本间升级、1.0.3 代码副本的迁移/回滚/再迁移/升级全流程、维护者生产实例从 1.0.3 原位升级。生产实例升级后 data、config、运行模式与升级前逐字节一致，37 频道、3 插件保留，服务进程为应用账户，数据目录无 root 文件；全新实例经代理完成真实关键词搜索。Windows 测试 146 项（140 通过、6 项 POSIX 跳过），NAS 普通用户 146/146。

详细结果见[验收记录](docs/VALIDATION.md)。未执行真实网盘写入、整机重启或生产回滚。

[使用指南](docs/USER_GUIDE.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [CloudSaver For FNOS](https://github.com/CyberShadowX/CloudSaver-For-FNOS)
