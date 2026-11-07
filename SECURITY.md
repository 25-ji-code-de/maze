# 安全政策 (Security Policy)

## 🔒 支持的版本

我们为以下版本提供安全更新：

| 版本 | 支持状态 |
| --- | --- |
| 最新代码（main 分支） | ✅ 支持 |
| 旧版本 | ❌ 不支持 |

## 🐛 报告漏洞

如果你发现了安全漏洞，**请不要公开披露**。我们非常重视安全问题，并会尽快处理。

### 报告方式

**推荐方式：GitHub Security Advisories**

1. 访问项目的 Security 标签
2. 点击 "Report a vulnerability"
3. 填写漏洞详情
4. 提交报告

**备用方式：私密 Issue**

如果无法使用 Security Advisories，可以：
1. 创建一个 Issue
2. 标题使用 `[SECURITY]` 前缀
3. 在描述中说明这是安全问题
4. 我们会尽快将其转为私密讨论

### 报告内容

请在报告中包含以下信息：

- **漏洞类型**：凭据泄露、注入、权限问题等
- **影响范围**：哪些组件受影响（JS 层 / 原生层 / 协议处理 / 本地存储）
- **复现步骤**：详细的步骤说明
- **影响评估**：可能造成的危害
- **修复建议**：如果有的话
- **环境信息**：Android 版本、build 类型（Expo Go / development build）

### 示例报告

```markdown
## 漏洞类型
本地通知内容泄露

## 影响范围
中继模式下，原生前台服务发出的通知在锁屏上明文显示消息正文

## 复现步骤
1. 连接中继并订阅房间
2. 锁屏，让另一台设备发送消息
3. 锁屏界面直接可见消息正文

## 影响评估
旁观察者无需解锁即可读取聊天内容

## 修复建议
通知按 Android visibility 分级，敏感内容仅在解锁后显示
```

## ⏱️ 响应时间

- **初步响应**：48 小时内
- **漏洞确认**：7 天内
- **修复发布**：根据严重程度，14-30 天内

## 🎖️ 致谢

我们会在修复发布后公开致谢报告者（除非你要求匿名）。

感谢以下安全研究人员的贡献：
- （待添加）

## 🔐 安全设计说明

Maze 处理敏感数据的方式，供审计与报告时参考：

- **凭据存储**：SEKAI Pass token 由原生层（`SekaiPass.kt`）独占持有，落在应用私有目录，
  不进日志、不回显全文；refresh token 每次刷新轮换（见 [docs/PROTOCOL.md](docs/PROTOCOL.md)）
- **设备凭据**：连接自建中继用的 `deviceId:token` 存于本地 SQLite（应用私有目录），
  注意 `nightcordapp://setup` 深链会把凭据带进 URL，只适合本机/局域网
- **富文本渲染**：SEKAI v2 消息经自家分词器 + RN 组件渲染，不经过 `dangerouslySetInnerHTML`
  一类求值路径；如发现渲染层注入请立即报告

## 🛡️ 现有措施

- ✅ token 不出应用私有目录、不写日志
- ✅ SEKAI Pass 走 PKCE + 包名深链回调（uk.nightcord.mobile://oauth/callback），无第三方服务器参与
- ✅ 上游连接使用 WSS / HTTPS
- ✅ 中继设备鉴权（deviceId:token）
- ✅ 依赖锁定（package-lock.json）

## 📚 相关资源

- [OWASP Mobile Application Security](https://mas.owasp.org/)
- [Android 安全最佳实践](https://developer.android.com/topic/security/best-practices)

## 📧 联系方式

如有其他安全相关问题，可以通过以下方式联系：

- GitHub Issues（非敏感问题）
- Security Advisories（敏感问题）

---

感谢你帮助我们保持项目的安全！

<div align="center">

**安全是我们的首要任务**

Made with 💜 by the [25-ji-code-de](https://github.com/25-ji-code-de) team

</div>
