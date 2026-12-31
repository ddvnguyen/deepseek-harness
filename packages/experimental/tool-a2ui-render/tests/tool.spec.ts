import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import Skills from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { describe, expect, it, onTestFinished } from 'vitest'
import * as toolA2uiRender from '../src/index.ts'

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Skills)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(toolA2uiRender)
  const call = (args: unknown) => executeToolFixture(ctx, {
    name: 'a2ui_render',
    arguments: args,
    callId: brandString<ToolCallId>('a2ui-call'),
    signal: new AbortController().signal,
  })
  return { ctx, call }
}

const messages = [
  { createSurface: { surfaceId: 'demo' } },
  { updateComponents: { surfaceId: 'demo', components: [{ id: 'root', component: 'Text', text: 'Hi' }] } },
]

describe('a2ui_render tool', () => {
  it('registers the bundled a2ui-ui skill', async () => {
    const { ctx } = await setup()
    expect((await ctx.skills.list()).map(skill => skill.name)).toContain('a2ui-ui')
    const skill = await ctx.skills.get('a2ui-ui', { signal: new AbortController().signal })
    expect(skill!.content).toContain('# A2UI UI surfaces')
  })

  it('registers the tool and summarizes a valid surface', async () => {
    const { ctx, call } = await setup()
    const result = await call({ title: 'Demo', messages })
    expect(result.isError).toBe(false)
    const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('')
    expect(JSON.parse(text)).toEqual({ surfaceId: 'demo', components: 1 })
    expect(ctx.tools.get('a2ui_render')?.presentCall?.({ title: 'Demo', messages })).toEqual({
      card: 'generic',
      title: 'a2ui_render',
      rawInput: { title: 'Demo', messages },
    })
  })

  it('rejects uncatalogued components before render', async () => {
    const { call } = await setup()
    const result = await call({
      messages: [
        { createSurface: { surfaceId: 'demo' } },
        { updateComponents: { surfaceId: 'demo', components: [{ id: 'root', component: 'Chart' }] } },
      ],
    })
    expect(result.isError).toBe(true)
    const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('')
    expect(text).toContain('untrusted-component')
  })

  it('rejects an untrusted catalog id and non-array messages', async () => {
    const { call } = await setup()
    const foreign = await call({
      messages: [{ createSurface: { surfaceId: 'demo', catalogId: 'https://evil.example/catalog.json' } }],
    })
    expect(foreign.isError).toBe(true)
    const badShape = await call({ messages: 'nope' })
    expect(badShape.isError).toBe(true)
  })

  it('rejects non-string component names and accepts updateComponents before createSurface', async () => {
    const { call } = await setup()
    const badName = await call({
      messages: [
        { createSurface: { surfaceId: 'demo' } },
        { updateComponents: { surfaceId: 'demo', components: [{ id: 'root', component: 42 }] } },
      ],
    })
    expect(badName.isError).toBe(true)
    const badText = badName.content.filter(item => item.type === 'text').map(item => item.text).join('')
    expect(badText).toContain('untrusted-component')
    const reordered = await call({
      messages: [
        { updateComponents: { surfaceId: 'demo', components: [{ id: 'root', component: 'Text', text: 'Hi' }] } },
        { createSurface: { surfaceId: 'demo' } },
      ],
    })
    expect(reordered.isError).toBe(false)
    const text = reordered.content.filter(item => item.type === 'text').map(item => item.text).join('')
    expect(JSON.parse(text)).toEqual({ surfaceId: 'demo', components: 1 })
  })
})
