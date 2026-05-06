# DocBang

**面向中文办公文档场景的 AI 划词助手。**

**An open-source AI copilot for web docs.**

DocBang 让你在飞书文档、企微文档、钉钉文档、语雀等网页编辑器里，选中文本后直接调用 AI 进行改写、翻译、总结、续写、润色和问答，不用反复切换窗口。

DocBang helps you select text inside web-based document editors and run AI actions like rewrite, translate, summarize, continue writing, polish, and Q&A without leaving the page.

---

## 中文介绍

### 它是干什么的

DocBang 是一个浏览器扩展，核心目标很简单：

- 在文档里直接用 AI
- 尽量少打断写作流
- 对中文办公场景友好
- 用户自己掌控模型和密钥
- 把隐私放在前面

典型使用场景：

- 写周报、日报、汇报材料
- 改写邮件、公告、通知
- 做会议纪要、提炼要点
- 翻译中英文内容
- 基于一段文本继续写、补充写、换风格写

### 主要特性

- 划词后快速触发 AI 操作
- 内置常用中文写作 Prompt
- 支持流式输出，结果更快出现
- 支持参考文本，模仿指定风格
- 支持本地历史记录，方便复用
- 开源、可自定义、可二次开发

### 隐私保护

这是这个项目最重要的部分之一。

- **不再依赖私有激活服务器**
- **请求直接发送到你自己配置的模型接口**
- **API Key 保存在本地 `chrome.storage.local`，不会同步到云端**
- **非敏感配置保存在 `chrome.storage.sync`，方便多设备同步基础设置**
- **历史记录保存在本地**
- **发送给模型的内容，以你当前操作涉及的选中文本和指令为主**

适合对数据边界、账号控制、企业内部使用更敏感的用户。

### 支持哪些 AI

README 这里刻意写得通用一些，但要讲清楚当前实现边界。

#### 当前版本的接入方式

当前通过扩展后台转发请求，前端请求采用**通用 Chat Completions / OpenAI-compatible** 风格，因此最适合接入以下类型的服务：

- OpenAI
- DeepSeek
- Moonshot / Kimi
- Qwen / 通义系兼容网关
- Ollama / vLLM / One API / New API 等兼容层
- 任何提供 OpenAI-compatible 接口的模型服务

#### Claude / Gemini 怎么接

- 如果你的 Claude 或 Gemini 是通过**兼容网关 / 统一代理层**暴露成 OpenAI-compatible 接口，当前版本可以接
- 如果你要直连 **Anthropic Messages API** 或 **Gemini 原生 API**，当前版本还没有做原生协议适配

也就是说，**它不是“只支持 OpenAI”**，而是当前网络层优先采用了一种最通用、最好接入的兼容协议。

### 为什么更适合中文用户

- 默认交互场景就是中文文档工作流
- 预置操作更贴近日常办公写作
- 飞书、企微、钉钉、语雀这类国内常用文档场景优先考虑
- 文案、结构、上手路径更偏中文用户习惯

### 快速开始

#### 1. 加载扩展

1. 下载或克隆本仓库
2. 打开 Chrome，进入 `chrome://extensions`
3. 开启右上角 Developer mode
4. 点击 `Load unpacked`
5. 选择当前项目目录

#### 2. 配置模型接口

打开扩展弹窗，填写：

- Base URL
- Path
- API Key
- Model
- Temperature

常见示例：

- Base URL: `https://api.openai.com/v1`
- Path: `/chat/completions`
- Model: `gpt-4o-mini`

或：

- Base URL: 你的 DeepSeek / 兼容网关地址
- Path: `/chat/completions`
- Model: 对应模型名

配置完成后：

1. 点击“测试连接”
2. 连接成功后保存配置
3. 回到文档页面开始使用

### 使用方式

1. 先在弹窗里完成模型配置
2. 打开支持的网页文档
3. 选中文字
4. macOS 双击 `Cmd`，Windows 双击 `Ctrl`
5. 选择分类和操作
6. 等待流式结果生成
7. 粘贴回文档

也支持一些内置命令式触发，例如：

- `/续写`
- `/补充`
- `/改写`
- `/润色`
- `/精简`
- `/查错`
- `/翻译`
- `/问`
- `/写`

### 支持的网站场景

当前交互逻辑主要针对以下网页文档环境做了优化：

- 飞书文档 / Lark
- 企微文档 / 腾讯文档
- 钉钉文档
- 语雀
- 其他可编辑、可选中文本的网页

### 项目结构

- `manifest.json` - 扩展清单与权限配置
- `config.js` - 共享 AI 配置默认值与 endpoint 辅助逻辑
- `background.js` - 后台转发模型请求，处理连接测试与流式响应
- `content.js` - 划词、菜单、Prompt、AI 请求、结果处理
- `popup.html` - 扩展弹窗 UI
- `popup.js` - 设置、模型配置、历史记录、参考文本
- `styles.css` - 注入页面的样式

### 开发说明

#### 当前请求格式

DocBang 当前使用通用 Chat Completions 风格请求：

```json
{
  "model": "your-model",
  "messages": [
    { "role": "user", "content": "请改写这段内容" }
  ],
  "temperature": 0.7,
  "max_tokens": 2048,
  "stream": true
}
```

流式响应按常见 SSE `data:` 格式解析。

#### 当前存储策略

- `chrome.storage.sync`
  - enabled
  - references
  - apiBaseUrl
  - apiPath
  - apiModel
  - apiTemperature
- `chrome.storage.local`
  - apiKey
  - history

### 适合谁

- 想在网页文档里直接用 AI 的普通用户
- 想自己控制模型和密钥的重度用户
- 想做私有化、团队内部分发、二次开发的开发者
- 想基于现有交互继续扩展 Prompt、站点适配、模型层的贡献者

### Roadmap

- 原生接入更多 provider 协议
- 更完整的 Claude / Gemini 原生适配
- 自定义 Prompt 编辑器
- 国际化 UI
- 更稳定的复杂富文本兼容
- 更完善的测试覆盖

### License

MIT

---

## English

### What is DocBang

DocBang is an open-source browser extension for document-centric AI workflows.

It is designed for Chinese productivity scenarios first, while still being understandable and hackable for global developers.

### Highlights

- AI actions directly inside web docs
- Good fit for Chinese writing and office workflows
- Bring your own model and API key
- Streamed responses
- Open-source and easy to extend
- Privacy-first setup

### Privacy

- No mandatory private activation backend
- Requests are forwarded by the extension background worker to the model endpoint you configure, which avoids most page-level cross-origin limits
- API keys are stored locally in `chrome.storage.local`
- Non-sensitive settings are stored in `chrome.storage.sync`
- History stays local

### Model compatibility

The current implementation uses a **generic Chat Completions / OpenAI-compatible** transport.

That means it works best with:

- OpenAI-compatible APIs
- DeepSeek-compatible endpoints
- local or self-hosted OpenAI-compatible gateways
- unified model gateways that expose Claude, Gemini, and other models through a compatible interface

Native Anthropic Messages API and native Gemini API are not implemented yet in this version.

### Quick start

1. Load the extension from `chrome://extensions`
2. Open the popup
3. Configure your Base URL, Path, API Key, Model, and Temperature
4. Test the connection
5. Select text in a supported web editor and trigger DocBang

### Project structure

- `config.js` - shared config defaults and endpoint helpers
- `content.js` - in-page interaction and AI request flow
- `popup.js` - settings and configuration UI logic
- `popup.html` - popup UI
- `styles.css` - styles

### Contributing

Contributions are welcome, especially in:

- provider compatibility
- prompt quality
- editor compatibility
- privacy improvements
- Chinese and English documentation
