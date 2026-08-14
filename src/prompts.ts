/**
 * Default prompts for each vision tool.
 *
 * These prompts are tuned for maximum information extraction from
 * vision models. They can be overridden per-call via tool arguments.
 */

export const DESCRIBE_PROMPT = `分析这张图片，按以下维度分点描述：
1. 布局结构：各元素的位置关系和层级
2. 主要元素：具体列出每个元素及其文字内容
3. 颜色与样式：背景色、文字色、关键配色
4. 潜在问题：如有遮挡、重叠、对齐异常、内容缺失等`

export const OCR_PROMPT = '提取图片中所有文字，保持排版，不加描述。'

export const CLIPBOARD_DESCRIBE_PROMPT = `分析这张截图的内容：画面元素、界面文字、布局结构；如有异常（遮挡、错位、乱码、空白）请指出。`

export const PASTE_DESCRIBE_PROMPT = `用户粘贴了一张图片。请详细描述图片内容：画面元素、界面文字、布局结构；如有异常（遮挡、错位、乱码、空白）也请指出。你的描述将作为该图片的替代文本提供给纯文本模型，请尽量完整、客观。`

export const LAYOUT_BASIC_PROMPT = `分析这张 UI 截图的布局结构，返回 JSON。只返回 JSON，不加任何说明文字。
JSON 格式：
{"layout_type": "布局类型", "summary": "一句话描述", "elements": [{"type": "元素类型", "text": "文本内容", "position": {"x": 0, "y": 0, "width": 0, "height": 0}, "children": []}]}
位置坐标用百分比 0-100。元素类型：nav/button/text/image/input/link/icon/card/container/list。`

export const LAYOUT_DETAILED_EXTRA = `
额外为元素返回 styles 字段：{"background_color": "#hex", "text_color": "#hex", "font_size": "14px", "border_radius": "8px", "padding": "12px"}。`
