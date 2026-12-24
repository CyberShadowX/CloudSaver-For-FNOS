<p align="center"><img src="assets/official-logo.svg" width="128" height="128" alt="CloudSaver 官方图标"></p>

# CloudSaver For FNOS

> [!IMPORTANT]
> **国内网络下搜索资源，请自备 VPN 或代理（翻墙工具）和可用线路。** 搜索请求由 NAS 发往 Telegram（`t.me`）。只给手机或电脑开 VPN，NAS 仍可能连不上。
>
> **x86_64 飞牛 NAS** 可选 [v2rayN 飞牛版](https://github.com/CyberShadowX/v2rayN-For-FNOS) 或 [Clash Verge 飞牛版](https://github.com/CyberShadowX/Clash-Verge-For-FNOS)，二选一，节点或订阅需自备。**ARM64** 请使用适配该架构的网络方案。

**CloudSaver** 在飞牛 NAS 上搜索 Telegram 频道、解析分享链接，支持将资源转存到 115、夸克、天翼和 123 云盘等网盘。在飞牛应用中心搜索 **CloudSaver**，或在下方下载手动安装包。安装向导中设置账号和密码，无需注册码。应用中心版本以设备实际显示为准。

安装后打开「搜索频道 → 网络检测后批量检测」。请确认 **Telegram/t.me** 也通过检测。如果只显示公共网络通过，先看[网络排查步骤](docs/USER_GUIDE.md#先检查-nas-网络)。

[下载最新版](https://github.com/CyberShadowX/CloudSaver-For-FNOS/releases/latest) · [发行说明](RELEASE_NOTES.md) · [使用与迁移指南](docs/USER_GUIDE.md) · [验收范围与限制](docs/VALIDATION.md)

| 项目 | 当前版本 |
| --- | --- |
| 封装版本 | `1.1.14` |
| 固定上游版本 | CloudSaver `0.9.3` |
| 平台 | fnOS `1.2.1202` 或以上；x86_64（`CloudSaver-1.1.14-x86.fpk`）与 ARM64 / aarch64（`CloudSaver-1.1.14-arm.fpk`，使用官方 arm64 镜像，尚未在 ARM 实机验收，问题请提 Issue） |
| 登录账号 | 安装向导设置，无注册码；「应用中心 → CloudSaver → 设置」可重设 |
| 运行身份 | 飞牛为本应用创建的 `CloudSaver` 账户（`run-as=package`） |
| 网页入口 | HTTP `8008`，从飞牛桌面图标打开 |
| 内部后端 | `127.0.0.1:18009` |
| 应用标识 | `CloudSaver` |

## 1.1.14 频道翻页与封面

升级后重新打开网页，进入「资源搜索」，点击「最新资源」刷新。手机端点击「刷新」。页面按配置顺序列出所有已启用频道，桌面端同时显示各类频道数量。桌面左下角显示「飞牛 1.1.14」，悬停可查看上游版本 `0.9.3`。应用中心的安装版本以设备实际显示为准。

- 每个频道先读取最多 40 条原帖，再点「加载更多」查看更早的内容。去重和筛选后，卡片可能少于原帖数。Telegram Web 需要同步更新配套服务，沿用原会话卷。
- 公开预览每页只有几条消息时，会继续请求较早的页面。含两类帖子的频道在标题里分别列出资源和仅外链帖数量，网盘卡片附带的链接不重复计数。
- 展开仅含外链的频道，卡片按原帖展示配图、标题、发布时间、简介和目标域名。配图跟随现有图片直连或代理设置。原帖没有图片或加载失败时，文字和链接仍可用。
- 主按钮沿用原帖的首个链接文字。点击「更多链接」可展开其余入口，点击「查看原帖」可查看完整消息。
- 同一帖含有网盘资源和普通链接时，保留一张网盘卡片，普通链接收在「附加链接」里。只有普通链接的帖子单独展示。普通外链只供打开，不参与一键转存。移动云盘与影巢分享链接继续按原有规则识别。
- 公开消息里没有匹配链接时，展开频道可查看公开原帖。有更早的消息时可以继续加载。
- 「无公开预览」表示频道存在，但 Telegram 没有返回公开消息。这类频道不会进入「删除异常频道」列表。管理员可以在「搜索频道」选择[登录 Telegram](docs/USER_GUIDE.md#登录-telegram)，让自己的账号读取已启用且无公开预览的频道。正常的公开频道仍使用网页。网络错误、空页和关键词未命中不会触发账号读取。
- **免 API 的 Telegram Web** 在同一台 NAS 上部署[可选浏览器服务](web-companion/README.md)，已完成同机注册后，直接打开「搜索频道 → 登录 Telegram」，在官方页面点「Log in by phone number」输入手机号，或使用扫码登录。首次登录后点「启用频道读取」。无须再次下载或填写配对码。电脑关机后，NAS 仍可响应搜索。从最新可分享帖子开始读取，每页最多 40 条。关键词在当页内容中匹配。网页打开频道可能标记已读。登录状态留在容器专用卷。
- **登录输入** 先点选目标框，再键入或用 Ctrl+V、⌘V 粘贴单行文本。也可以在下方键盘区右键或长按粘贴。新版配套浏览器按每批画面确认登录状态，缩短按键后等待画面更新的时间。
- **原有 API 扫码登录** 已有自己的 [Telegram 应用参数](https://my.telegram.org/apps) 时可直接使用，不需要浏览器容器。该方式通过非官方客户端登录，会话保存在本机应用私有目录。
- 每个实例可选一种方式，只有绑定的管理员能使用。建议使用专用账号。网页模式解除配对后，请通过手机 Telegram 的「设备」单独结束网页登录。
- 关键词搜索继续只展示匹配项。详见[使用指南](docs/USER_GUIDE.md#搜索频道与-pansou)。

## 原生运行方式

首次安装时，安装器按 [upstream.json](upstream.json) 为本机 CPU（amd64 或 arm64）声明的固定摘要获取官方程序。来源有官方 Docker Hub 和国内镜像 `docker.1ms.run`、`docker.1panel.live`：安装器先并行测速（只取很小的清单文件），从最快的可用来源开始下载，失败时自动换源并整体重试一次，不再在 Docker Hub 超时上干等。无论来源，镜像清单、配置和每一层内容都按固定摘要校验，镜像只能让下载失败，不能改变内容。随后提取为应用私有的 Node、musl 依赖、CloudSaver 程序和静态网页。下载使用的匿名访问令牌仅保留在内存中。

安装、升级、启停钩子和服务全部以应用专用账户运行，不需要 root、Docker daemon、chroot 或容器命名空间。封装自身所需的 aiohttp 等纯 Python 依赖固定版本和 SHA-256 后随包提供（见 [vendor/python-wheels.json](vendor/python-wheels.json)），不再在安装时调用 `apt`。安装或启动失败时，应用中心会显示具体原因。

上游目前公开的源码停在 `0.2.5`，较新的官方镜像由作者另行构建、未附带可再分发的许可。因此本仓库和 FPK **不分发上游程序**，安装设备从作者官方来源获取。这里的 [MIT 许可](LICENSE) 仅覆盖本仓库维护的封装代码，不扩展上游程序或其他项目的授权范围。[上游版本说明](https://github.com/jiangrui1994/CloudSaver#readme)

## 安装与使用

1. 在飞牛应用中心搜索 CloudSaver 直接安装，应用中心会按设备自动选择 x86 或 ARM 版本。手动安装时，从本项目发行页面取得对应 CPU 的 FPK 与 `SHA256SUMS.txt`，核对摘要后在应用中心手动上传。
2. 安装向导第一步设置**登录用户名和密码**（用户名 3–20 位英文字母、数字或 `_ . @ -`；密码 6–64 位，不含空格和中文）。这就是 CloudSaver 的管理员账号，不需要任何注册码。
3. 确认 `8008`、`18009` 端口空闲，安装期间 NAS 可以联网。获取官方程序（约 70 MB）通常 1–3 分钟。
4. 从飞牛桌面打开 CloudSaver，用向导里设置的账号登录，再完成网络和网盘设置。
5. 在「搜索频道」添加频道并保存，再回到「资源搜索」刷新「最新资源」。如果 NAS 已能直接访问 Telegram，无需额外安装代理客户端。

### 登录账号

- 账号由安装向导创建：服务首次启动时，封装在本机直接调用官方程序创建这个管理员，用户全程看不到注册码。
- **忘记密码或想改用户名**：飞牛「应用中心 → 已安装 → CloudSaver → 设置」，填写用户名和新密码后提交，几秒内生效，无需重启。填写已有管理员的用户名即重设其密码；只有一个管理员时填写新用户名会同时改名。
- 网页上的「注册/重置」入口已隐藏，公开注册接口被封装网关拒绝，局域网里的其他人无法再用默认注册码 `9527` 自行注册。
- 从 1.0.x 升级的用户：原账号、密码和全部数据保持不变。如果当初没注册成功，同样在「设置」里填写用户名和密码即可创建管理员。
- 向导填写的密码只在安装或设置提交时写入一次应用私有文件（`0600`），服务应用后立即删除，不进入日志，也不会传给 CloudSaver 进程的环境变量。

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

使用 Python `3.11+` 和 Node.js `18.20+`，先安装与安装包完全相同的纯 Python 依赖，再运行测试：

```powershell
python tools/prepare_test_env.py
$env:PYTHONPATH=(Resolve-Path work/pinned-python).Path
$env:AIOHTTP_NO_EXTENSIONS=1; python -m unittest discover -s tests -q
python tools/build_package.py --fnpack 'F:\path\to\fnpack-1.3.4-windows-amd64' --key developer.key --cert developer.crt
```

构建器只接受官方 fnpack `1.3.4`（Windows 或 Linux x86 版本，SHA-256 固定在 [build_package.py](tools/build_package.py)），按清单下载并校验依赖 wheel 和 pyaes 源码包，用开发者证书签名，并原样发布 fnpack 的签名输出。默认一次构建 x86 与 ARM 两个包（可用 `--platform x86` 或 `--platform arm` 只构建一个），两者只有平台声明和固定的上游镜像不同。没有证书时可加 `--nosign` 生成仅供本地测试的 `*-unsigned-test.fpk`，该包不能上架。构建输出为 `dist/CloudSaver-1.1.14-x86.fpk`、`dist/CloudSaver-1.1.14-arm.fpk`、`dist/build-inventory.json` 和 `dist/SHA256SUMS.txt`。Windows 上的 Linux 专属测试会跳过，源码测试通过不能替代目标 NAS 实测。

## 更新与恢复

封装通过新版 FPK 升级；上游程序固定到已声明的版本和摘要，不跟随 `latest` 自动变化。升级时停止服务并保存配置检查点；异常收尾尚未确认时，先检查并恢复现场，再继续重启或升级。详见 [更新与恢复](docs/USER_GUIDE.md#更新与恢复)。

## 致谢

- [CloudSaver 上游](https://github.com/jiangrui1994/CloudSaver)：应用、使用文档和官方蓝色 CS 图标。
- [PanSou](https://github.com/fish2018/pansou)：可选公开频道资料来源。
- aio-libs 等 Python 依赖：见 [第三方声明](THIRD_PARTY_NOTICES.md)。

本项目为非官方 fnOS 封装。官方图标和随包依赖的固定来源、摘要与许可见 [第三方声明](THIRD_PARTY_NOTICES.md)。
