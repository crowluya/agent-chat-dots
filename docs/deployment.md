# Agent Chat Dots 部署指南

## 原生托管

使用 Node.js 24 LTS。三平台都运行同一个 Node 网关。请用负责运行上游集成的普通系统账号登录，选定一个保留的发布目录并执行：

```sh
npm ci
npm run build
npm run service -- install
npm run service -- status
```

安装时会显示 `service.env` 的路径。编辑其中的 `MULTICA_UPSTREAM_URL` 或 Paperclip 配置后，运行 `npm run service -- restart`。也可以先复制 `.env.example` 为自己的私有配置文件，填好绝对路径 `APP_DATA_DIR`，再通过 `npm run service -- install "<配置文件路径>"` 安装。安装器保留已有配置。服务管理器使用安装时的 Node 可执行文件和代码目录，升级或移动这两个位置后要从目标发布目录重新安装。

| 平台 | 托管方式 | 启动和故障恢复 | 日志 |
| --- | --- | --- | --- |
| Windows | 当前用户的任务计划程序 `Agent Chat Sol (<用户 SID>)` | 登录时启动。任务启用时每分钟触发一次，已有实例继续运行。 | `%LOCALAPPDATA%\Agent Chat Sol\logs\gateway.log` |
| Linux | `systemd --user` 的 `agent-chat-sol.service` | 用户服务管理器启动时加载，异常退出后自动重启。系统管理员可按需为专用账号启用 linger。 | `journalctl --user -u agent-chat-sol.service -n 100` |
| macOS | 当前登录用户的 LaunchAgent `io.agentchatsol.gateway` | 图形会话登录时启动，进程退出后自动拉起。 | `~/Library/Application Support/Agent Chat Sol/logs/` |

三个平台统一用 `npm run service -- start`、`stop`、`restart`、`status` 和 `uninstall`。卸载会解除托管，保留配置、数据库和日志。Windows 与 macOS 默认依赖用户登录。Linux 需要启用 systemd 的发行版和可用的用户服务管理器。沿用已有端口前，先停止原来的 Agent Chat Sol 实例。

Windows 上的 `stop` 会停用计划任务和定时恢复。`start` 或 `restart` 会重新启用。旧版已安装的用户可用原配置重新执行 `install`，更新计划任务定义。

macOS 建议把 Node 和发布目录放在本机用户目录，例如 `~/Applications/agent-chat-sol/`。如果从外置卷运行时终端能启动而 LaunchAgent 一直未就绪，先用本机目录重新安装并检查日志。

也可以用 Node 以前台模式直接运行：

```sh
node --env-file=.env server/index.mjs
```

## 配置和健康检查

- 监听默认是 `127.0.0.1:4481`。安装后检查 `http://127.0.0.1:4481/healthz` 和 `http://127.0.0.1:4481/readyz`。这两个地址返回简短的 JSON。前者检查进程是否响应，后者还检查生产入口文件。上游通断和账号权限用一次登录和实际读取验证。
- TLS 请交给 Tailscale Serve 或反向代理。启用 `APP_SECURE_COOKIES=true`，需要固定入口时设置 `APP_HTTPS_ORIGIN`。代理保留外部 Host、维持同源、支持 WebSocket Upgrade，并关闭 SSE 的缓存和响应缓冲，包括 `/app/events` 和 `/app/orca/*/events`。配置改动后重新做一次登录和流式回复验收。
- 原生安装创建独立的数据目录。macOS 使用 `~/Library/Application Support/Agent Chat Sol/data`，Linux 使用 `${XDG_DATA_HOME}/agent-chat-sol/data`（默认 `~/.local/share/agent-chat-sol/data`），Windows 使用 `%LOCALAPPDATA%\Agent Chat Sol\data`。从源码直接启动时，macOS 和 Linux 沿用 `.local/app`。Windows 默认使用与原生安装相同的账号数据目录。
- 数据目录由单个网关进程使用。配置、密钥、SQLite、会话和备份都应位于账号自己的私有存储。POSIX 目录和文件权限分别使用 `0700` 和 `0600`。Windows 使用 NTFS ACL，默认账号目录继承用户配置文件的 ACL。自定义数据目录和备份目录需要限制其他普通用户的读写。
- 核心网页和网关独立启动。Windows、Linux 和 macOS 均可连接同机 Orca。电脑文件直读依赖主机权限与 Python，Windows 运行网关时这条本机直读路径关闭。运行时额度和本机 CLI 集成按对应能力与授权提供。上游的独立部署由各自项目负责。

## Orca

1. 在运行 Dots 的账号下启动 Orca。按 [README 的示例](../README.md#orca-单聊和-bot-群聊) 准备授权文件。自定义安装目录时，`metadataFile` 指向实际的 `orca-runtime.json`，不要复制其中的临时凭据。
2. 如需 Bot 或原生流式更新，在配置中填入 `pairingFile` 的绝对路径。文件内只保存同一运行时的 runtime 配对链接，地址使用本机回环地址。不要提交到 Git，也不要写入日志。
3. **Windows** 使用 NTFS 上的私有目录。授权、配对、运行时元数据以及 `APP_DATA_DIR` 内的 Orca 数据库只允许当前服务用户、SYSTEM 和本机 Administrators 访问。文件所有者需为服务用户或 Administrators。可在文件属性的「安全 → 高级」中核对继承权限。使用默认的 `npm ci` 安装，包括用于读取 ACL 的 `koffi`。缺少该组件时无法启用 Windows Orca。
4. **Linux 和 macOS** 让文件归服务用户所有，文件权限设为 `0600`，私有目录设为 `0700`。Linux 服务若设置了不同的 `XDG_CONFIG_HOME`，请显式指定元数据路径。
5. 设置 `APP_ORCA_CONFIG` 并重启 Dots。在授权工作区打开「新建 Orca 会话」，选择项目并发送测试消息，再测试 Bot 私聊和群聊里的 `@名字`。刷新页面，确认历史保留且没有重复回复。

配对客户端由 [stablyai/orca v1.4.282](https://github.com/stablyai/orca/tree/v1.4.282) 的 Node 模块生成，保留上游 MIT 许可。维护者可运行 `node scripts/vendor-orca.mjs <干净的上游源码目录>` 重建。普通安装无需下载上游源码。

## 备份、升级与回滚

1. 停止所有使用这份数据的网关进程。用 `npm run backup-data -- "<当前数据目录>" "<新的快照目录>"` 复制整个数据目录。目标目录需位于已有的私有目录内，且尚不存在。会话数据和配套的 `.key` 必须一起保留。
2. 把配置文件单独备份。如果改过 `APP_GROUP_STORE`、`APP_SESSION_STORE`、`APP_CONVERSATION_STORE` 或 Orca 配对配置，另行备份其实际指向的文件和配套密钥。建议把备份加密并限制访问。
3. 新版本在另一个目录执行 `npm ci`、`npm run build` 和 `npm run smoke`。从该目录用原配置执行 `npm run service -- install "<原配置文件路径>"`，检查健康接口、登录和常用会话。
4. 回滚时先停服务。在受保护的位置用同一复制命令把快照恢复到一个新的目录，更新 `APP_DATA_DIR` 及需要恢复的自定义覆盖路径，然后从上一个版本的发布目录重新安装并验收。旧版可能无法读取升级后写入的数据，所以保留升级前快照和版本目录。

## 公开发布前

`npm run build` 从应用源代码和 `public/` 生成生产文件。原型工具写入 `output/prototype/site/`。用 `git archive --format=zip --output=agent-chat-sol-source.zip HEAD` 从选定提交生成源码包，导出规则会排除内部验证产物和历史设计资料。公开之前仍要检查导出的源码和当前仓库历史，确认许可证、第三方素材的再分发权和隔离后的敏感信息，并完成针对 Windows、Linux 和 macOS 原生服务管理器的验收。
