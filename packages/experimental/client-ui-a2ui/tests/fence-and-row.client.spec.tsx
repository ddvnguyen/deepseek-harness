// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { A2uiFenceLayer } from '../src/client/fence.tsx'
import { A2uiToolRow } from '../src/client/tool-row.tsx'
import type { A2uiSteerFace } from '../src/client/steer.ts'

const t = makeTranslate(en)
afterEach(() => { cleanup() })

const validBody = JSON.stringify({
  messages: [
    { createSurface: { surfaceId: 'fence' } },
    {
      updateComponents: {
        surfaceId: 'fence',
        components: [
          { id: 'root', component: 'Column', children: ['text', 'button'] },
          { id: 'text', component: 'Text', text: 'Settled surface' },
          {
            id: 'button',
            component: 'Button',
            label: 'Run',
            action: { event: { name: 'run', context: { from: 'fence' } } },
          },
        ],
      },
    },
  ],
})

function fenceProps(overrides: Partial<ComponentProps<typeof A2uiFenceLayer>> = {}) {
  return {
    code: validBody,
    streaming: false,
    children: <pre data-testid="fallback">raw source</pre>,
    steer: vi.fn<A2uiSteerFace['steer']>(async () => ({ ok: true, mode: 'queue' })),
    t,
    ...overrides,
  } as ComponentProps<typeof A2uiFenceLayer>
}

describe('A2uiFenceLayer', () => {
  it('keeps the code block while the fence is streaming', () => {
    render(<A2uiFenceLayer {...fenceProps({ streaming: true })} />)
    expect(screen.getByTestId('fallback')).toBeTruthy()
    expect(screen.queryByText('Settled surface')).toBeNull()
  })

  it('falls back to the code block on malformed or uncatalogued payloads', async () => {
    const { rerender } = render(<A2uiFenceLayer {...fenceProps({ code: '{not json' })} />)
    expect(screen.getByTestId('fallback')).toBeTruthy()
    rerender(<A2uiFenceLayer {...fenceProps({
      code: JSON.stringify({
        messages: [
          { createSurface: { surfaceId: 'bad' } },
          { updateComponents: { surfaceId: 'bad', components: [{ id: 'root', component: 'Evil' }] } },
        ],
      }),
    })} />)
    expect(screen.getByTestId('fallback')).toBeTruthy()
    expect(screen.queryByText('Settled surface')).toBeNull()
  })

  it('renders a settled surface and steers the session on Button click', async () => {
    const props = fenceProps()
    render(<A2uiFenceLayer {...props} />)
    expect(await screen.findByText('Settled surface')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => { expect(props.steer).toHaveBeenCalledTimes(1) })
    expect(vi.mocked(props.steer).mock.calls[0]?.[0]).toMatchObject({ name: 'run', surfaceId: 'fence', context: { from: 'fence' } })
    expect(await screen.findByText(en['steer.queued'])).toBeTruthy()
  })

  it('shows a visible error when steering is refused', async () => {
    const props = fenceProps({ steer: vi.fn(async () => ({ ok: false as const, message: 'not open' })) })
    render(<A2uiFenceLayer {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
  })
})

function argsOf(record: Record<string, unknown>) {
  return {
    value: (key: string) => record[key],
    text: (key: string) => typeof record[key] === 'string' ? record[key] : undefined,
  }
}

function rowProps(phase: 'preparing' | 'start' | 'result', overrides: Record<string, unknown> = {}) {
  const block = {
    args: argsOf({ messages: (JSON.parse(validBody) as { messages: unknown }).messages, title: 'Evidence' }),
    isError: false,
    content: [{ type: 'text', text: '{"surfaceId":"fence","components":2}' }],
  }
  const props = {
    phase,
    block,
    steer: vi.fn<A2uiSteerFace['steer']>(async () => ({ ok: true, mode: 'steer' })),
    t,
    ...overrides,
  }
  return props as ComponentProps<typeof A2uiToolRow>
}

describe('A2uiToolRow', () => {
  it('shows compact status while preparing and running', () => {
    const { rerender } = render(<A2uiToolRow {...rowProps('preparing')} />)
    expect(screen.getByText(en['tool.preparing'])).toBeTruthy()
    rerender(<A2uiToolRow {...rowProps('start')} />)
    expect(screen.getByText(/Evidence/)).toBeTruthy()
  })

  it('renders the validated surface on result and steers on click', async () => {
    const props = rowProps('result')
    render(<A2uiToolRow {...props} />)
    expect(await screen.findByText('Settled surface')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => { expect(props.steer).toHaveBeenCalledTimes(1) })
    expect(await screen.findByText(en['steer.steered'])).toBeTruthy()
  })

  it('shows the recorded tool error and invalid payload diagnostics', () => {
    const error = rowProps('result', {
      block: { args: argsOf({ messages: [] }), isError: true, content: [{ type: 'text', text: 'untrusted-component: Chart' }] },
    })
    const { rerender } = render(<A2uiToolRow {...error} />)
    expect(screen.getByRole('alert').textContent).toContain('untrusted-component')
    rerender(<A2uiToolRow {...rowProps('result', { block: { args: argsOf({ messages: [] }), isError: false, content: [] } })} />)
    expect(screen.getByRole('alert').textContent).toContain(en['tool.invalid'])
  })
})
