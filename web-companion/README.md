# CloudSaver 的 NAS 浏览器服务

> [!IMPORTANT]
> **国内网络下搜索资源，请自备 VPN 或代理（翻墙工具）和可用线路。** 搜索请求由 NAS 发往 Telegram（`t.me`）。只给手机或电脑开 VPN，NAS 仍可能连不上。
>
> **x86_64 飞牛 NAS** 可选 [v2rayN 飞牛版](https://github.com/CyberShadowX/v2rayN-For-FNOS) 或 [Clash Verge 飞牛版](https://github.com/CyberShadowX/Clash-Verge-For-FNOS)，二选一，节点或订阅需自备。**ARM64** 请使用适配该架构的网络方案。

**容器需要能独立访问 Telegram Web。** 它不会自动继承 CloudSaver 的代理设置。需要在电脑关机后继续搜索无公开预览的频道时，在**安装了 CloudSaver 1.1.14 的同一台飞牛 NAS** 上部署本服务。普通公开搜索和原有 API 登录均无需安装它。服务没有定时抓取任务，只有绑定的管理员发起搜索时才会按需读取。

**已经显示「登录 Telegram」时，可直接在 CloudSaver 中用手机号或扫码登录。** 以下步骤供 NAS 管理员首次部署使用。原有手动配对可以继续使用。

## 1. 部署浏览器

1. 确认飞牛已安装并启动 Docker。将整个 ZIP 解压到仅管理员能修改的目录中，保留 `compose.yaml` 和同级 `extension/` 目录。项目名建议使用 `cloudsaver-web`。
2. 在该目录新建本机文件 `.env`，设置 `CS_WEB_PASSWORD` 为远程桌面独立密码。请使用至少 16 个字符的随机密码，不要使用 NAS 或 Telegram 的密码。没有设置密码时 Compose 会拒绝启动。
3. 通过 Tailscale 使用时，将 `CS_WEB_BIND` 设置为 NAS 自己的 Tailscale IPv4 地址。默认只在 NAS 的 `127.0.0.1` 监听。不要设置为 `0.0.0.0`，不要把远程桌面开放到公网。
4. 同机注册要求 CloudSaver 恰好有一名有效管理员。首次部署请在受信任的 root 私有目录中操作。目录本身权限为 0700，.env 为 0600，扩展目录和公开脚本由 root 持有。用下面的命令注册并启动。脚本在本机生成设备和登录窗口的配置，不接触 Telegram 账号。若已有 1.1.4 手动配对，应继续使用手动方式，或先在界面解除旧配对。
5. 重启一次 CloudSaver 以识别新注册。容器首次启动需要联网拉取固定版本的 LinuxServer Chromium 多架构镜像，容器需能访问宿主机的 8008 端口和 Telegram 官网。

```sh
python3 -I -B setup_local.py
docker compose -p cloudsaver-web up -d
```

每次更新配套包后保留原 .env、extension/device.local.json 和专用卷，覆盖公开文件后重新执行这两条命令。脚本会按扩展内容更新挂载路径，避免 Chromium 继续使用旧代码。

本机注册文件包含私密数据。不要共享 .env、extension/device.local.json、应用运行目录和浏览器卷。不要在服务目录打包发布。保留同一项目名与命名卷，不能让两个浏览器同时使用该卷。

**从手动版迁移**请先停止该项目，核实原有命名卷仅供这个服务使用。若新旧 PUID 或 PGID 不同，记录原属主，按实际 UID 和 GID 迁移该卷中由原浏览器用户持有的文件，保留其他属主和组，切勿跟随符号链接。若 Chromium 报旧主机锁，确认旧进程已退出且没有容器在使用卷，才可将卷内 cloudsaver-web 里的三个旧软链接 SingletonLock、SingletonSocket 和 SingletonCookie 移到单独的保留目录。请勿删除配置目录或卷。

`.env` 格式如下。尖括号部分需替换为本机值，不要把文件上传到代码仓库或分享给他人。

```dotenv
CS_WEB_PASSWORD=<独立的远程桌面密码>
CS_WEB_BIND=<NAS的Tailscale地址>
```

若只通过 SSH 隧道访问，删除上面第二行，保留默认的回环监听。客户端建立本地端口转发后打开 https://127.0.0.1:18443/ 。转发的本地和 NAS 目标端口均为 18443，目标主机为 NAS 自己的 127.0.0.1。请核实 SSH 主机身份。

容器中的浏览器独立联网，不会复制 CloudSaver 的代理配置。需要代理时，可在 .env 中另加一行 `CS_WEB_PROXY_FLAG=--proxy-server=http://代理主机:端口`，替换为容器可达的无凭据地址。容器中的 127.0.0.1 指向容器本身。不要在这里写入账号、密码或订阅地址。修改后重新创建容器，保留命名卷。

## 2. 在 CloudSaver 中登录

通过可信 HTTPS、SSH 本地转发或 Tailscale 直连打开 CloudSaver，进入「搜索频道 → 登录 Telegram」。弹窗显示 NAS 上的 Telegram 官方登录页。点击 **Log in by phone number**，在官方页面输入手机号，按提示继续验证。也可以用手机 Telegram「设置 → 设备 → 连接桌面设备」扫码。

仅当前指定的管理员可以使用这个窗口。每次开放 5 分钟，登录后自动关闭。先点选官方输入框，再键入或按 Ctrl+V、⌘V。触屏可长按下方键盘区粘贴。窗口只接收本次主动粘贴的短单行文本，不同步剪贴板。

桌面通道只显示画面，输入通过独立的临时加密通道送往官方登录页面，不能操作浏览器工具栏或聊天列表。新版本对每批画面单独确认登录状态，旧浏览器仍会延时传输且不支持粘贴。请将配套文件和应用同步升级。首次使用或停用后点击「启用频道读取」，刷新「最新资源」。已启用的浏览器重新登录后沿用原授权。

### 手动配对模式

没有同机注册时可以仅运行 compose.yaml，保留旧的手动配对流程。

- 通过可信 HTTPS、SSH 本地转发或 Tailscale 直连地址打开 CloudSaver。管理员进入「搜索频道 → 连接 Telegram Web」，确认范围后生成有效期 5 分钟的配对码。已使用 API 模式时需要先通过界面退出该绑定，两个模式不能同时启用。
- 使用 HTTPS 打开 NAS 的 Tailscale 地址，端口 18443。远程桌面的用户名为 `cloudsaver`，密码为刚设置的独立密码。首次使用的是容器自签名证书，请通过受信任网络核实目标。不要在来历不明的页面输入凭据。
- 在 NAS 浏览器的 CloudSaver 扩展页输入配对码。若没有自动打开，点扩展菜单中的 CloudSaver。若扩展未加载，打开 `chrome://extensions`，启用开发者模式，选择加载已解压的扩展程序，目录为容器内的 `/opt/cloudsaver-web`。
- 在 **https://web.telegram.org/k/** 登录有权查看目标频道的账号。手机 Telegram 进入「设置 → 设备 → 连接桌面设备」，扫码并确认。两步验证只在官方 Telegram 页面完成。建议使用专用账号。不要把二维码、密码、验证码、会话或配对码交给他人。
- 回到 CloudSaver「资源搜索」，刷新「最新资源」并展开目标频道，核对来源标记和资源。浏览器在线只说明两端已配对并连通。可关掉电脑上的远程桌面页面，让 NAS 上的容器保持运行。

## 3. 读取范围与停用

每次请求先看公开网页。只处理已启用、只有频道介绍的公开用户名频道，不支持邀请链接或私密群组。网页模式在 NAS 专用浏览器中临时打开指定频道，先回到最新位置，再向上滚动，等待封面并收集最多 40 条可分享帖子。点击「加载更多」才取下一页。关键词在当页内容中匹配。不会自动入群、发消息或点击帖子里的链接。网页打开频道可能标记已读。网页布局、频道更名、访问权限、代理和内容保护都会影响结果。遇到异常请先在 NAS 官方网页中检查。

配对信息与 Telegram 登录分别管理。「搜索频道 → 管理连接 → 停用频道读取」（手动模式下为「解除配对」）使旧配对失效，不会注销 Telegram。若需终止登录，请在手机 Telegram「设备」中结束对应的 Web 会话。切换账号前先解除配对。按上述项目名部署时，在服务目录运行 `docker compose -p cloudsaver-web stop` 即可停用服务。自定义项目名请使用部署时的名称。浏览器会话保留在 Docker 命名卷 `tg-browser-profile`，请限制卷和 .env 的访问权限。更新服务时保持项目名和卷不变，替换配套文件后重新创建容器，不要添加删除卷的参数。

本扩展只适用于专用 NAS 浏览器，不要安装在日常浏览器。远程桌面能操作整个浏览器。服务使用固定版本的 [LinuxServer Chromium](https://docs.linuxserver.io/images/docker-chromium/) 和浏览器自己的独立用户目录。扩展只向同机 Docker 网关 `cloudsaver.internal:8008` 连接，不在容器外提供调试端口。请仅在可信的单机 Docker 网络部署，不要共享配置卷或挂载宿主机目录及 Docker 套接字。请遵守 [Telegram 使用条款](https://telegram.org/tos) 和相应频道限制。
