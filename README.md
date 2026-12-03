# Agent Chat Dots

自托管的智能体聊天与协作 Web 客户端。接入 Multica 后可以使用单聊、协作群、任务和附件。可选接入 Orca 的原生会话和 Bot。也可以选择 Paperclip 作为事项管理后端。

[GitHub 仓库](https://github.com/crowluya/agent-chat-dots) · [版本发布与源码下载](https://github.com/crowluya/agent-chat-dots/releases)

## 快速开始

安装 Git 和 Node.js 24 LTS。以下命令适用于 Windows、Linux 和 macOS。

```sh
git clone https://github.com/crowluya/agent-chat-dots.git
cd agent-chat-dots
npm ci
npm run build
npm start
```

打开 `http://127.0.0.1:4481`。默认 Multica 上游为 `http://localhost:8080`。上游在其他地址时，复制 `.env.example` 为 `.env` 并修改 `MULTICA_UPSTREAM_URL`，再运行 `node --env-file=.env server/index.mjs`。使用自己的普通用户 PAT 或上游支持的邮箱验证码登录。浏览器使用 HttpOnly 会话 Cookie，应用在服务端加密保存上游凭据。重启后可恢复有效期内的登录。

## 托管与兼容性

- 三平台安装、重启、健康检查、备份与回滚见 [部署指南](docs/deployment.md)。默认只监听本机。
- Multica 已验证的后端版本见 [backend-lock.json](backend-lock.json)。其他版本显示兼容性提示，各功能根据上游接口实际结果处理。
- Paperclip 接入范围是事项管理。选择方式见 [环境变量示例](.env.example)。
- Orca 本机配对、电脑文件访问和部分运行时用量取决于主机和对应授权。功能范围见部署指南。
- 开发、测试和原型构建见 [贡献指南](CONTRIBUTING.md)。

## 许可证

Agent Chat Dots 代码采用 [MIT 许可证](LICENSE)。随项目分发的第三方素材和组件适用各自的许可证，详见 `public/licenses/`、`public/orca-mascots/LICENSE.txt` 和 `public/provider-icons/NOTICE.md`。

## Orca 单聊和 Bot 群聊

在运行 Orca 的同一台 Mac 上，以 Orca 所在的系统账号运行 Agent Chat Dots。设置 `APP_ORCA_CONFIG` 指向该服务账号拥有、权限为 `0600` 的 JSON 文件。文件格式如下，ID 可从 Multica 用户与工作区数据、`orca project list --environment local --json` 获取。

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

每条授权允许该用户在指定 Multica 工作区使用列出的 Orca 项目及其本机工作区。服务从 Orca 的默认运行时元数据发现 Unix 套接字。自定义数据目录可通过可选的 `metadataFile` 指定对应文件的绝对路径。凭据由服务端从本机读取，应用数据目录需保留 `orca-chats.sqlite` 以恢复从网页新建的会话。

已核对 macOS Orca 1.4.282、运行时协议 3。配置 `pairingFile` 后，单聊和 Bot 群聊使用 Orca 原生订阅增量更新。已授权的 Bot 可以加入群聊并通过 `@` 指定回复。群聊管理可调整群名、成员顺序和默认回复方式。Bot 接力和停止由 Orca 执行。从网页新建的 Orca 群会自动关联到创建者的授权记录。通过 `groupIds` 可以加入已有群，群的本机成员须全部在 `botIds` 内。可选的 `manageBotIds` 必须是 `botIds` 的子集，允许在对应 Bot 的私聊修改头像、名称、默认模型和推理强度、启用状态及本机 `SOUL.md`。

为指定用户和工作区配置 `createBots: true` 后，可在网页的「新建 Orca 会话」里创建 Orca 原生 Bot。角色模板预填可编辑的目标与工作设定，写入 Bot 的 `SOUL.md`。原生 Bot 会启动首次问候。网页将新 Bot 的访问和设置权限记录在同一用户及工作区的授权中。设定补全使用已有的 DeepSeek 补全配置，点击时只提交表单里的目标和设定。

配对文件由服务账号拥有并设为 `0600`，只写入一个 Orca **runtime** 配对链接。配对链接包含凭据，服务端通过同一 Orca 运行时的 E2EE v2 通道使用它。地址使用 `127.0.0.1` 或 `::1`。运行时可通过 Orca 官方 `orca serve --bind 127.0.0.1 --pairing-address 127.0.0.1 --refuse-public --json` 固定在本机。桌面 Orca 的首次网络配对可能扩大监听范围。依赖 Mac 上 `/Applications/Orca.app` 自带的 E2EE v2 组件，更新 Orca 后需重新核对配对协议。代理须为 `/app/orca/*/events` 关闭响应缓冲。没有 `pairingFile` 时可继续使用 Unix 套接字的单聊和历史同步。
