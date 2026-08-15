# DeepEye Vision for DSH

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供视觉能力的原生 Cordis 插件。

让纯文本模型获得"眼睛"：图片描述、OCR 文字提取、视觉问答、UI 布局分析、剪贴板截图分析，以及**粘贴图片自动翻译**（在纯文本模型会话里直接粘贴图片也能发）。

## 特性

- **原生集成** — 直接注册到 `ctx.tools`，无 MCP 中间层开销
- **多后端** — 支持 OpenAI (GPT-4o)、Google Gemini、自定义 OpenAI-compatible 端点
- **智能预处理** — 自动缩放过大图片、转换 JPEG 以节省 token
- **结果缓存** — LRU 缓存减少重复 API 调用（含 TTL，键覆盖后端/模型，切换后端不会误命中）
- **友好错误处理** — 鉴权失败/限流/超时给出可执行的修复建议，不再回显原始 API 报错
- **非阻塞剪贴板读取** — `vision_clipboard` 异步读取系统剪贴板（不卡事件循环、可取消），且能区分「剪贴板是文本」「没有内容」并给出引导
- **System Prompt** — 自动注入提示段落，让模型知道何时使用视觉能力
- **粘贴图片兼容** — 纯文本模型（如 DeepSeek）会话中直接粘贴图片，自动翻译成文字后交给模型（见下文 pasteCompat）

## 安装

本插件是一个标准 dsh **bundle**（声明了 `dsh.bundle.patch`），通过 dsh 的 profile 插件机制安装：

```bash
# 发布后（npm 安装）
dsh plugin --profile web add dsh-plugin-deepeye

# 本地开发时（从插件源码目录的上一级执行）
dsh plugin --profile web add ./dsh-plugin-deepeye
```

安装时 dsh 会：
1. 首次使用自动初始化 profile（含 `@deepseek-ai/dsh-base`）
2. 用 pnpm 把本包链接进 profile 目录
3. 因本包声明了 `dsh.bundle`，自动追加到 `dsh.profile.bundles` 层叠

验证与启动：

```bash
dsh --profile web --dump-config   # 确认出现 dsh-plugin-deepeye 层
dsh web                           # web 是 --profile web 的别名
```

## 配置

### API Key 解析优先级

插件支持多层 API Key 解析，用户可以选择最方便的方式：

1. **cordis.yml 显式配置** — `config.apiKey: !!js process.env.XXX`
2. **`apiKeyEnv` 指定的环境变量** — 如 `OPENCODE_GO_API_KEY`，优先于 provider 默认变量
3. **DSH 凭据文件回退** — 环境变量未设置时，同名凭据从 `$DSH_HOME/.credentials.yaml` 读取（单行 YAML `NAME: value`，引号自动剥离），与 DSH 凭据服务约定一致，无需设置任何环境变量
4. **provider 自动环境变量** — 根据 `provider` 自动匹配对应环境变量
5. **通用变量** — `DEEPEYE_API_KEY`（适用于所有 provider）

| provider | 自动回退的环境变量 |
|---|---|
| `openai` | `OPENAI_API_KEY` |
| `gemini` | `GEMINI_API_KEY` |
| `custom` | `DEEPEYE_API_KEY` |
| `pi-ai` | 不走上表——按 `providerId` 引用的路由凭据链（见下） |

**最简配置**：只需设置环境变量，无需在 cordis.yml 中显式写 `apiKey`：

```bash
# .env 或系统环境变量
export OPENAI_API_KEY=sk-xxx
```

```yaml
# cordis.yml - 无需 apiKey 字段，自动从 OPENAI_API_KEY 读取
- id: deepeye-vision
  name: 'dsh-plugin-deepeye'
  config:
    provider: openai
```

**凭据文件回退示例**：key 存在 `$DSH_HOME/.credentials.yaml`，环境变量不用设：

```yaml
# $DSH_HOME/.credentials.yaml（每行一条：NAME: value）
OPENCODE_GO_API_KEY: sk-xxx
```

```yaml
# cordis.yml
- id: deepeye-vision
  config:
    provider: custom
    baseUrl: https://opencode.ai/zen/go/v1
    model: mimo-v2.5
    apiKeyEnv: OPENCODE_GO_API_KEY   # 环境变量缺省时回退同名凭据
```

### 使用 OpenAI

```yaml
- id: deepeye-vision
  name: 'dsh-plugin-deepeye'
  config:
    provider: openai
    # apiKey: !!js process.env.OPENAI_API_KEY  # 可省略，自动回退
    model: gpt-4o                    # 可选，默认 gpt-4o
    # baseUrl: ''                    # 可选，代理或 Azure 端点
```

### 使用 Gemini

```yaml
- id: deepeye-vision
  name: 'dsh-plugin-deepeye'
  config:
    provider: gemini
    model: gemini-2.0-flash          # 可选，默认 gemini-2.0-flash
```

### 使用智谱 GLM-4V（免费）

智谱的 `glm-4v-flash` 是免费视觉模型，走 OpenAI-compatible 端点，对应 `provider: custom`。

把 [`examples/zhipu-glm4v.cordis.patch.yml`](examples/zhipu-glm4v.cordis.patch.yml) 的内容合并到 profile 的用户 patch 层（`%USERPROFILE%\.dsh\profiles\web\cordis.patch.yml`，Linux/macOS 为 `~/.dsh/profiles/web/cordis.patch.yml`）：

```yaml
- id: deepeye-vision
  config:
    provider: custom
    baseUrl: https://open.bigmodel.cn/api/paas/v4
    model: glm-4v-flash
    maxTokens: 1024
```

API Key 通过环境变量提供（`custom` provider 自动读取 `DEEPEYE_API_KEY`）：

```powershell
# PowerShell
$env:DEEPEYE_API_KEY = "<你的智谱 API Key>"
```

### 使用自定义端点

适用于 vLLM、Ollama、LM Studio 等 OpenAI-compatible 服务：

```yaml
- id: deepeye-vision
  name: 'dsh-plugin-deepeye'
  config:
    provider: custom
    baseUrl: http://localhost:8080/v1   # 必填：端点地址
    model: qwen-vl-plus                 # 必填：模型名
    # apiKey: !!js process.env.DEEPEYE_API_KEY  # 可省略
```

### pi-ai 引用模式（provider=pi-ai）

引用 DSH 本地已配置的 LLM 供应商路由（`$DSH_HOME/settings.yaml` 的 `llm-pi-ai.providers`），**不落 baseUrl / apiKey 快照**——每次识图调用按以下链路运行时解析：

1. **路由**：`providerId` 指向 `llm-pi-ai.providers.<providerId>`（未知路由 → 明确报错）
2. **端点**：`settings.yaml` 路由 `baseURL` 覆盖 > pi-ai catalog（`dist/providers/data/<providerId>.json`）按 api 协议段（`openai-completions`）的 `baseUrl`
3. **模态校验**：目标模型在 catalog 中 `input` 必须含 `image`（纯文本模型 → 明确报错并列出实际模态）
4. **凭据**：`apiKeyEnv`（显式配置 > 路由声明）→ 环境变量 → `$DSH_HOME/.credentials.yaml` 同名凭据回退

引擎恒走 OpenAI-compatible 适配器；模型仅提供其他协议（如 `anthropic-messages`）时明确拒绝。

```yaml
# cordis.yml
- id: deepeye-vision
  config:
    provider: pi-ai
    providerId: opencode-go        # settings.yaml llm-pi-ai.providers 路由 id
    model: mimo-v2.5               # 必填：按模型解析端点与校验模态
    # baseUrl: ''                  # 不生效/不落盘：端点由运行时解析
    # apiKeyEnv: ''                # 可选：显式覆盖路由的凭据引用
```

### 完整配置参考

```yaml
- id: deepeye-vision
  name: 'dsh-plugin-deepeye'
  config:
    provider: openai              # 'openai' | 'gemini' | 'custom' | 'pi-ai'
    providerId: ''                # pi-ai 引用模式：llm-pi-ai.providers 路由 id
    apiKey: ''                    # 留空则自动读 env（见上表）
    apiKeyEnv: ''                 # 可选：指定环境变量名读取 key（缺省回退 $DSH_HOME/.credentials.yaml 同名凭据）
    baseUrl: ''                   # custom 端点或代理地址（pi-ai 模式不生效）
    model: ''                     # 留空使用 provider 默认模型（pi-ai 模式必填）
    cacheEnabled: true            # 结果缓存开关
    cacheMaxSize: 200             # 缓存最大条目
    cacheTtlSeconds: 86400        # 缓存条目有效期（秒，0 表示不过期）
    maxImageDimension: 1536     # 图片最大尺寸（超过自动缩放）
    jpegQuality: 85               # JPEG 压缩质量
    maxTokens: 4096               # OpenAI-compatible 视觉模型最大输出 token
    requestTimeout: 30000         # 单次请求超时（毫秒）
    maxRetries: 2                 # 瞬时失败（429/5xx/网络错误）重试次数
    retryDelay: 1000              # 首次重试前的基础延迟（毫秒，指数退避）
    maxImageDownloadBytes: 20971520  # URL 图片最大下载字节数
    pasteCompat: auto             # 'off' | 'auto' | 'force'，粘贴图片兼容模式
```

> 缓存键包含「provider + baseUrl + 图片 + prompt + model」：切换后端或模型不会误命中旧缓存；条目按 `cacheTtlSeconds` 过期。

### 视觉模型清单（动态发现 + 静态回退）

设置卡片的下拉数据来自**动态发现链路**（`src/discovery.ts`），静态精选清单（`src/models.ts`）仅作发现失败时的回退：

1. 读 `$DSH_HOME/settings.yaml` 的 `llm-pi-ai.providers` —— 用户已配置的供应商路由（`id` / `apiKeyEnv` / `baseURL` / `displayName`，行级极简解析，无需 YAML 依赖）
2. 每个已配置供应商的多模态模型：
   - **pi-ai 内置路由**：读 dsh 安装内 `@earendil-works/pi-ai` 的 catalog 数据（`dist/providers/data/<provider>.json`，目录自动定位：`DEEPEYE_PI_AI_DATA` 环境变量覆盖 → `%APPDATA%/npm` 全局安装 → profile node_modules → require 解析），按 `input` 含 `image` 过滤——无网络、权威
   - **自定义/未知供应商**（配置了 `baseURL`）：尽力而为 `GET {baseURL}/models`（OpenAI 兼容 listing，4s 超时）；listing 不披露模态，条目标 `modality: 'unknown'`（图像支持未知）
   - 目录缺失/请求失败 → 该供应商跳过；全部失败 → 回退静态清单
3. 结果带 60s 内存缓存；响应含 `source`（`discovery` / `static`）与逐供应商 `providers[].status`（`catalog` / `builtin` / `listing` / `failed` / `skipped`）诊断

字段与卡片契约保持兼容：`id` / `label` / `provider` / `baseUrl` / `backend` / `free` / `notes`，动态条目另带 `providerLabel`（分组显示名）、`modality`、`api`（目录声明的线协议，如 `openai-completions` / `anthropic-messages`）。动态条目的 `provider` = 供应商 id（卡片按供应商分组）；写回时非原生 provider 自动落为 `custom` + 卡片携带的 `baseUrl`（deepeye 适配器恒走 OpenAI 兼容端点）。

静态回退清单（opencode-go 8 + 智谱免费档 2 + OpenAI 2 + Gemini 1 + 开源 4，共 17 项）：

- **opencode-go catalog（input 含 image）**，`baseUrl: https://opencode.ai/zen/go/v1`：`mimo-v2.5`（默认）、`qwen3.7-plus`、`qwen3.6-plus`、`kimi-k2.6`、`kimi-k2.7-code`、`kimi-k3`、`minimax-m3`、`grok-4.5`
- **智谱免费档**，`baseUrl: https://open.bigmodel.cn/api/paas/v4`：`glm-4v-flash`、`glm-4.6v-flash`
- **OpenAI**：`gpt-4o`、`gpt-4o-mini`
- **Gemini**：`gemini-2.5-flash`
- **开源模型（自托管 OpenAI-compatible 端点，baseUrl 由用户提供）**：`qwen2.5-vl-72b-instruct`、`qwen2.5-vl-7b-instruct`、`llama-3.2-90b-vision-instruct`、`llama-3.2-11b-vision-instruct`

### 设置卡片 API

宿主提供 web server（web profile 组合）时，插件挂载 `/api/deepeye-vision` 前缀路由（与 plugin-console 同款 patch 写回模式），供设置卡片读写 `$DSH_HOME/profiles/web/cordis.patch.yml` 的 `deepeye-vision` 段：

| 路由 | 方法 | 说明 |
|---|---|---|
| `/api/deepeye-vision/config` | GET | 当前 patch 配置（`apiKey` 脱敏为 `apiKeySet`）+ key 来源（`keySource`：`apiKey` / `apiKeyEnv` / `credentials` / `env` / `none`）|
| `/api/deepeye-vision/config` | POST | body `{config: {...}}` 合并写回 patch（白名单字段校验；`provider` 接受四态枚举 ∪ 动态发现清单供应商 id ∪ 任意非空字符串——非原生 provider 落为 `custom`，响应带 `providerInfo`/`providerNote` 标注，已配置供应商的 `apiKeyEnv` 未显式携带时自动补全）；profile patch 层被配置 HMR 监听，写后实时生效 |

POST 白名单：`provider`、`providerId`、`apiKey`、`apiKeyEnv`、`baseUrl`、`model`、`cacheEnabled`、`cacheMaxSize`、`maxImageDimension`、`jpegQuality`、`maxTokens`、`pasteCompat`。

`provider=pi-ai` 写回语义：

- `providerId` 必填（settings.yaml 的 `llm-pi-ai.providers` 路由 id），缺失 → 400
- `baseUrl` 不落盘：无论卡片是否携带都被服务端丢弃（端点由运行时按 settings.yaml 路由 baseURL 覆盖 > catalog 协议段 baseUrl 解析）
- `apiKeyEnv` 未显式携带时自动继承路由的凭据引用
- `providerInfo` = `{ requested: 'pi-ai', persisted: 'pi-ai', kind: 'configured' | 'unknown', providerId }`；`providerNote` 说明引用模式（未知路由时提示识图调用会报错）
| `/api/deepeye-vision/models` | GET | 动态发现的视觉模型清单 + `source` / `providers` 诊断（下拉数据源）|
| `/api/deepeye-vision/test` | POST | 轻量可达性探测：用当前生效配置（含 pi-ai 引用模式运行时解析 + 模态校验）对供应商端点发 **GET {有效 baseUrl}/models**（带有效 key）——只验证端点可达 + 鉴权有效，**不发送图片、不消耗推理额度**；响应 `{ok, reachable, statusCode?, latencyMs?, provider?, providerId?, message?}`——`ok` 恒 true（HTTP 200）；`reachable:true` = 2xx 可达（`statusCode`/`latencyMs` 附带，`message` 为可达描述）；`reachable:false` = 失败（`message` 为清晰错误：key 缺失 / pi-ai 未知路由 / 纯文本模型模态校验 / custom 缺 baseUrl / gemini 无 OpenAI 兼容端点 / 鉴权 401/403 / 其他非 2xx / 超时 10s / 连接不可达；本地预检失败零网络请求、不带 statusCode/latencyMs）|

写回只动 `- id: deepeye-vision` 条目块：注释与其他条目原样保留，未覆盖的 key 保持原值（含 `!!js` 表达式），条目不存在时自动追加。API key 永不回显。

设置卡片「测试识图 API」按钮即调 `POST /test`（轻量可达性探测：验证端点与鉴权，不消耗推理额度）。

### 粘贴图片兼容（pasteCompat）

DSH 前端原生支持把图片粘贴/拖拽进输入框（以附件形式存储，消息里是一个 `image` 引用块）。但有两道关卡会让带图消息发不出去：

1. **宿主网关准入**：`dsh-host-apiproxy` 在发送时校验模型能力——DeepSeek 等纯文本模型被显式声明为不支持图片（`MODEL_DOES_NOT_SUPPORT_IMAGES`），前端直接提示"当前模型不支持图片"，请求根本不会发出
2. **适配器拒绝**：即使消息提交成功，`dsh-llm-deepseek` 适配器也会拒绝 image 块（`UNSUPPORTED_CONTENT`）

本插件通过两层机制解决：

| 层 | 机制 |
|---|---|
| 准入 | 包装 `ctx.llm.resolveModelInfo`：纯文本模型的 `inputModalities` 报告为"未知"而非"明确不支持"，通过网关准入，图片消息得以进入会话 |
| 翻译 | `llm/stream` 瀑布钩子：把 image 附件交给视觉后端翻译成文字，替换后重放请求——模型以文本形式"看到"图片 |

| 模式 | 行为 |
|---|---|
| `off` | 不介入，粘贴图片行为与未安装插件时一致 |
| `auto`（默认） | 仅当目标模型**不支持图片输入**时自动翻译；支持图片的模型（如 pi-ai）原样放行 |
| `force` | 无论模型是否支持图片，一律翻译后重放 |

- 翻译用的视觉后端与工具共用同一套配置（provider / apiKey / model / 缓存）
- 视觉翻译失败时自动降级为友好提示文本，不会让会话报错
- 仅改写含 `image` 块的请求，重放请求不含图片，不会重复改写
- `resolveModelInfo` 包装有防重复标记（HMR 安全），且不改动模型路由与请求内容
- 已实测：DeepSeek `deepseek-v4-flash` + 智谱 `glm-4v-flash`，粘贴截图后模型正常收到图片的文字翻译

## 启用方式

安装为 bundle 后（见上文「安装」），插件默认以 `provider: openai` 配置随 profile 自动加载。需要换后端或调整参数时，在 profile 的用户 patch 层按 id 定向覆盖其 `config`：

```yaml
# %USERPROFILE%\.dsh\profiles\web\cordis.patch.yml
- id: deepeye-vision
  config:
    provider: openai
    apiKey: !!js process.env.OPENAI_API_KEY
```

开发期也可以不落盘，直接用 `--patch` 临时叠加：

```bash
dsh web --patch ./examples/zhipu-glm4v.cordis.patch.yml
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

所有 `image_source` 参数支持四种格式：
- **本地路径**: `/path/to/image.png` 或相对路径
- **`file://` URL**: `file:///path/to/image.png`
- **HTTP(S) URL**: `https://example.com/screenshot.png`
- **Data URI**: `data:image/png;base64,iVBOR...`

## 环境变量

复制 `.env.example` 为 `.env` 并填入你的 key：

| 变量 | 用途 | 对应 provider |
|---|---|---|
| `OPENAI_API_KEY` | OpenAI API Key | `openai` |
| `GEMINI_API_KEY` | Gemini API Key | `gemini` |
| `DEEPEYE_API_KEY` | 通用 Key / 自定义端点 | `custom` / 所有 |

## 开发

```bash
cd dsh-plugin-deepeye
pnpm install        # 首次需安装依赖（含 sharp 原生库）
pnpm run typecheck  # 类型检查
pnpm test           # 单元测试（vitest）
pnpm run build      # 构建 lib/（tsdown）
```

> `pnpm install` 会通过 `prepare` 自动构建 `lib/`。开发期修改 `src/` 后需
> 重新 `pnpm run build` 并重启 dsh（或热重载）才会生效；
> 若 `sharp` 未安装，插件仍可运行，但图片不会缩放/转 JPEG（token 开销更大），
> 启动日志会给出一次性警告。

## 架构

```
src/
├── index.ts          # Cordis 插件入口 (name/inject/Config/apply) + 设置卡片路由挂载
├── config.ts         # 配置 schema (schemastery) + resolveApiKey（apiKeyEnv / 凭据文件回退）+ key 来源诊断
├── engine.ts         # VisionEngine: 统一执行管道
├── cache.ts          # LRU 缓存
├── image-utils.ts    # 图片加载 + 预处理
├── errors.ts         # 错误分类与友好提示
├── http.ts           # 超时/重试/退避 HTTP 封装
├── layout.ts         # 布局 JSON 健壮提取
├── prompts.ts        # 默认提示词
├── models.ts         # 静态视觉模型清单（动态发现的 fallback）
├── discovery.ts      # 模型动态发现：settings.yaml providers → pi-ai catalog（input 含 image）→ {baseURL}/models → 静态回退
├── patch-config.ts   # cordis.patch.yml deepeye-vision 段读/写（plugin-console 同款行级 patch 编辑）
├── api.ts            # 设置卡片 API：config 读/写路由 + 模型清单 + key 来源（key 脱敏）
├── paste-compat.ts   # 粘贴图片兼容：resolveModelInfo 能力包装（通过网关准入）+ llm/stream 瀑布钩子（图片→文字翻译重放）
└── vision/
    ├── base.ts       # VisionAdapter 接口
    ├── openai.ts     # OpenAI 适配器
    ├── gemini.ts     # Gemini 适配器
    └── factory.ts    # 适配器工厂
```

## License

MIT
