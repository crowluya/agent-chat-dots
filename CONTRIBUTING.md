# 贡献指南

使用 Node.js 24 LTS。在项目目录运行 `npm ci`。需要自定义上游时，从 `.env.example` 创建私有环境文件。开发网关可通过 `node --env-file=.env server/index.mjs --dev` 启动。

提交变更前执行：

```sh
npm test
npm run build
npm run smoke
```

Windows 可先执行 `npm run test:core`。完整测试还覆盖依赖 Unix 文件权限、本机工具和套接字的集成。发布验证见 [部署指南](docs/deployment.md)。

`npm run build:prototype` 生成离线演示。持有授权原型参考图时可执行 `npm run build:review`。两者都写入 `output/prototype/site/`。提交用合成数据复现问题，保持真实会话、邮箱、配对链接、后端地址和原始诊断日志在本地。
