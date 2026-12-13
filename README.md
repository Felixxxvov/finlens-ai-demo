# FinLens AI

FinLens AI 是同花顺笔试题目 02 的循证选股工作台。T09-02 在共享契约 v1 上接通 T04 数据筛选、T05 意图和策略服务及 T06 工作台。

## T09-05 受控演示版

[评审入口](https://finlens-ai-demo.netlify.app/workbench)

**合成演示数据，不代表实际证券行情。** 汽车样本的五家公司、证券格式标识和全部金融数值由项目自主构造。请勿输入个人敏感信息。DeepSeek 负责理解意图、澄清及提出条件。用户编辑并确认后，程序计算五项指标，按相同快照执行筛选和 What-if，对入选、排除及待验证逐项给出证据。该模式用于展示产品和工程流程。正式真实数据交付仍为 NO-GO，P0-01 保持 OPEN。

### 准入与操作

评审开放至 **北京时间 2027 年 1 月 13 日 23:59:59**（UTC `2027-01-13T15:59:59Z`）。打开评审入口，输入单独发放的评审访问码，无需登录 Netlify。签名会话最长 30 分钟，且不超过全局截止时间。

可用「帮我筛选经营改善、估值合理、走势相对稳定的汽车行业公司。」发起真实模型澄清。AI 服务未配置或调用出错时可继续手动编辑条件。桌面工作台并排显示筛选条件与结果，样本与快照在下方通栏展示。保存摘要后，在同标签页打开「我的策略」并点击「继续编辑」。恢复仅载入草稿，重新执行需显式确认。标签页或会话结束后，保存摘要失效。

### Netlify 部署参数

使用 Node.js 24.16.0、npm 11.13.0 和项目锁文件。Netlify 配置显式启用 OpenNext，构建 `next build --webpack` 并扫描客户端产物。部署时使用独立的净源码目录。生产评审浏览器直接打开页面并由应用访问码准入。变量通过平台环境注入，秘密仅在服务端运行时提供。生产构建会生成部署标识，公开源码保留构建前的占位文件。

| 变量 | 用途 |
| --- | --- |
| `FINLENS_MODE` | `demo` |
| `FINLENS_ORIGIN` | 实际对外 HTTPS origin，末尾无 `/` |
| `FINLENS_SESSION_SECRET` | 独立随机服务端签名密钥，至少 32 字符 |
| `FINLENS_DEMO_ACCESS_CODE` | 独立随机访问码，32–128 个 base64url 字符 |
| `FINLENS_DEMO_EXPIRES_AT` | 显式 UTC 截止，ISO 8601 `Z` 格式 |
| `FINLENS_DEMO_SWEEP_SECRET` | 独立随机调度签名密钥，至少 32 字符 |
| `DEEPSEEK_API_KEY` | 真实意图和澄清所需的服务端密钥，缺失时启用手工路径 |
| `DEEPSEEK_MODEL` | 可选，默认 `deepseek-flash` |
| `FINLENS_DEMO_LOOPBACK` | 本机显式验收可设 `1`，发布不设置 |

Demo 工作台使用独立 deploy-scoped Blobs，采用强读与单键 CAS。它保存运行所需的短期会话状态、确认与发布引用。全局或会话到期即拒绝访问。已发布部署由调度函数循环扫描各分片并用匹配 ETag 的条件写清除过期正文。提供方备份与历史对象版本的物理销毁未经验证。访问码准入受限额约束，每会话最多 24 次意图请求和 160 次其余业务请求，另有现有模型的每分钟配额。无真实金融接口配置依赖。

### 本机生产复跑

```bash
npm ci
npm run build -- --webpack
node node_modules/@playwright/test/cli.js test -c tests/integration/demo.playwright.config.ts
```

本机验收默认使用合成快照和无模型凭据分支。真实模型复跑时，先向测试进程注入服务端 `DEEPSEEK_API_KEY`，再设置 `FINLENS_T09_LIVE=1` 运行同一 Playwright 命令。需要 Chrome，或以 `FINLENS_UI_BROWSER` 选择可用的 Chrome 系浏览器。

最终演示对应 Netlify 生产部署 `6b1e5c732d54be88c6444e03`。见 [AI 使用说明](AI_USAGE.md) 和 [测试说明](TESTING.md)。
