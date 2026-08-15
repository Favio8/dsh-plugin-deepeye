/**
 * dsh-plugin-deepeye client half —— 设置页「插件 → 可配置」tab 内的 DeepEye
 * 识图设置卡片。
 *
 * 挂载点：官方 settings-plugins 的 configurable tab 声明了
 * `settings.plugin.item` 列表槽（scope root）并 renderSlot 渲染——第三方可
 * 配置插件的卡片应注册在这里，而不是再注册一个顶层 settings.section（那会
 * 让设置页导航出现重复 tab）。与官方 BashCard/AgentLoopCard 同槽同形态。
 *
 * 构建：tsdown 双段之一（见 tsdown.config.ts），CJS +
 * window.__ModuleLoader__.load({id, factory}) 包裹，输出 lib/index.js。
 * 运行期依赖（react / dsh-client-ui-primitives / react-jsx runtime）由 web
 * 组合的 client 闭包提供，external 不打包。
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import { createVisionCardController } from './controller.ts'
import { VisionCard } from './VisionCard.tsx'

/** Cordis 插件名（client fiber）。 */
export const name = 'deepeye-vision-card'

/** 需要 slots（settings.plugin.item 列表槽，由官方 settings-plugins 声明）。 */
export const inject = ['slots']

/**
 * 注册 DeepEye 设置卡片：双参 register（desc + React 组件），desc.inject
 * 返回 controller 动作面（hooks 源 → useDeepeyeCard selector）。controller
 * 即 inject 面本体（工厂返回它），身份稳定，注入缓存按 entry 生效一次。
 */
export function apply(ctx: ClientContext): void {
  const controller = createVisionCardController()
  ctx.effect(() => ctx.slots.inject('settings.plugin.item', () =>
    ctx.slots.register({
      name: 'settings.plugin.item',
      id: 'deepeye-vision',
      order: 30,
      label: () => 'DeepEye 识图',
      inject: () => controller,
    }, VisionCard),
  ), 'deepeye-vision: settings card')
}
