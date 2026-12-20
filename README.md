# Agent Chat Dots

Agent Chat Dots 是 Agent Chat Sol 的公开源码版本，可在自己的电脑或服务器上运行。接入 Multica 后可以使用单聊、协作群、任务和附件。可选接入 Orca 的原生会话和 Bot，也可使用 Paperclip 管理事项。

[GitHub 仓库](https://github.com/crowluya/agent-chat-dots) · [v0.2.1 源码下载](https://github.com/crowluya/agent-chat-dots/releases/tag/v0.2.1) · [变更日志](CHANGELOG.md)

[Tailscale 部署](#通过-tailscale-部署) · [仅本机使用](#仅本机使用) · [功能截图](#功能截图) · [版本与升级](#版本与升级)

## 通过 Tailscale 部署

在 Windows、Linux 或 macOS 主机上运行 Dots，用 Tailscale Serve 提供仅限 Tailnet 的 HTTPS 入口。访问端也要接入同一个 Tailnet，并通过其访问规则获准访问对应主机和端口。[Tailscale Serve 官方说明](https://tailscale.com/docs/features/tailscale-serve)

### 下载并构建

在主机上安装 Git、Node.js 24 LTS 和 Tailscale，登录 Tailscale 后执行以下命令。

```sh
git clone https://github.com/crowluya/agent-chat-dots.git
cd agent-chat-dots
npm ci
npm run build
```

### 配置并启动 Dots

复制 `.env.example` 为 `.env`。Windows PowerShell 用 `Copy-Item .env.example .env`，Linux 或 macOS 用 `cp .env.example .env`。将以下项目改为你的配置。

```dotenv
APP_MANAGEMENT_BACKEND=multica
MULTICA_UPSTREAM_URL=http://127.0.0.1:8080
APP_HOST=127.0.0.1
PORT=4482
APP_SECURE_COOKIES=true
APP_HTTPS_ORIGIN=https://your-device.your-tailnet.ts.net:8446
```

`MULTICA_UPSTREAM_URL` 是 Dots 主机能访问的 Multica 地址。如果 Multica 在另一台设备上，填那台设备提供的后端地址。`APP_HTTPS_ORIGIN` 使用本机的 Tailscale 域名和下面选定的 HTTPS 端口。域名可在 `tailscale status --json` 的 `Self.DNSName` 中查到，填写时去掉域名末尾的点。

```sh
node --env-file=.env server/index.mjs
```

在主机上打开 `http://127.0.0.1:4482/readyz`。返回 `{"status":"ok"}` 后，保留运行中的终端，再开一个终端设置 HTTPS 入口。长期运行可按[部署指南](docs/deployment.md)交给系统托管。

### 开启 HTTPS 并从其他设备访问

先用 `tailscale serve status` 检查现有入口，选择空闲的 HTTPS 端口。示例用 `8446` 转发到 Dots 本机端口 `4482`。如果换了端口，记得同步调整 `.env` 中的配置。

```sh
tailscale serve --bg --https=8446 http://127.0.0.1:4482
tailscale serve status
```

首次使用时，按 Tailscale 提示为 Tailnet 启用 HTTPS，再执行命令。从手机或另一台电脑打开命令输出的 HTTPS 地址，用你的 Multica 用户令牌或上游支持的邮箱验证码登录。打开「运行时」和「智能体」核对列表是否正常。

Sol 和 Dots 同机时，给两套服务分配不同的本机端口、Serve 入口和 `APP_DATA_DIR`。停用示例中的 Dots 入口可运行 `tailscale serve --https=8446 off`。[Serve 命令参考](https://tailscale.com/docs/reference/tailscale-cli/serve)

## 仅本机使用

完成[下载和构建](#下载并构建)后执行 `npm start`，打开 `http://127.0.0.1:4481`。默认 Multica 上游是 `http://localhost:8080`。如需使用其他上游，复制 `.env.example` 为 `.env`，修改 `MULTICA_UPSTREAM_URL` 后执行 `node --env-file=.env server/index.mjs`。使用自己的普通用户令牌或上游支持的邮箱验证码登录。

## 功能截图

界面截图使用 Agent Chat Dots 的本地演示工作区。运行时、智能体、聊天记录、接力状态、用量额度和补全建议均为测试数据。

### 群聊

在同一个群里安排多位智能体协作。用 `@` 指定回复成员，点击右上角「群信息」查看队长和成员。

#### 桌面端和手机端

**桌面端**可以同时查看会话列表、消息和群成员。

![演示群聊的桌面布局，会话列表在左，消息和输入框在中间，群成员在右](docs/images/group-chat.png)

**手机端**点击「我 → 设置 → 外观主题」切换样式。下图从左到右为微信、QQ 和 WhatsApp 深色模式。主题和深浅色可分别选择。

<p>
  <img src="docs/images/group-chat-mobile.png" width="31%" alt="微信风格群聊">
  <img src="docs/images/qq.png" width="31%" alt="QQ 风格群聊">
  <img src="docs/images/whatsapp.png" width="31%" alt="WhatsApp 风格深色群聊">
</p>

### 群内引用和切换模型

在[已配置 Orca 的混合群](#在-multica-协作群中使用-orca-bot)中，点击 Bot 回复下方的「引用」。有管理权限时，点击引用卡片的模型名，选好模型和推理强度，再点「保存并应用到本群」。新设置会更新 Bot 默认值，当前群的下次回复也会使用它，其他已有会话保持原配置。

<p>
  <img src="docs/images/group-quote.png" width="38%" alt="引用卡片内查看 Bot 和模型">
  <img src="docs/images/group-model.png" width="38%" alt="在本群应用模型与推理强度">
</p>

### 按目标推进工作

在混合群里选中支持目标模式的 Codex Bot，点「按目标推进工作」，写清交付物和验收条件后发送。例如「检查登录页在桌面和手机上的布局，列出每个问题的复现步骤」。展开输入框上方的目标栏可以查看进度、暂停、编辑或清除该成员的目标。

![混合群内的 Codex Bot 目标与控制按钮](docs/images/group-goal.png)

### 运行时

在「运行时」按电脑展开或收起分组，查看 Codex、Claude Code、Devin 等运行时的在线状态、设备信息、关联智能体和 Token 用量。

![运行时列表与 Codex 运行时详情](docs/images/runtimes.png)

### 智能体

在「智能体 → Multica」查看每个成员的状态、职责和关联项目。

![演示工作区的智能体列表](docs/images/agents.png)

在「智能体 → Orca」选择有管理权限的 Bot，可修改名称、默认模型、计划、事项及用途。

![Orca Bot 基本设置和计划](docs/images/orca-bot.png)

### 私聊

打开一个智能体的会话即可发送消息、查看历史、预览附件。示例展示与 Mira 核对移动端体验，以及以 Markdown 列表返回的检查项。

![与 Mira 私聊并查看检查结果](docs/images/direct-chat.png)

### 群聊接力

智能体可以在回复中 `@` 另一位群成员继续处理。示例中 Mira 把检查交给代码审阅员，用户可以在转交状态旁点击「停止」。

![代码审阅员正在接力，消息下方可停止接力](docs/images/group-handoff.png)

### 用量统计与额度

在「统计 → 额度 / 重置」查看服务商返回的额度窗口、剩余余额或重置时间。页面能展示哪些字段取决于服务商和账户配置。

![服务商额度窗口、余额和重置时间示例](docs/images/provider-quota.png)

在「统计 → Token 用量」查看用量趋势，支持按小时、按日或按周查看，也可导出 CSV。

![近 30 天的 Token 用量趋势](docs/images/token-usage.png)

### 其他功能

工作台可查看项目、事项和自动化。私聊中的事项结果默认折叠，摘要卡显示状态和附件。群聊保留群自动化结果，不再自动推送普通事项结果。运行时文件面板可浏览目录和预览文件。外观支持深色模式和跟随系统。

### 多语言界面

支持简体中文和 English。在登录页或「账户与工作区」的语言下拉框中切换。当前浏览器会记住所选语言。

![同一设置窗口的简体中文与英文界面对照](docs/images/language-settings.png)

### 配置 DeepSeek 自动补全

在 Dots 主机的 `.env` 中填写下图的三项配置。如果用系统服务托管，则修改安装时使用的配置文件。将 `DEEPSEEK_API_KEY` 设为你的 DeepSeek API Key，并用下列字段限定可使用补全的 Multica 用户和工作区。

![服务端 DeepSeek 自动补全配置示意，全部为占位值](docs/images/deepseek-config.png)

- `APP_QUOTA_USER_ID` 填 Multica 的用户 UUID。运行 `multica workspace member list --output json`，按该用户的邮箱找到 `user_id`。
- `APP_QUOTA_WORKSPACE_IDS` 填工作区 UUID，可用英文逗号分隔多个。运行 `multica workspace get --output json`，读取工作区的 `id`。

保存配置后重启 Dots。用对应用户登录并打开已配置的工作区，在聊天输入框启用「AI 自动补全」。建议根据草稿和当前会话的近期消息生成。灰色建议出现后，电脑按 `Tab` 或手机输入全角 `！` 即可填入草稿，确认后再发送。

![输入框中的灰色补全建议及接受提示](docs/images/ai-autocomplete.png)

## 版本与升级

[主分支](https://github.com/crowluya/agent-chat-dots/tree/main)提供最新公开源码、文档和截图。[v0.2.1](https://github.com/crowluya/agent-chat-dots/releases/tag/v0.2.1) 提供本次发布的 ZIP 和 tar.gz 源码包。[历史版本](https://github.com/crowluya/agent-chat-dots/releases) 仍可下载。GitHub 上的新提交需要在你的主机上拉取、构建并重新启动服务才会生效。

从 Git 主分支以前台方式运行时，先停止旧进程。要保留会话和配置，按[备份步骤](docs/deployment.md#备份升级与回滚)保存原来的应用数据和配置，然后在代码目录更新。

```sh
git pull --ff-only
npm ci
npm run build
```

再用原来的配置启动。若已通过系统服务托管，请按[部署指南](docs/deployment.md#备份升级与回滚)从新版本目录安装并验收。在默认配置下，`http://127.0.0.1:4481/readyz` 应返回 `{"status":"ok"}`，随后打开网页验证登录和聊天。

如需回滚，先停止新版，用升级前的备份恢复到独立数据目录，再用旧代码、旧配置启动。

如果要同时运行原来的 Sol 和 Dots，为两个实例分别分配监听端口（`PORT`）和独立的数据目录（`APP_DATA_DIR`），并使用独立的服务配置。原生托管脚本沿用旧版的服务标识，一套注册对应一个实例。

## 托管与兼容性

- 三平台安装、重启、健康检查、备份与回滚见 [部署指南](docs/deployment.md)。默认只监听本机。
- Multica 已验证的后端版本见 [backend-lock.json](backend-lock.json)。其他版本显示兼容性提示，各功能根据上游接口实际结果处理。
- Paperclip 接入范围是事项管理。选择方式见 [环境变量示例](.env.example)。
- Orca 本机配对、电脑文件访问和部分运行时用量取决于主机和对应授权。功能范围见部署指南。
- 开发、测试和原型构建见 [贡献指南](CONTRIBUTING.md)。

## 许可证

Agent Chat Dots 代码采用 [MIT 许可证](LICENSE)。随项目分发的第三方素材和组件适用各自的许可证，详见 `public/licenses/`、`public/orca-mascots/LICENSE.txt` 和 `public/provider-icons/NOTICE.md`。

## Orca 单聊和 Bot 群聊

在 Windows、Linux 或 macOS 上，使用同一个系统账号运行 Orca 与 Dots。先启动本机 Orca，再将 `APP_ORCA_CONFIG` 指向下面的授权 JSON，重启 Dots。用户和工作区 ID 来自 Multica，项目 ID 可用 `orca project list --environment local --json` 查询。若 Linux 安装的命令名为 `orca-ide`，请用该名称替换 `orca`。

| 系统 | 默认运行时文件 | 连接方式 |
| --- | --- | --- |
| Windows | `%APPDATA%\Orca\orca-runtime.json` | 本机命名管道 |
| Linux | `$XDG_CONFIG_HOME/orca/orca-runtime.json`，默认 `~/.config/orca/orca-runtime.json` | Unix 套接字 |
| macOS | `~/Library/Application Support/Orca/orca-runtime.json` | Unix 套接字 |

授权文件、配对文件和数据目录需要限制访问，具体步骤见[部署指南](docs/deployment.md#orca)。以下是示例，Windows 路径在 JSON 中可写成 `C:/Users/NAME/.config/dots/orca-pair.txt`。

```json
{
  "pairingFile": "/private/path/orca-runtime-pairing.txt",
  "grants": [{
    "userId": "11111111-1111-4111-8111-111111111111",
    "workspaceId": "22222222-2222-4222-8222-222222222222",
    "projectIds": ["repo:ORCA_REPO_ID"],
    "botIds": ["ORCA_BOT_ID_1", "ORCA_BOT_ID_2"],
    "manageBotIds": ["ORCA_BOT_ID_1"],
    "createBots": false,
    "groupIds": ["EXISTING_ORCA_GROUP_ID"]
  }]
}
```

每条授权允许该用户在指定 Multica 工作区使用列出的 Orca 项目及其本机工作区。自定义数据目录可通过可选的 `metadataFile` 指定对应文件的绝对路径。凭据由服务端从本机读取，应用数据目录需保留 `orca-chats.sqlite` 以恢复从网页新建的会话。

已核对 macOS Orca 1.4.284 及 Windows、Linux Orca 1.4.315。配置 `pairingFile` 后，单聊和 Bot 群聊使用 Orca 原生订阅增量更新。已授权的 Bot 可以加入群聊并通过 `@` 指定回复。群聊管理可调整群名、成员顺序和默认回复方式。Bot 接力和停止由 Orca 执行。从网页新建的 Orca 群会自动关联到创建者的授权记录。通过 `groupIds` 可以加入已有群，群的本机成员须全部在 `botIds` 内。可选的 `manageBotIds` 必须是 `botIds` 的子集，允许在对应 Bot 的私聊修改头像、名称、默认模型和推理强度、启用状态及本机 `SOUL.md`。

为指定用户和工作区配置 `createBots: true` 后，可在网页的「新建 Orca 会话」里创建 Orca 原生 Bot。角色模板预填可编辑的目标与工作设定，写入 Bot 的 `SOUL.md`。原生 Bot 会启动首次问候。网页将新 Bot 的访问和设置权限记录在同一用户及工作区的授权中。设定补全使用已有的 DeepSeek 补全配置，点击时只提交表单里的目标和设定。

配对文件中只写入一个 Orca **runtime** 配对链接。配对链接包含凭据，服务端通过同一 Orca 运行时的 E2EE v2 通道使用它。地址使用 `127.0.0.1` 或 `::1`。运行时可通过 Orca 官方 `orca serve --bind 127.0.0.1 --pairing-address 127.0.0.1 --refuse-public --json` 固定在本机。桌面 Orca 的首次网络配对可能扩大监听范围。Dots 使用随包提供的 [Orca Node 客户端](server/providers/orca/vendor/LICENSE) 进行配对。代理须为 `/app/orca/*/events` 关闭响应缓冲。未设置 `pairingFile` 时仍可通过本机管道或套接字使用项目单聊和历史同步。

### 在 Multica 协作群中使用 Orca Bot

先完成上面的本机配对和授权。在 Dots 服务的环境配置中开启混合群，保存后重启。下例只对一个现有群开放，请替换成你的群 ID。

```dotenv
AGENT_CHAT_GROUP_ORCA_BOTS=1
AGENT_CHAT_GROUP_ORCA_ALLOWLIST=33333333-3333-4333-8333-333333333333
```

多个 ID 用英文逗号分隔。启用混合群后，留空允许所有符合条件的群使用此功能。进入「群信息 → 成员」添加已授权的 Bot，用 `@` 指定接收者。只有获准管理的 Bot 才能修改设置，`manageBotIds` 应包含在 `botIds` 中。

如需复用 Multica 接力会话，先验证上游支持原生会话恢复，再单独开启 `AGENT_CHAT_REUSE_HANDOFF_SESSION=1`。此项默认关闭，使用混合群无需开启。
