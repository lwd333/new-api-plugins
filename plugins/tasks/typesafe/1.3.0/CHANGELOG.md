---
changelogVersion: 1
plugin: "typesafe"
version: "1.3.0"
locale: "en"
translations:
  zh-CN: "CHANGELOG.zh-CN.md"
---
# Changelog

## [1.3.0]

### Added

- Native channel testing and automatic recovery for TypeSafe channels. New API's channel test and passive recovery now send a small health question through the plugin, so a successful probe can recover the channel and upstream errors such as 401 or 429 leave it disabled. The health-check route is `POST /v1/chat/completions`, which returns the upstream answers as the assistant message.
- Support for Cloudflare Workers AI and other System One-compatible gateways on TypeSafe channels. Choose the upstream style in the plugin's channel options (`auto` recognizes Cloudflare addresses and otherwise uses the System One path), and set a custom endpoint path or path prefix when the gateway needs one.

### Changed

- A custom endpoint path or path prefix now also applies to `/v1/systemone` task requests.

### Migration

- Upgrade New API to a version with plugin relay routes to use native channel testing and automatic recovery. Older versions keep handling `/v1/systemone` task requests but report these channels' tests as unsupported.
