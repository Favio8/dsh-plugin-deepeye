# dsh-plugin-deepeye

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供视觉能力的原生 Cordis 插件。

让纯文本模型获得"眼睛"：图片描述、OCR 文字提取、视觉问答、UI 布局分析、剪贴板截图分析。

## 特性

- **原生集成** — 直接注册到 `ctx.tools`，无 MCP 中间层开销
- **多后端** — 支持 OpenAI (GPT-4o)、Google Gemini、自定义 OpenAI-compatible 端点
- **智能预处理** — 自动缩放过大图片、转换 JPEG 以节省 token
- **结果缓存** — LRU 缓存减少重复 API 调用
- **System Prompt** — 自动注入提示段落，让模型知道何时使用视觉能力

## 安装

```bash
npm install dsh-plugin-deepeye
```

或使用 pnpm（在 dsh 项目中）：

```bash
pnpm add dsh-plugin-deepeye
```

## 配置

在 `cordis.yml` 中添加插件配置，或通过 `--patch` 加载：

```yaml
- id: deepeye-vision
  name: 'dsh-plugin-deepeye'
  config:
    provider: openai                # 'openai' | 'gemini' | 'custom'
    apiKey: !!js process.env.OPENAI_API_KEY
    model: gpt-4o                   # 可选，不填使用后端默认
    # baseUrl: ''                   # custom 端点或代理地址
    # cacheEnabled: true
    # maxImageDimension: 1536
    # jpegQuality: 85
```

### 使用 Gemini

```yaml
- id: deepeye-vision
  name: 'dsh-plugin-deepeye'
  config:
    provider: gemini
    apiKey: !!js process.env.GEMINI_API_KEY
    model: gemini-2.0-flash
```

### 使用自定义端点

```yaml
- id: deepeye-vision
  name: 'dsh-plugin-deepeye'
  config:
    provider: custom
    apiKey: !!js process.env.CUSTOM_API_KEY
    baseUrl: http://localhost:8080/v1
    model: qwen-vl-plus
```

## 启用方式

### 方式一：--patch overlay（推荐开发时用）

```bash
dsh web --patch /path/to/dsh-plugin-deepeye/cordis.patch.yml
```

### 方式二：合并到 profile patch（持久化）

将以下 `insert` 块合并到 `$DSH_HOME/profiles/<name>/cordis.patch.yml`：

```yaml
- insert:
    - id: deepeye-vision
      name: 'dsh-plugin-deepeye'
      config:
        provider: openai
        apiKey: !!js process.env.OPENAI_API_KEY
```

## 提供的工具

| 工具名 | 功能 | 必填参数 |
|---|---|---|
| `vision_describe` | 详细描述图片内容 | `image_source` |
| `vision_ocr` | 提取图片文字（OCR） | `image_source` |
| `vision_ask` | 根据图片回答问题 | `image_source`, `question` |
| `vision_layout` | UI 布局结构化分析（JSON） | `image_source` |
| `vision_clipboard` | 分析剪贴板截图 | 无（自动读取剪贴板） |

### 图片来源格式

所有 `image_source` 参数支持三种格式：
- **本地路径**: `/path/to/image.png` 或相对路径
- **HTTP(S) URL**: `https://example.com/screenshot.png`
- **Data URI**: `data:image/png;base64,iVBOR...`

## 环境变量

| 变量 | 用途 |
|---|---|
| `OPENAI_API_KEY` | OpenAI API Key（provider=openai 时） |
| `GEMINI_API_KEY` | Gemini API Key（provider=gemini 时） |
| `CUSTOM_API_KEY` | 自定义端点 Key（provider=custom 时） |

## 开发

```bash
cd dsh-plugin-deepeye
pnpm install
pnpm run typecheck
pnpm run build
```

## 架构

```
src/
├── index.ts          # Cordis 插件入口 (name/inject/Config/apply)
├── config.ts         # 配置 schema (schemastery)
├── engine.ts         # VisionEngine: 统一执行管道
├── cache.ts          # LRU 缓存
├── image-utils.ts    # 图片加载 + 预处理
├── prompts.ts        # 默认提示词
└── vision/
    ├── base.ts       # VisionAdapter 接口
    ├── openai.ts     # OpenAI 适配器
    ├── gemini.ts     # Gemini 适配器
    └── factory.ts    # 适配器工厂
```

## License

MIT
