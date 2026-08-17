import { describe, expect, it } from 'vitest'
import { extractLayoutJson } from '../src/layout.ts'

describe('extractLayoutJson', () => {
  const valid = {
    layout_type: 'flex',
    summary: '侧边栏 + 主内容',
    elements: [{ type: 'container', text: '', position: { x: 0, y: 0, width: 20, height: 100 } }],
  }

  it('parses bare JSON output', () => {
    expect(extractLayoutJson(JSON.stringify(valid))).toEqual(valid)
  })

  it('parses JSON inside a json-fenced code block', () => {
    const text = `分析结果如下：\n\`\`\`json\n${JSON.stringify(valid)}\n\`\`\`\n以上。`
    expect(extractLayoutJson(text)).toEqual(valid)
  })

  it('parses JSON inside an unfenced code block', () => {
    const text = `\`\`\`\n${JSON.stringify(valid)}\n\`\`\``
    expect(extractLayoutJson(text)).toEqual(valid)
  })

  it('parses JSON wrapped in prose with surrounding braces', () => {
    const text = `返回：{ "layout_type": "grid", "summary": "测试", "elements": [] } 结束`
    expect(extractLayoutJson(text)).toEqual({
      layout_type: 'grid',
      summary: '测试',
      elements: [],
    })
  })

  it('handles nested objects via balanced scanning', () => {
    const deep = { a: { b: { c: [1, 2, { d: 'x' }] } }, e: 'nested' }
    const text = `  ${JSON.stringify(deep)}  `
    expect(extractLayoutJson(text)).toEqual(deep)
  })

  it('throws a layout VisionError with a snippet when nothing parses', () => {
    try {
      extractLayoutJson('模型拒绝输出 JSON，只说了抱歉。')
      expect.unreachable('should have thrown')
    } catch (error) {
      expect(error).toMatchObject({ code: 'layout' })
      expect((error as Error).message).toContain('模型拒绝输出 JSON')
    }
  })
})
