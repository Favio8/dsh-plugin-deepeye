/**
 * DeepEye 识图设置卡片（settings.plugin.item）。
 *
 * 官方卡片形态对齐：组件只订阅快照 + 调动作（useDeepeyeCard/edit/resetField/
 * save/discard/refresh/testVision），无直接 fetch。UI 自绘（官方 PluginCard/
 * ValueField 是 settings-plugins 内部件不可 import）：primitives（Button/Input/
 * Pill）+ inline style + --dsw-alias-* token，零 CSS 依赖（与 plugin-console
 * Panel 同法）。
 *
 * 交互：
 * - 模型下拉来自 GET /models 清单，按 backend 分组；选择模型即暂存
 *   model + provider（+ 已知端点 baseUrl）——保存一次写回三键
 * - Key 永不回显：只显示 apiKeySet Pill + keySource 五态徽标
 * - 「测试识图 API」：调 GET /models 做可达性验证（Node half 无测试端点，
 *   清单可达即证明 API 面通；实际识图在会话里用 vision_* 工具验证）
 * - 保存走 staged-save：edit 暂存，save 一次 POST，Node half 回读为权威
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
const introStyle: CSSProperties = {
  margin: 0,
  fontSize: 13,
  lineHeight: '20px',
  color: 'var(--dsw-alias-label-tertiary)',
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

/** 供应商分组展示名：动态发现优先用条目携带的 providerLabel，缺省走映射表，再退回 provider id。 */
const PROVIDER_LABELS: Record<string, string> = {
  custom: '自定义 / OpenAI 兼容',
  openai: 'OpenAI',
  gemini: 'Gemini',
}

function providerGroupLabel(model: VisionCardSnapshot['models'][number]): string {
  return model.providerLabel ?? PROVIDER_LABELS[model.provider] ?? model.provider
}

/**
 * 模型下拉：按 provider 分组（动态发现的 llm-pi-ai.providers 供应商一
 * 组，静态 fallback 按 provider 值归类）。当前选中项由 select value 匹配
 * 高亮；model 不在清单内（自定义模型）时追加原始 id 选项。选择模型即暂存
 * model + provider（+ 已知端点 baseUrl）——「供应商/模型选择即生效」。
 */
function ModelSelect(props: {
  value: string
  models: VisionCardSnapshot['models']
  onChange(id: string): void
}): ReactNode {
  const { value, models, onChange } = props
  const known = models.some((m) => m.id === value)
  const groups = new Map<string, { label: string; models: VisionCardSnapshot['models'] }>()
  for (const model of models) {
    const existing = groups.get(model.provider)
    if (existing === undefined) {
      groups.set(model.provider, { label: providerGroupLabel(model), models: [model] })
    } else {
      existing.models.push(model)
    }
  }
  return (
    <select
      id="deepeye-model"
      style={selectStyle}
      value={known ? value : ''}
      onChange={(e) => { onChange(e.currentTarget.value) }}
    >
      {known ? null : <option value="">{value === '' ? '（未设置——使用供应商默认）' : `${value}（自定义）`}</option>}
      {[...groups.entries()].map(([provider, group]) => (
        <optgroup key={provider} label={group.label}>
          {group.models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.label}{model.free === true ? '（免费）' : ''} — {model.id}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}

/** DeepEye 识图设置卡片主体。 */
export function VisionCard(props: VisionCardProps): ReactNode {
  const snapshot = props.useDeepeyeCard((s) => s)

  // 挂载时读一次配置 + 模型清单（refresh 身份稳定：inject 结果按 entry 缓存）。
  useEffect(() => { void props.refresh() }, [props.refresh])

  const onModelChange = (id: string): void => {
    props.edit('model', id)
    const entry = snapshot.models.find((m) => m.id === id)
    if (entry === undefined) return
    // 选择清单模型 = 供应商 + 端点跟随（可再手改 baseUrl）。
    props.edit('provider', entry.provider)
    if (entry.baseUrl !== '') props.edit('baseUrl', entry.baseUrl)
  }

  const selected = snapshot.selectedModel
  const keyPill = snapshot.apiKeySet
    ? <Pill active>Key 已配置</Pill>
    : <Pill>Key 未配置</Pill>

  return (
    <section style={cardStyle}>
      <div style={headStyle}>
        <h3 style={titleStyle}>DeepEye 识图</h3>
        {keyPill}
      </div>
      <details style={detailsStyle}>
        <summary style={summaryStyle}>
          {selected !== null
            ? `当前模型：${snapshot.fields.model.text}（${selected.providerLabel ?? selected.provider}）`
            : `当前模型：${snapshot.fields.model.text || '（未设置）'}`}
        </summary>
        <p style={introStyle}>
        视觉后端配置：模型/供应商选择与字段编辑经「保存」一次写回 profile patch
        层，配置 HMR 实时生效（{snapshot.profile ?? 'web'} profile）。
      </p>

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
          {/* Key 来源诊断（五态；key 值永不回显） */}
          <div style={fieldStyle}>
            <label style={fieldLabelStyle}>API Key 来源</label>
            <div style={rowStyle}>
              <Pill>{snapshot.keySourceLabel}</Pill>
              <span style={hintStyle}>
                {snapshot.keySource === 'none'
                  ? '未检测到有效 Key——识图调用会失败。可在下方配置 apiKeyEnv。'
                  : 'Key 值仅存于服务端（配置/环境变量/DSH 凭据文件），此处永不回显。'}
              </span>
            </div>
          </div>

          {/* 模型选择（清单按供应商分组） */}
          <div style={fieldStyle}>
            <label style={fieldLabelStyle} htmlFor="deepeye-model">视觉模型</label>
            <ModelSelect value={snapshot.fields.model.text} models={snapshot.models} onChange={onModelChange} />
            {selected !== null ? (
              <span style={hintStyle}>
                供应商 {selected.providerLabel ?? selected.provider} · 端点 {selected.baseUrl || '（自托管，需填 baseUrl）'}
                {selected.free === true ? ' · 免费档' : ''}
                {selected.notes !== undefined ? ` · ${selected.notes}` : ''}
              </span>
            ) : (
              <span style={hintStyle}>当前模型不在清单内（自定义/自托管）。</span>
            )}
            {snapshot.modelsSource !== null ? (
              <span style={hintStyle}>
                清单来源：{snapshot.modelsSource === 'discovery' ? '动态发现（本地已配置供应商 llm-pi-ai.providers）' : '静态 fallback（未发现已配置供应商的多模态模型）'}
              </span>
            ) : null}
          </div>

          {/* 非原生供应商落盘说明（服务端 providerNote，保存后出现） */}
          {snapshot.providerNote !== null ? (
            <p style={snapshot.providerInfo?.kind === 'unknown' ? errorStyle : hintStyle}>{snapshot.providerNote}</p>
          ) : null}

          {/* 接口地址 */}
          <div style={fieldStyle}>
            <label style={fieldLabelStyle} htmlFor="deepeye-base-url">接口地址 baseUrl</label>
            <Input
              id="deepeye-base-url"
              value={snapshot.fields.baseUrl.text}
              placeholder="https://…（留空使用供应商默认）"
              onChange={(e) => { props.edit('baseUrl', e.target.value) }}
            />
          </div>

          {/* Key 环境变量名 */}
          <div style={fieldStyle}>
            <label style={fieldLabelStyle} htmlFor="deepeye-api-key-env">Key 环境变量名 apiKeyEnv</label>
            <Input
              id="deepeye-api-key-env"
              value={snapshot.fields.apiKeyEnv.text}
              placeholder="如 OPENCODE_GO_API_KEY（留空按供应商默认）"
              onChange={(e) => { props.edit('apiKeyEnv', e.target.value) }}
            />
            <span style={hintStyle}>
              环境变量未设时，同名凭据会回退到 $DSH_HOME/.credentials.yaml。
            </span>
          </div>

          {/* 最大输出 Token */}
          <div style={fieldStyle}>
            <label style={fieldLabelStyle} htmlFor="deepeye-max-tokens">最大输出 Token</label>
            <Input
              id="deepeye-max-tokens"
              value={snapshot.fields.maxTokens.text}
              inputMode="numeric"
              placeholder="4096"
              onChange={(e) => { props.edit('maxTokens', e.target.value) }}
            />
            {snapshot.fields.maxTokens.invalid ? <span style={errorStyle}>必须是数字。</span> : null}
          </div>

          {/* 测试识图 API（可达性验证） */}
          <div style={fieldStyle}>
            <div style={rowStyle}>
              <Button
                size="sm"
                variant="outline"
                disabled={snapshot.test.state === 'running'}
                onClick={() => { void props.testVision() }}
              >
                {snapshot.test.state === 'running' ? '测试中…' : '测试识图 API'}
              </Button>
              {snapshot.test.state === 'ok' ? <span style={successStyle}>{snapshot.test.text}</span> : null}
              {snapshot.test.state === 'error' ? <span style={errorStyle}>{snapshot.test.text}</span> : null}
            </div>
          </div>

          {/* 操作消息 */}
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
