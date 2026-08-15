/**
 * DeepEye settings card — client controller (HTTP 写回路径).
 *
 * 契约对齐官方 settings.plugin.item 卡片的 controller 层（BashCard/
 * AgentLoopCard）：`inject()` 返回 `{ hooks: { deepeyeCard: store }, ...actions }`，
 * 由渲染机把 `hooks` 源变换为 `use<Name>` selector hook（dsh-client-web-react
 * 的 bindInjectHooks）。与官方 CardForm 的差异只在读写层：本卡不接 Host
 * settings 命名空间，读写走 Node half 提供的 `/api/deepeye-vision/*` 路由
 * （GET/POST config + GET models + POST test），组件契约（快照 store +
 * edit/resetField/save/discard/refresh/testVision）保持一致。
 *
 * staged-save 语义与官方一致：edit 只暂存，save 一次写回，Host（Node half）
 * 回读为权威；写失败保留草稿可改。`apiKey` 永不进 UI：只暴露 `apiKeySet`
 * 布尔 + `keySource` 诊断。
 *
 * 两种显式模式（由供应商选择决定，无隐式回退）：
 * - 引用模式：provider='pi-ai' + providerId（指向 llm-pi-ai.providers 路由，
 *   端点/凭据运行时解析），保存写 {provider:'pi-ai', providerId, model, maxTokens}；
 *   不落盘 baseUrl/apiKey（服务端恒丢弃），卡片不显示这两个字段
 * - 自定义模式：provider='custom'（显式「自定义端点…」入口，如 GLM 等未配置
 *   在模型页的供应商），保存写 {provider:'custom', baseUrl, apiKey, model,
 *   maxTokens}；卡片显示 baseUrl（必填，空则阻止保存）+ API Key 直接输入
 *   （可留空，走 DEEPEYE_API_KEY 或 apiKeyEnv/凭据链）
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'

/** Node half 提供的设置卡片 API 前缀。 */
const API_BASE = '/api/deepeye-vision'

/** Key 来源五态（与 src/config.ts 的 ApiKeySource 一致，拼写不 import 避免 client 依赖 Node half）。 */
export type ApiKeySource = 'apiKey' | 'apiKeyEnv' | 'credentials' | 'env' | 'none'

const KEY_SOURCE_LABELS: Record<ApiKeySource, string> = {
  apiKey: '配置内直写',
  apiKeyEnv: '环境变量（apiKeyEnv 指定）',
  credentials: 'DSH 凭据文件回退',
  env: '供应商环境变量',
  none: '未配置',
}

/** 视觉模型清单条目（与 src/models.ts 的 VisionModelEntry 对齐；provider 放宽为 string——动态发现可返回任意供应商 id）。 */
export interface VisionModelEntry {
  id: string
  label: string
  /** 供应商 id（分组键；已配置供应商路由 id / 原生 openai|gemini / custom）。 */
  provider: string
  /** 供应商显示名（动态发现的 llm-pi-ai.providers 条目携带；静态清单可为空）。 */
  providerLabel?: string
  baseUrl: string
  backend: string
  free?: boolean
  notes?: string
  /** 图像输入证据：'image'（catalog 实证）| 'unknown'（仅端点清单）。 */
  modality?: 'image' | 'unknown'
  /** 供应商目录声明的线协议（如 openai-completions）。 */
  api?: string
}

/** POST /config 对写回的落盘注解（原生 provider 时为 null）。 */
export interface ProviderInfo {
  /** 卡片请求的供应商 id（引用模式为 'pi-ai'）。 */
  requested: string
  /** 实际落盘值：'pi-ai'（引用）| 'custom'（自定义模式）。 */
  persisted: 'pi-ai' | 'custom'
  /** configured = 本地已配置供应商（自动补凭据引用）；unknown = 未知供应商。 */
  kind: 'native' | 'configured' | 'unknown'
  /** 引用模式的路由 id（persisted='pi-ai' 时携带）。 */
  providerId?: string
}

/** 模型清单来源（GET /models 的 source）。 */
export type ModelsSource = 'discovery' | 'static'

/** GET /config 返回的配置视图（apiKey 已被 Node half 红act为 apiKeySet）。 */
export interface VisionCardConfigView {
  provider?: string
  providerId?: string
  apiKeyEnv?: string
  baseUrl?: string
  model?: string
  cacheEnabled?: boolean
  cacheMaxSize?: number
  maxImageDimension?: number
  jpegQuality?: number
  maxTokens?: number
  pasteCompat?: string
  apiKeySet: boolean
  [key: string]: string | number | boolean | undefined
}

/** 单个字段的 UI 状态（对齐官方 ValueField 的三元组）。 */
export interface FieldState {
  /** 当前显示文本（草稿或生效值格式化）。 */
  text: string
  /** 保存后是否会留下用户覆盖（patch 层是否携带该键）。 */
  overridden: boolean
  /** 草稿无法被字段接受（如数字字段非数字）——阻止保存。 */
  invalid: boolean
}

/** 卡片快照（组件经 useDeepeyeCard(selector) 订阅）。 */
export interface VisionCardSnapshot {
  loading: boolean
  available: boolean
  saving: boolean
  failed: boolean
  dirty: boolean
  invalid: boolean
  apiKeySet: boolean
  keySource: ApiKeySource | null
  keySourceLabel: string
  profile: string | null
  models: VisionModelEntry[]
  defaultModel: string | null
  /** 清单来源：'discovery' = 本地已配置供应商动态发现；'static' = 静态 fallback。 */
  modelsSource: ModelsSource | null
  /** 最近一次保存对写回的落盘注解（未保存时为 null）。 */
  providerInfo: ProviderInfo | null
  /** 服务端现成落盘说明文案（providerInfo 非 null 时携带）。 */
  providerNote: string | null
  fields: Record<'provider' | 'providerId' | 'model' | 'baseUrl' | 'apiKey' | 'maxTokens', FieldState>
  /** 与当前 model 文本匹配的清单条目（清单外模型时为 null）。 */
  selectedModel: VisionModelEntry | null
  /** 最近一次操作的状态消息（错误或成功提示）。 */
  message: string | null
  /** 测试接口按钮的状态。 */
  test: { state: 'idle' | 'running' | 'ok' | 'error'; text: string }
}

/** 字段转换规格：显示格式化 + 草稿解析。 */
interface FieldSpec {
  format(value: unknown): string
  parse(text: string): { kind: 'set'; value: string | number } | undefined
}

/** 自由文本字段：空串 = 清空覆盖（写回 ''，回退 schema 默认）。 */
const textField: FieldSpec = {
  format: (value) => (typeof value === 'string' ? value : ''),
  parse: (text) => ({ kind: 'set', value: text.trim() }),
}

/** 数字字段：空串/非数字 = 无效（阻止保存，避免给数字配置写入 ''）。 */
const numberField: FieldSpec = {
  format: (value) => (typeof value === 'number' ? String(value) : ''),
  parse: (text) => {
    const trimmed = text.trim()
    if (trimmed === '') return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? { kind: 'set', value: parsed } : undefined
  },
}

const FIELD_SPECS: Record<string, FieldSpec> = {
  provider: textField,
  providerId: textField,
  model: textField,
  baseUrl: textField,
  apiKey: textField,
  maxTokens: numberField,
}

/** 可写回字段顺序（POST body 稳定；buildPlan 只写有草稿的字段）。 */
const FIELD_ORDER = ['provider', 'providerId', 'model', 'baseUrl', 'apiKey', 'maxTokens'] as const

interface InternalState {
  loading: boolean
  available: boolean
  saving: boolean
  failed: boolean
  config: VisionCardConfigView | null
  keySource: ApiKeySource | null
  profile: string | null
  models: VisionModelEntry[]
  defaultModel: string | null
  modelsSource: ModelsSource | null
  providerInfo: ProviderInfo | null
  providerNote: string | null
  message: string | null
  test: { state: 'idle' | 'running' | 'ok' | 'error'; text: string }
}

/** 快照源（渲染机 `hooks` 变换要求的最小形状：getSnapshot + subscribe）。 */
export interface SnapshotSource<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** 卡片动作面（注入给组件）。 */
export interface VisionCardActions {
  edit(field: string, text: string): void
  /** 撤销单个字段的草稿（回到生效值）。 */
  resetField(field: string): void
  save(): Promise<void>
  /** 撤销全部草稿（回到生效值）。 */
  discard(): void
  refresh(): Promise<void>
  testVision(): Promise<void>
}

/** inject 面本体：hooks 源（→ useDeepeyeCard selector）+ 动作。 */
export interface VisionCardInject extends VisionCardActions {
  hooks: { deepeyeCard: SnapshotSource<VisionCardSnapshot> }
}

/** 构建设置卡片控制器（HTTP 写回路径）。 */
export function createVisionCardController(): VisionCardInject {
  const state: InternalState = {
    loading: true,
    available: false,
    saving: false,
    failed: false,
    config: null,
    keySource: null,
    profile: null,
    models: [],
    defaultModel: null,
    modelsSource: null,
    providerInfo: null,
    providerNote: null,
    message: null,
    test: { state: 'idle', text: '' },
  }

  /** 草稿：field → { text, clear }（clear 保留为未来 unset 语义，当前不用）。 */
  const staged = new Map<string, { text: string; clear: boolean }>()

  const fieldState = (name: string): FieldState => {
    const spec = FIELD_SPECS[name] ?? textField
    const config: Record<string, unknown> = state.config ?? {}
    const draft = staged.get(name)
    if (draft === undefined) {
      return {
        text: spec.format(config[name]),
        overridden: Object.hasOwn(config, name),
        invalid: false,
      }
    }
    const write = draft.clear ? undefined : spec.parse(draft.text)
    return {
      text: draft.text,
      overridden: write?.kind === 'set',
      invalid: write === undefined,
    }
  }

  const project = (): VisionCardSnapshot => {
    const fields = {
      provider: fieldState('provider'),
      providerId: fieldState('providerId'),
      model: fieldState('model'),
      baseUrl: fieldState('baseUrl'),
      apiKey: fieldState('apiKey'),
      maxTokens: fieldState('maxTokens'),
    }
    const selectedModel = state.models.find((m) => m.id === fields.model.text) ?? null
    // 自定义模式（provider='custom'）baseUrl 必填——空则阻止保存。
    const invalid = Object.values(fields).some((f) => f.invalid)
      || (fields.provider.text === 'custom' && fields.baseUrl.text.trim() === '')
    return {
      loading: state.loading,
      available: state.available,
      saving: state.saving,
      failed: state.failed,
      dirty: staged.size > 0,
      invalid,
      apiKeySet: state.config?.apiKeySet === true,
      keySource: state.keySource,
      keySourceLabel: state.keySource !== null ? KEY_SOURCE_LABELS[state.keySource] : '',
      profile: state.profile,
      models: state.models,
      defaultModel: state.defaultModel,
      modelsSource: state.modelsSource,
      providerInfo: state.providerInfo,
      providerNote: state.providerNote,
      fields,
      selectedModel,
      message: state.message,
      test: state.test,
    }
  }

  const store = createSnapshotStore<VisionCardSnapshot>(project())
  const publish = (): void => { store.set(project()) }

  const refresh = async (): Promise<void> => {
    state.loading = true
    state.failed = false
    publish()
    try {
      const [configRes, modelsRes] = await Promise.all([
        fetch(`${API_BASE}/config`, { headers: { accept: 'application/json' } }),
        fetch(`${API_BASE}/models`, { headers: { accept: 'application/json' } }),
      ])
      const [configBody, modelsBody] = await Promise.all([configRes.json(), modelsRes.json()]) as [
        { ok?: boolean; message?: string; config?: VisionCardConfigView; keySource?: ApiKeySource; profile?: string },
        { ok?: boolean; message?: string; models?: VisionModelEntry[]; default?: string; source?: ModelsSource },
      ]
      if (configBody.ok !== true) throw new Error(configBody.message ?? 'config 读取失败')
      if (modelsBody.ok !== true) throw new Error(modelsBody.message ?? '模型清单读取失败')
      state.config = configBody.config ?? null
      state.keySource = configBody.keySource ?? null
      state.profile = configBody.profile ?? null
      state.models = modelsBody.models ?? []
      state.defaultModel = modelsBody.default ?? null
      state.modelsSource = modelsBody.source ?? null
      state.available = true
      state.message = null
    } catch (caught) {
      state.available = false
      state.message = caught instanceof Error ? caught.message : String(caught)
    } finally {
      state.loading = false
      publish()
    }
  }

  /** 收集 staged 草稿为写回 partial（跳过与生效值相同的字段；无效草稿 → invalid）。 */
  const buildPlan = (): { writes: Record<string, string | number | boolean>; invalid: boolean } => {
    const writes: Record<string, string | number | boolean> = {}
    let invalid = false
    const config: Record<string, unknown> = state.config ?? {}
    for (const name of FIELD_ORDER) {
      const draft = staged.get(name)
      if (draft === undefined) continue
      const spec = FIELD_SPECS[name] ?? textField
      if (draft.text === spec.format(config[name])) continue
      const write = spec.parse(draft.text)
      if (write === undefined) {
        invalid = true
        continue
      }
      writes[name] = write.value
    }
    return { writes, invalid }
  }

  const save = async (): Promise<void> => {
    if (state.saving) return
    const plan = buildPlan()
    if (plan.invalid) return
    if (Object.keys(plan.writes).length === 0) {
      staged.clear()
      state.failed = false
      publish()
      return
    }
    state.saving = true
    state.failed = false
    state.message = null
    publish()
    try {
      const res = await fetch(`${API_BASE}/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: plan.writes }),
      })
      const body = await res.json() as {
        ok?: boolean
        message?: string
        config?: VisionCardConfigView
        keySource?: ApiKeySource
        profile?: string
        live?: boolean
        providerInfo?: ProviderInfo | null
        providerNote?: string | null
      }
      if (body.ok !== true) throw new Error(body.message ?? '保存失败')
      staged.clear()
      state.config = body.config ?? null
      state.keySource = body.keySource ?? null
      state.profile = body.profile ?? null
      state.providerInfo = body.providerInfo ?? null
      state.providerNote = body.providerNote ?? null
      state.message = body.live === true
        ? '已保存——配置已实时生效（HMR）'
        : '已保存——重启 web 后生效'
    } catch (caught) {
      state.failed = true
      state.message = caught instanceof Error ? caught.message : String(caught)
    } finally {
      state.saving = false
      publish()
    }
  }

  /** 「测试接口」：调 Node half 轻量可达性探测（GET {baseUrl}/models + 有效 key，不打图不耗额度）。 */
  const testVision = async (): Promise<void> => {
    state.test = { state: 'running', text: '测试中…' }
    publish()
    try {
      const res = await fetch(`${API_BASE}/test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const body = await res.json() as {
        ok?: boolean
        reachable?: boolean
        statusCode?: number | null
        latencyMs?: number
        provider?: string
        providerId?: string
        message?: string
      }
      // 最终契约（reachable/message 版）：ok 恒 true（HTTP 恒 200），结果看
      // reachable；失败 = ok!==true || reachable!==true，文案一律读服务端
      // message 原文（不静默、不包装）。两分支均落到末尾 publish()，防止
      // 错误态不发布导致按钮卡「测试中…」。
      if (body.ok !== true || body.reachable !== true) {
        state.test = { state: 'error', text: body.message ?? '测试失败' }
      } else {
        state.test = {
          state: 'ok',
          text: `端点可达（HTTP ${body.statusCode ?? '—'}，${body.latencyMs ?? '—'}ms）`,
        }
      }
    } catch (caught) {
      state.test = {
        state: 'error',
        text: `测试失败：${caught instanceof Error ? caught.message : String(caught)}`,
      }
    }
    publish()
  }

  return {
    hooks: { deepeyeCard: store },
    edit: (field, text) => {
      staged.set(field, { text, clear: false })
      state.failed = false
      publish()
    },
    resetField: (field) => {
      staged.delete(field)
      state.failed = false
      publish()
    },
    save,
    discard: () => {
      staged.clear()
      state.failed = false
      state.message = null
      publish()
    },
    refresh,
    testVision,
  }
}
