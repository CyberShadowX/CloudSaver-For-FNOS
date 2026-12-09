<p align="center"><img src="assets/official-logo.svg" width="128" height="128" alt="CloudSaver 官方图标"></p>

# CloudSaver For FNOS

[CloudSaver For FNOS](https://github.com/CyberShadowX/CloudSaver-For-FNOS) 是本 GitHub 项目的名称。安装到 NAS 的应用始终名为 **CloudSaver**，包括应用中心、桌面图标、网页左上角、浏览器标题和安装名称；使用官方蓝色 CS 图标。个人频道与其他设置保存在设备自己的数据目录。

已上架**飞牛应用中心**（搜索 CloudSaver 即可安装）。1.0.4 起以飞牛应用专用账户运行（不使用 root），安装包使用飞牛开发者证书签名。已在 fnOS `1.2.1202` / Debian 12 / x86_64 完成全新安装、从 1.0.3 迁移升级、启停与真实搜索验收。[验收范围与限制](docs/VALIDATION.md) · [v1.0.5 发行说明](RELEASE_NOTES.md)

| 项目 | 当前版本 |
| --- | --- |
| 封装版本 | `1.0.5` |
| 固定上游版本 | CloudSaver `0.9.3` |
| 平台 | fnOS `1.2.1202` 或以上，x86_64 / amd64（FPK 标识为 `x86`） |
| 运行身份 | 飞牛为本应用创建的 `CloudSaver` 账户（`run-as=package`） |
| 网页入口 | HTTP `8008`，从飞牛桌面图标打开 |
| 内部后端 | `127.0.0.1:18009` |
| 应用标识 | `CloudSaver` |

## 原生运行方式

首次安装时，安装器按 [upstream.json](upstream.json) 的固定摘要获取官方程序：优先访问官方 Docker Hub，无法访问时依次改用国内镜像 `docker.1ms.run`、`docker.1panel.live`。无论来源，镜像清单、配置和每一层内容都按固定摘要校验，镜像只能让下载失败，不能改变内容。随后提取为应用私有的 Node、musl 依赖、CloudSaver 程序和静态网页。下载使用的匿名访问令牌仅保留在内存中。

安装、升级、启停钩子和服务全部以应用专用账户运行，不需要 root、Docker daemon、chroot 或容器命名空间。封装自身所需的 aiohttp 等纯 Python 依赖固定版本和 SHA-256 后随包提供（见 [vendor/python-wheels.json](vendor/python-wheels.json)），不再在安装时调用 `apt`。安装或启动失败时，应用中心会显示具体原因。

上游目前公开的源码停在 `0.2.5`，与较新官方镜像的实现存在差异。本仓库和 FPK **不分发较新版本的上游程序**，安装设备从作者官方来源获取。这里的 [MIT 许可](LICENSE) 仅覆盖本仓库维护的封装代码，不扩展上游程序或其他项目的授权范围。[上游版本说明](https://github.com/jiangrui1994/CloudSaver#readme)

## 安装与使用

1. 应用中心上架后，在飞牛应用中心搜索 CloudSaver 直接安装。手动安装时，从本项目发行页面取得 FPK 与 `SHA256SUMS.txt`，核对摘要后在应用中心手动上传。
2. 确认 `8008`、`18009` 端口空闲，安装期间 NAS 可以联网。下载官方程序（约 70 MB）通常需要 1–5 分钟。
3. 从飞牛桌面打开 CloudSaver，按下节注册账号，再完成网络和网盘设置。
4. 搜索依赖 Telegram 公开频道。国内网络通常需要在「系统设置 → 代理设置」填写可用代理，否则搜索结果为空。

### 首次注册（注册码）

CloudSaver 注册账号需要注册码，登录页和安装向导会显示同样的提示：

| 账号 | 注册码 | 说明 |
| --- | --- | --- |
| 第一个管理员 | `230713` | 上游默认值，只在还没有管理员时有效，创建管理员后自动失效 |
| 其他用户 | `9527` | 默认普通注册码；管理员可在「系统设置 → 注册码设置」修改，或改为「关闭注册」 |

打开网页后点「注册/重置」，填写用户名、密码和注册码即可。建议管理员创建后立即修改普通注册码，或在不需要其他用户时关闭注册。

默认入口使用 HTTP，适合受控的家庭网络或已有的安全远程入口；需要 HTTPS 时，可使用自己的受控反向代理。日常使用、存储位置、备份与恢复详见 [使用与迁移指南](docs/USER_GUIDE.md)。

## 从 1.0.3 及更早版本升级

1.0.0–1.0.3 以 root 运行，会在数据目录留下 root 所有的条目；飞牛不会在应用改为专用账户运行时转移它们。直接升级会被 1.0.4 拒绝，应用中心提示先迁移。迁移只需一次：

```bash
# 从本项目 Release 下载 migrate_legacy_layout.py 并上传到 NAS 后：
sudo python3 migrate_legacy_layout.py           # 只显示将要迁移的条目
sudo python3 migrate_legacy_layout.py --apply   # 停止旧版、交还文件所有权（内容不变）、停用旧启动脚本
```

随后在应用中心手动安装 1.0.4 或更高版本的 FPK 完成升级，频道、账号、插件、密钥和运行模式全部保留，升级时还会自动生成配置检查点。升级前如需退回 1.0.3，执行 `sudo python3 migrate_legacy_layout.py --rollback`。详见 [使用指南](docs/USER_GUIDE.md#从-103-及更早版本升级)。

## 从 Docker 迁移

迁移按 **核验原版本和真实存储 → 一致性备份 → 通用空配置安装 → 只在安装设备导入 → 配置与功能验收 → 清理旧部署** 的顺序执行。

- 保留完整 `data`、`config` 和盘点发现的其他持久化内容，核对频道内容、顺序、开关，以及账号、插件和系统设置。
- 验收使用独立副本；原生版与旧容器不能同时写入同一数据库。
- 旧容器占用 `8008` 时，先完成备份和独立测试，再在切换窗口停止旧服务、释放端口。停止服务与删除旧部署分开安排。
- 原生版通过实际搜索、启停、升级与配置保留验收后，才精确清理 CloudSaver 专属 Docker 对象，并留下受限恢复备份。

具体步骤与核验工具边界见 [迁移流程](docs/USER_GUIDE.md#从-docker-迁移)。

## 搜索频道与 PanSou

保留 CloudSaver 现有搜索方式。PanSou 仅作为可选的公开频道资料来源，按需在频道管理中增量导入、去重，并保留已有频道的排序和启用状态。本项目不接入 PanSou 搜索引擎、API 或插件服务。频道导入方法参考 [CloudSaver 作者使用文档](https://www.yuque.com/xiaoruihenbangde/ggogn3/ga6gaaiy5fsyw62l) 和 [PanSou 官方项目](https://github.com/fish2018/pansou)。

## 配置与公开发布

FPK 从明确的程序文件白名单构建，个人配置在安装设备上另行迁入。安装包和公开仓库不携带个人频道、账号、网盘 Cookie、数据库、日志或私密备份；新设备的 JWT 密钥在本机随机生成。全新安装使用生产模式及随机强密钥；迁移时保留原部署的配置、密钥和运行模式。

## 本地测试与构建

使用 Python `3.11+`，先安装与安装包完全相同的纯 Python 依赖，再运行测试：

```powershell
python -m pip install --require-hashes --only-binary=:all: -r requirements-test.txt
$env:AIOHTTP_NO_EXTENSIONS=1; python -m unittest discover -s tests -q
python tools/build_package.py --fnpack 'F:\path\to\fnpack-1.3.4-windows-amd64' --key developer.key --cert developer.crt
```

构建器只接受官方 fnpack `1.3.4`（Windows 或 Linux x86 版本，SHA-256 固定在 [build_package.py](tools/build_package.py)），按清单下载并校验依赖 wheel，用开发者证书签名，并原样发布 fnpack 的签名输出。没有证书时可加 `--nosign` 生成仅供本地测试的 `*-unsigned-test.fpk`，该包不能上架。构建输出为 `dist/CloudSaver-1.0.5-x86.fpk`、`dist/build-inventory.json` 和 `dist/SHA256SUMS.txt`。Windows 上的 Linux 专属测试会跳过，源码测试通过不能替代目标 NAS 实测。

## 更新与恢复

封装通过新版 FPK 升级；上游程序固定到已声明的版本和摘要，不跟随 `latest` 自动变化。升级时停止服务并保存配置检查点；异常收尾尚未确认时，先检查并恢复现场，再继续重启或升级。详见 [更新与恢复](docs/USER_GUIDE.md#更新与恢复)。

## 致谢

- [CloudSaver 上游](https://github.com/jiangrui1994/CloudSaver)：应用、使用文档和官方蓝色 CS 图标。
- [PanSou](https://github.com/fish2018/pansou)：可选公开频道资料来源。
- aio-libs 等 Python 依赖：见 [第三方声明](THIRD_PARTY_NOTICES.md)。

本项目为非官方 fnOS 封装。官方图标和随包依赖的固定来源、摘要与许可见 [第三方声明](THIRD_PARTY_NOTICES.md)。
