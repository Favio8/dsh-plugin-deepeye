/**
 * DeepEye 识图设置卡片（settings.plugin.item）。
 *
 * 官方卡片形态对齐：组件只订阅快照 + 调动作（useDeepeyeCard/edit/resetField/
 * save/discard/refresh/testVision），无直接 fetch。UI 自绘（官方 PluginCard/
 * ValueField 是 settings-plugins 内部件不可 import）：primitives（Button/Input/
 * Pill）+ inline style + --dsw-alias-* token，零 CSS 依赖。
 *
 * 两种显式模式（由供应商选择决定，无隐式回退）：
 * - 引用模式（默认入口）：供应商下拉 = 动态发现已配置供应商；选中后隐藏
 *   baseUrl/apiKey，保存写 {provider:'pi-ai', providerId, model, maxTokens}，
 *   一行说明「端点/凭据跟随模型页配置」
 * - 自定义模式（显式入口）：下拉底部「自定义端点…」；选中后显示 baseUrl
 *   （必填）+ API Key 直接输入（password，可留空），模型为文本输入
 *   （placeholder 常见备选），保存写 {provider:'custom', baseUrl, apiKey,
 *   model, maxTokens}
 * - 「测试接口」：POST /test 轻量可达性探测（状态码 + 延迟），失败显示服务端原因
 * - 文案瘦身 + 无静默失败：保存/加载/测试/keySource=none 全部可见反馈
 */
import { useEffect } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { Button, Input, Pill } from '@deepseek-ai/dsh-client-ui-primitives'
import type { VisionCardSnapshot } from './controller.ts'

/** 卡片动作面（渲染机把 inject 的 hooks 源变换为 use<Name> selector）。 */
export interface VisionCardProps {
  useDeepeyeCard: (selector: (snapshot: VisionCardSnapshot) => VisionCardSnapshot) => VisionCardSnapshot
  edit(field: string, text: string): void
  resetField(field: string): void
  save(): Promise<void>
  discard(): void
  refresh(): Promise<void>
  testVision(): Promise<void>
}

/* ---- 官方设置卡片设计语言（--dsw-alias-* token，对齐 PluginCard/ValueField） ---- */
const cardStyle: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 12,
  padding: '14px 16px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  color: 'var(--dsw-alias-label-primary)',
}
const headStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 10 }
const titleStyle: CSSProperties = {
  margin: 0,
  flex: 1,
  fontSize: 15,
  lineHeight: '22px',
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}
const fieldStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 }
const fieldLabelStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: '18px',
  fontWeight: 500,
  color: 'var(--dsw-alias-label-secondary)',
}
const hintStyle: CSSProperties = {
  margin: 0,
  fontSize: 12,
  lineHeight: '18px',
  color: 'var(--dsw-alias-label-tertiary)',
}
const errorStyle: CSSProperties = {
  margin: 0,
  fontSize: 12,
  lineHeight: '18px',
  color: 'var(--dsw-alias-state-error-primary)',
}
const successStyle: CSSProperties = {
  margin: 0,
  fontSize: 12,
  lineHeight: '18px',
  color: 'var(--dsw-alias-state-success-primary)',
}
const selectStyle: CSSProperties = {
  background: 'var(--dsw-alias-bg-module-platform)',
  color: 'var(--dsw-alias-label-primary)',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 8,
  padding: '6px 10px',
  fontSize: 13,
  lineHeight: '20px',
  font: 'inherit',
  maxWidth: 480,
}
const actionsStyle: CSSProperties = { display: 'flex', justifyContent: 'flex-end', gap: 8 }
const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }
const detailsStyle: CSSProperties = { marginTop: 2 }
const summaryStyle: CSSProperties = {
  cursor: 'pointer',
  fontSize: 13,
  lineHeight: '20px',
  color: 'var(--dsw-alias-label-secondary)',
  userSelect: 'none',
}

/** 原生供应商 id（不作为卡片选项；在模型页配置后自然进入动态清单）。 */
const NATIVE_PROVIDERS = new Set(['openai', 'gemini'])
/** 自定义模式在供应商下拉中的显式入口值。 */
const CUSTOM_OPTION = 'custom'

interface ProviderEntry {
  id: string
  label: string
}

/**
 * 供应商选项 = 动态发现的已配置供应商（models 中 provider 为路由 id 的条目）
 * + 显式「自定义端点…」入口。当前生效 providerId 不在清单时追加原值
 * （如路由已删除）；旧版原生配置（openai/gemini 等）显示占位，需显式重选。
 */
function buildProviders(
  models: VisionCardSnapshot['models'],
  providerText: string,
  providerIdText: string,
): { entries: ProviderEntry[]; selected: string } {
  const entries = new Map<string, ProviderEntry>()
  for (const model of models) {
    if (model.provider === 'custom' || NATIVE_PROVIDERS.has(model.provider)) continue
    if (!entries.has(model.provider)) {
      entries.set(model.provider, { id: model.provider, label: model.providerLabel ?? model.provider })
    }
  }
  const selected = providerText === 'pi-ai' ? providerIdText : providerText === 'custom' ? CUSTOM_OPTION : ''
  if (selected !== '' && selected !== CUSTOM_OPTION && !entries.has(selected)) {
    entries.set(selected, { id: selected, label: `${selected}（未配置）` })
  }
  return { entries: [...entries.values()], selected }
}

/** DeepEye 识图设置卡片主体。 */
export function VisionCard(props: VisionCardProps): ReactNode {
  const snapshot = props.useDeepeyeCard((s) => s)

  // 挂载时读一次配置 + 模型清单（refresh 身份稳定：inject 结果按 entry 缓存）。
  useEffect(() => { void props.refresh() }, [props.refresh])

  const { entries, selected: selectedProvider } = buildProviders(
    snapshot.models,
    snapshot.fields.provider.text,
    snapshot.fields.providerId.text,
  )
  const customMode = selectedProvider === CUSTOM_OPTION
  const referenceMode = selectedProvider !== '' && !customMode
  const filteredModels = selectedProvider === '' ? [] : snapshot.models.filter((m) => m.provider === selectedProvider)

  const onProviderChange = (id: string): void => {
    if (id === CUSTOM_OPTION) {
      // 自定义模式（显式入口）：provider='custom'，显示 baseUrl/apiKeyEnv。
      props.edit('provider', 'custom')
      props.edit('providerId', '')
    } else {
      // 引用模式：provider='pi-ai' + providerId（端点/凭据运行时解析）；
      // 清 baseUrl/apiKeyEnv 草稿，防引用保存误带自定义载荷。
      props.edit('provider', 'pi-ai')
      props.edit('providerId', id)
      props.resetField('baseUrl')
      props.resetField('apiKey')
    }
    props.edit('model', '')
  }

  const onModelChange = (id: string): void => {
    props.edit('model', id)
  }

  const modelText = snapshot.fields.model.text
  const modelKnown = filteredModels.some((m) => m.id === modelText)
  const currentLabel = snapshot.fields.provider.text === 'pi-ai'
    ? `引用 ${snapshot.fields.providerId.text || '—'}`
    : snapshot.fields.provider.text === 'custom'
      ? '自定义端点'
      : snapshot.fields.provider.text || '默认'

  return (
    <section style={cardStyle}>
      <div style={headStyle}>
        <h3 style={titleStyle}>DeepEye 识图</h3>
      </div>
      <details style={detailsStyle}>
        <summary style={summaryStyle}>
          当前模型：{modelText || '（未设置）'} · {currentLabel}
        </summary>

        {snapshot.loading ? (
          <p style={hintStyle}>加载中…</p>
        ) : !snapshot.available ? (
          <>
            <p style={errorStyle}>{snapshot.message ?? '无法连接设置 API'}</p>
            <div style={rowStyle}>
              <Button size="sm" variant="outline" onClick={() => { void props.refresh() }}>重试</Button>
            </div>
          </>
        ) : (
          <>
            {/* Key 来源（key 值永不回显；未配置时醒目警告） */}
            <div style={fieldStyle}>
              <label style={fieldLabelStyle}>Key 来源</label>
              <div style={rowStyle}>
                <Pill>{snapshot.keySourceLabel}</Pill>
                {snapshot.keySource === 'none' ? (
                  <span style={errorStyle}>未检测到有效 Key——识图调用会失败</span>
                ) : null}
              </div>
            </div>

            {/* 供应商（已配置供应商 + 显式「自定义端点…」入口；两级选择第一级） */}
            <div style={fieldStyle}>
              <label style={fieldLabelStyle} htmlFor="deepeye-provider">供应商</label>
              <select
                id="deepeye-provider"
                style={selectStyle}
                value={selectedProvider}
                onChange={(e) => { onProviderChange(e.currentTarget.value) }}
              >
                {selectedProvider === '' ? <option value="">（未选择——请选择已配置供应商或自定义端点）</option> : null}
                {entries.map((entry) => (
                  <option key={entry.id} value={entry.id}>{entry.label}</option>
                ))}
                <option value={CUSTOM_OPTION}>自定义端点…</option>
              </select>
              {entries.length === 0 ? (
                <span style={hintStyle}>未发现已配置供应商，可在模型页配置或使用自定义端点。</span>
              ) : null}
            </div>

            {/* 模型（两级选择第二级：引用模式 = 供应商视觉模型下拉；自定义模式 = 文本输入） */}
            <div style={fieldStyle}>
              <label style={fieldLabelStyle} htmlFor="deepeye-model">模型</label>
              {customMode ? (
                <Input
                  id="deepeye-model"
                  value={modelText}
                  placeholder="如 glm-4v-flash"
                  onChange={(e) => { props.edit('model', e.target.value) }}
                />
              ) : (
                <select
                  id="deepeye-model"
                  style={selectStyle}
                  value={modelText}
                  onChange={(e) => { onModelChange(e.currentTarget.value) }}
                >
                  {modelKnown || modelText === '' ? (
                    <option value="">（未设置——使用供应商默认）</option>
                  ) : (
                    <option value={modelText}>{modelText}（自定义）</option>
                  )}
                  {filteredModels.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.label}{model.free === true ? '（免费）' : ''}
                    </option>
                  ))}
                </select>
              )}
              {referenceMode && filteredModels.length === 0 ? (
                <span style={hintStyle}>该供应商暂无视觉模型。</span>
              ) : null}
            </div>

            {/* 引用模式说明（一行） */}
            {referenceMode ? (
              <p style={hintStyle}>
                端点/凭据跟随模型页配置（llm-pi-ai.providers.{selectedProvider}），改配置即生效
              </p>
            ) : null}

            {/* 自定义模式字段（显式入口才显示） */}
            {customMode ? (
              <>
                <div style={fieldStyle}>
                  <label style={fieldLabelStyle} htmlFor="deepeye-base-url">接口地址</label>
                  <Input
                    id="deepeye-base-url"
                    value={snapshot.fields.baseUrl.text}
                    placeholder="https://…（必填）"
                    onChange={(e) => { props.edit('baseUrl', e.target.value) }}
                  />
                  {snapshot.fields.baseUrl.text.trim() === '' ? <span style={errorStyle}>接口地址必填。</span> : null}
                </div>
                <div style={fieldStyle}>
                  <label style={fieldLabelStyle} htmlFor="deepeye-api-key">API Key</label>
                  <Input
                    id="deepeye-api-key"
                    type="password"
                    value={snapshot.fields.apiKey.text}
                    placeholder="sk-…（可留空：走 DEEPEYE_API_KEY 或凭据链）"
                    onChange={(e) => { props.edit('apiKey', e.target.value) }}
                  />
                </div>
              </>
            ) : null}

            {/* 非原生供应商落盘说明（服务端 providerNote，保存后出现） */}
            {snapshot.providerNote !== null ? (
              <p style={snapshot.providerInfo?.kind === 'unknown' ? errorStyle : hintStyle}>{snapshot.providerNote}</p>
            ) : null}

            {/* 最大输出 Token */}
            <div style={fieldStyle}>
              <label style={fieldLabelStyle} htmlFor="deepeye-max-tokens">最大 Token</label>
              <Input
                id="deepeye-max-tokens"
                value={snapshot.fields.maxTokens.text}
                inputMode="numeric"
                placeholder="4096"
                onChange={(e) => { props.edit('maxTokens', e.target.value) }}
              />
              {snapshot.fields.maxTokens.invalid ? <span style={errorStyle}>必须是数字。</span> : null}
            </div>

            {/* 测试接口（轻量可达性探测） */}
            <div style={fieldStyle}>
              <div style={rowStyle}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={snapshot.test.state === 'running'}
                  onClick={() => { void props.testVision() }}
                >
                  {snapshot.test.state === 'running' ? '测试中…' : '测试接口'}
                </Button>
                {snapshot.test.state === 'ok' ? <span style={successStyle}>{snapshot.test.text}</span> : null}
                {snapshot.test.state === 'error' ? <span style={errorStyle}>{snapshot.test.text}</span> : null}
              </div>
            </div>

            {/* 操作消息（保存/加载结果，服务端错误原文） */}
            {snapshot.message !== null ? (
              <p style={snapshot.failed ? errorStyle : successStyle}>{snapshot.message}</p>
            ) : null}

            {/* 动作行：放弃 / 保存 */}
            <div style={actionsStyle}>
              <Button
                size="sm"
                variant="outline"
                disabled={(!snapshot.dirty && !snapshot.failed) || snapshot.saving}
                onClick={() => { props.discard() }}
              >
                放弃
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!snapshot.dirty || snapshot.invalid || snapshot.saving}
                onClick={() => { void props.save() }}
              >
                {snapshot.saving ? '保存中…' : '保存'}
              </Button>
            </div>
          </>
        )}
      </details>
    </section>
  )
}
