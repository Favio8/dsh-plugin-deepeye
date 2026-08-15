/**
 * Vision model manifest (v1, static).
 *
 * Curated list of vision-capable models for the settings card dropdown.
 * Sources:
 *   - opencode-go catalog models whose `input` modality includes `image`
 *     (endpoint: https://opencode.ai/zen/go/v1, OpenAI-compatible)
 *   - common open-source / free-tier vision models served via
 *     OpenAI-compatible or native endpoints
 *
 * This manifest is the **fallback** when dynamic discovery
 * (src/discovery.ts — settings.yaml providers → pi-ai catalog → endpoint
 * listing) yields nothing.
 */

/** A vision model entry shown in the settings card dropdown. */
export interface VisionModelEntry {
  /** Model id sent to the API (config `model`). */
  id: string
  /** Human-friendly display name. */
  label: string
  /**
   * Config `provider` value to use with this model. Static entries use the
   * native deepeye values (openai/gemini/custom); dynamically discovered
   * entries carry the configured provider id (llm-pi-ai route key) so the
   * card groups them per provider — the write-back route translates
   * non-native ids to `custom`.
   */
  provider: string
  /** Known endpoint. Empty = user-supplied (self-hosted). */
  baseUrl: string
  /** Backend family / provider id, used for grouping in the UI. */
  backend: string
  /** Free-tier model. */
  free?: boolean
  /** Short note shown alongside the model. */
  notes?: string
  /** Provider display name for dynamic entries (group label). */
  providerLabel?: string
  /** Image input evidence: 'image' (catalog-verified) | 'unknown' (listing). */
  modality?: 'image' | 'unknown'
  /** Wire protocol declared by the provider catalog (e.g. openai-completions). */
  api?: string
}

const OPENCODE_GO_ENDPOINT = 'https://opencode.ai/zen/go/v1'

/** Static vision model manifest for the settings card. */
export const VISION_MODEL_MANIFEST: VisionModelEntry[] = [
  // ── opencode-go catalog (input contains image) ─────────────────────────
  {
    id: 'mimo-v2.5',
    label: 'MiMo V2.5',
    provider: 'custom',
    baseUrl: OPENCODE_GO_ENDPOINT,
    backend: 'opencode-go',
    notes: '推荐默认：识图质量好，DSH 本地供应商路由',
  },
  {
    id: 'qwen3.7-plus',
    label: 'Qwen3.7 Plus',
    provider: 'custom',
    baseUrl: OPENCODE_GO_ENDPOINT,
    backend: 'opencode-go',
  },
  {
    id: 'qwen3.6-plus',
    label: 'Qwen3.6 Plus',
    provider: 'custom',
    baseUrl: OPENCODE_GO_ENDPOINT,
    backend: 'opencode-go',
  },
  {
    id: 'kimi-k2.6',
    label: 'Kimi K2.6',
    provider: 'custom',
    baseUrl: OPENCODE_GO_ENDPOINT,
    backend: 'opencode-go',
  },
  {
    id: 'kimi-k2.7-code',
    label: 'Kimi K2.7 Code',
    provider: 'custom',
    baseUrl: OPENCODE_GO_ENDPOINT,
    backend: 'opencode-go',
  },
  {
    id: 'kimi-k3',
    label: 'Kimi K3',
    provider: 'custom',
    baseUrl: OPENCODE_GO_ENDPOINT,
    backend: 'opencode-go',
  },
  {
    id: 'minimax-m3',
    label: 'MiniMax M3',
    provider: 'custom',
    baseUrl: OPENCODE_GO_ENDPOINT,
    backend: 'opencode-go',
  },
  {
    id: 'grok-4.5',
    label: 'Grok 4.5',
    provider: 'custom',
    baseUrl: OPENCODE_GO_ENDPOINT,
    backend: 'opencode-go',
  },

  // ── Free-tier Zhipu GLM (OpenAI-compatible) ────────────────────────────
  {
    id: 'glm-4v-flash',
    label: 'GLM-4V Flash',
    provider: 'custom',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    backend: 'zhipu',
    free: true,
    notes: '免费档，识图质量一般（限流时互备）',
  },
  {
    id: 'glm-4.6v-flash',
    label: 'GLM-4.6V Flash',
    provider: 'custom',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    backend: 'zhipu',
    free: true,
  },

  // ── OpenAI (native endpoint) ───────────────────────────────────────────
  {
    id: 'gpt-4o',
    label: 'GPT-4o',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    backend: 'openai',
  },
  {
    id: 'gpt-4o-mini',
    label: 'GPT-4o mini',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    backend: 'openai',
  },

  // ── Gemini (native endpoint) ───────────────────────────────────────────
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    provider: 'gemini',
    baseUrl: '',
    backend: 'gemini',
  },

  // ── Open-source vision models (self-hosted OpenAI-compatible endpoint) ─
  {
    id: 'qwen2.5-vl-72b-instruct',
    label: 'Qwen2.5-VL 72B',
    provider: 'custom',
    baseUrl: '',
    backend: 'self-hosted',
    notes: '需自托管 OpenAI-compatible 端点（vLLM / Ollama 等）',
  },
  {
    id: 'qwen2.5-vl-7b-instruct',
    label: 'Qwen2.5-VL 7B',
    provider: 'custom',
    baseUrl: '',
    backend: 'self-hosted',
  },
  {
    id: 'llama-3.2-90b-vision-instruct',
    label: 'Llama 3.2 90B Vision',
    provider: 'custom',
    baseUrl: '',
    backend: 'self-hosted',
  },
  {
    id: 'llama-3.2-11b-vision-instruct',
    label: 'Llama 3.2 11B Vision',
    provider: 'custom',
    baseUrl: '',
    backend: 'self-hosted',
  },
]

/** Default model used when the config leaves `model` empty. */
export const DEFAULT_VISION_MODEL = 'mimo-v2.5'

/** Look up a manifest entry by model id. Returns undefined when unknown. */
export function findVisionModel(id: string): VisionModelEntry | undefined {
  return VISION_MODEL_MANIFEST.find(entry => entry.id === id)
}
