/**
 * Plan B — provider='pi-ai' 引用模式（运行时解析）。
 *
 * 不落 baseUrl / apiKey 快照：每次调用按
 *   settings.yaml（llm-pi-ai.providers.<providerId>）→
 *   pi-ai catalog（dist/providers/data/<providerId>.json，按 api 协议段）→
 *   DSH 凭据（apiKeyEnv 环境变量 → .credentials.yaml 同名回退）
 * 解析端点与密钥。catalog 为权威（无网络）；任何一环缺失都抛出带供应商/
 * 模型名的清晰错误，绝不静默降级。
 *
 * 端点优先级：settings.yaml 路由 baseURL 覆盖 > catalog 协议段 baseUrl。
 * 协议：引擎恒走 openai-completions 适配器 → 优先该协议段的模型条目；
 * 模型仅提供其他协议时明确拒绝。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ApiKeySource } from './config.ts'
import { readCredential } from './config.ts'
import { findPiAiDataDir, readConfiguredProviders } from './discovery.ts'

/** Catalog 模型条目（pi-ai provider data 的协议段内模型子集）。 */
export interface PiAiCatalogModel {
  id: string
  name?: string
  api?: string
  baseUrl?: string
  input?: string[]
}

/** pi-ai 引用模式解析结果（每次调用解析）。 */
export interface PiAiResolvedEndpoint {
  /** 引用的 llm-pi-ai.providers 路由 id。 */
  providerId: string
  /** settings.yaml 路由 displayName（可选）。 */
  displayName?: string
  /** 生效线协议（恒 openai-completions——引擎唯一支持的适配器协议）。 */
  api: string
  /** 生效端点：settings.yaml baseURL 覆盖 > catalog 协议段 baseUrl。 */
  baseUrl: string
  /** 生效凭据引用（显式 apiKeyEnv > settings.yaml 路由 apiKeyEnv）。 */
  apiKeyEnv?: string
  /** 解析出的 API key（env → .credentials.yaml 回退；无则空串）。 */
  apiKey: string
  keySource: ApiKeySource
  /** catalog 实证 input 含 image。 */
  visionVerified: boolean
}

/** 读取某供应商的完整 catalog（api 协议段 → 模型 id → 条目）。 */
export function readCatalogProvider(
  providerId: string,
  dataDir?: string,
): Record<string, Record<string, PiAiCatalogModel>> | null {
  const dir = dataDir ?? findPiAiDataDir()
  if (dir === null) return null
  const file = join(dir, `${providerId}.json`)
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, PiAiCatalogModel>>
  } catch {
    return null
  }
}

/** 在全部协议段中查找模型条目（同 id 可多协议共存）。 */
export function findCatalogModelEntries(
  providerId: string,
  modelId: string,
  dataDir?: string,
): PiAiCatalogModel[] {
  const catalog = readCatalogProvider(providerId, dataDir)
  if (catalog === null) return []
  const entries: PiAiCatalogModel[] = []
  for (const models of Object.values(catalog)) {
    for (const model of Object.values(models)) {
      if (model.id === modelId) entries.push(model)
    }
  }
  return entries
}

/** resolvePiAiEndpoint 的入参（settingsFile/dataDir 供测试注入）。 */
export interface PiAiResolveOptions {
  /** llm-pi-ai.providers 路由 id（必填）。 */
  providerId: string
  /** 目标模型 id（必填——引用模式按模型解析端点与模态）。 */
  model: string
  /** 显式 apiKeyEnv（patch config 覆盖；缺省用 settings.yaml 路由的）。 */
  apiKeyEnv?: string
  /** 测试注入：pi-ai catalog 数据目录。 */
  dataDir?: string
  /** 测试注入：settings.yaml 路径。 */
  settingsFile?: string
}

/**
 * 解析 pi-ai 引用模式的端点 + 凭据。任一步骤失败都抛出带供应商/模型名的
 * 清晰错误：
 *   1. providerId 为空 → 错误
 *   2. settings.yaml 无此路由 → 错误（未知 providerId）
 *   3. catalog 缺失 → 错误（无法校验模态/解析端点）
 *   4. 模型不在 catalog → 错误
 *   5. 模型 input 不含 image → 错误（并列出实际模态）
 *   6. 模型仅提供非 openai-completions 协议 → 错误（引擎适配器限制）
 */
export function resolvePiAiEndpoint(options: PiAiResolveOptions): PiAiResolvedEndpoint {
  const { providerId, model } = options
  if (providerId.trim() === '') {
    throw new Error('pi-ai 引用模式缺少 providerId：请指定 settings.yaml 中 llm-pi-ai.providers 的路由 id')
  }
  if (model.trim() === '') {
    throw new Error('pi-ai 引用模式缺少模型：端点与模态按模型从 catalog 解析，必须显式设置 model')
  }
  const configured = readConfiguredProviders(options.settingsFile)
    .find(provider => provider.id === providerId)
  if (configured === undefined) {
    throw new Error(
      `未知供应商 providerId '${providerId}'：settings.yaml 的 llm-pi-ai.providers 中不存在该路由（请检查 settings.yaml 或先在设置卡片里选择该供应商）`,
    )
  }
  const entries = findCatalogModelEntries(providerId, model, options.dataDir)
  if (entries.length === 0) {
    throw new Error(
      `模型 '${model}' 不在供应商 '${providerId}' 的 pi-ai catalog 中（dist/providers/data/${providerId}.json），无法解析端点与校验模态（若该路由是自定义端点，请改用 provider=custom + baseUrl）`,
    )
  }
  // 引擎恒走 openai-completions 适配器 → 优先该协议段；模态以所选协议段为准。
  const entry = entries.find(item => item.api === 'openai-completions') ?? entries[0]!
  const modalities = Array.isArray(entry.input) ? entry.input : []
  if (!modalities.includes('image')) {
    throw new Error(
      `模型 '${model}'（供应商 ${providerId}）不支持图像输入（catalog input: [${modalities.join(', ')}]）——请选择 input 含 image 的视觉模型`,
    )
  }
  if (entry.api !== 'openai-completions') {
    throw new Error(
      `模型 '${model}'（供应商 ${providerId}）仅提供 ${entry.api} 协议端点；DeepEye 引擎当前仅支持 openai-completions（可检查 catalog 是否存在该模型的 OpenAI 兼容协议段）`,
    )
  }
  const trimSlash = (value: string): string => value.trim().replace(/\/+$/, '')
  const baseUrl = trimSlash(configured.baseURL ?? '') || trimSlash(entry.baseUrl ?? '')
  if (baseUrl === '') {
    throw new Error(
      `供应商 '${providerId}' 的模型 '${model}' 无法解析端点：settings.yaml 未配置 baseURL 且 catalog 未提供 baseUrl`,
    )
  }
  const apiKeyEnv = options.apiKeyEnv?.trim() || configured.apiKeyEnv
  const { apiKey, keySource } = resolvePiAiKey(apiKeyEnv)
  return {
    providerId,
    displayName: configured.displayName,
    api: entry.api ?? 'openai-completions',
    baseUrl,
    apiKeyEnv: apiKeyEnv || undefined,
    apiKey,
    keySource,
    visionVerified: true,
  }
}

/** apiKeyEnv → env → .credentials.yaml 回退（keySource 同步报告来源）。 */
export function resolvePiAiKey(apiKeyEnv?: string): { apiKey: string; keySource: ApiKeySource } {
  if (apiKeyEnv !== undefined && apiKeyEnv !== '') {
    const direct = process.env[apiKeyEnv]
    if (direct !== undefined && direct !== '') return { apiKey: direct, keySource: 'apiKeyEnv' }
    const credential = readCredential(apiKeyEnv)
    if (credential !== null) return { apiKey: credential, keySource: 'credentials' }
  }
  return { apiKey: '', keySource: 'none' }
}

/** 只读凭据信息（设置卡片 keySource 展示；不做模型校验）。 */
export function resolvePiAiKeyInfo(options: {
  providerId: string
  /** 显式 apiKeyEnv（patch config 覆盖）。 */
  apiKeyEnv?: string
  /** 测试注入：settings.yaml 路径。 */
  settingsFile?: string
}): { apiKeyEnv?: string; keySource: ApiKeySource } {
  const configured = readConfiguredProviders(options.settingsFile)
    .find(provider => provider.id === options.providerId)
  const apiKeyEnv = options.apiKeyEnv?.trim() || configured?.apiKeyEnv
  const { keySource } = resolvePiAiKey(apiKeyEnv)
  return { apiKeyEnv: apiKeyEnv || undefined, keySource }
}
