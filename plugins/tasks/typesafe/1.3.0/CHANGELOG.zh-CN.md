---
changelogVersion: 1
plugin: "typesafe"
version: "1.3.0"
locale: "zh-CN"
---
# 更新日志

## [1.3.0]

### 新增

- TypeSafe 渠道支持原生渠道测试和自动恢复。New API 的渠道测试和被动恢复现在会通过插件发送一个简单的健康问题：探测成功可以恢复渠道，401、429 等上游错误会让渠道保持禁用。健康检查接口是 `POST /v1/chat/completions`，它会把上游的答案作为助手消息内容返回。
- TypeSafe 渠道可以使用 Cloudflare Workers AI 和其他兼容 System One 的网关。在渠道的插件选项中选择上游风格（`auto` 会识别 Cloudflare 地址，其余地址使用 System One 路径），网关需要特殊路径时再设置自定义接口路径或路径前缀。

### 变更

- 自定义接口路径和路径前缀现在也会用于 `/v1/systemone` 任务请求。

### 迁移

- 需要原生渠道测试和自动恢复时，请把 New API 升级到包含插件转发路由的版本。旧版本仍可处理 `/v1/systemone` 任务请求，但会把这些渠道的测试视为不支持。
