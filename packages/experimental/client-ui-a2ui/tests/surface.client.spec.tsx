// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateA2uiValue, type A2uiUserAction } from '../src/types.ts'
import { A2uiSurfaceView } from '../src/client/surface.tsx'

afterEach(() => { cleanup() })

function payloadOf(messages: unknown[]) {
  const validated = validateA2uiValue({ messages })
  if (!validated.ok) throw new Error(validated.diagnosis.message)
  return validated.payload
}

describe('A2uiSurfaceView', () => {
  it('renders catalogued read-only components', async () => {
    const payload = payloadOf([
      { createSurface: { surfaceId: 'report' } },
      {
        updateComponents: {
          surfaceId: 'report',
          components: [
            { id: 'root', component: 'Column', children: ['title', 'table'] },
            { id: 'title', component: 'Text', text: 'Acceptance evidence' },
            {
              id: 'table',
              component: 'AcEvidenceReport',
              title: 'Criteria',
              items: [{ id: 'AC-1', status: 'passed', command: 'pnpm test', output: 'ok' }],
            },
          ],
        },
      },
    ])
    render(<A2uiSurfaceView payload={payload} sourceKey="read-only" />)
    expect(await screen.findByText('Acceptance evidence')).toBeTruthy()
    expect(screen.getByText('AC-1')).toBeTruthy()
    expect(screen.getByText('passed')).toBeTruthy()
  })

  it('dispatches Button events as structured user actions', async () => {
    const onAction = vi.fn<(action: A2uiUserAction) => void>()
    const payload = payloadOf([
      { createSurface: { surfaceId: 'actions' } },
      {
        updateComponents: {
          surfaceId: 'actions',
          components: [
            { id: 'root', component: 'Column', children: ['go'] },
            {
              id: 'go',
              component: 'Button',
              label: 'Approve',
              variant: 'primary',
              action: { event: { name: 'approve', context: { step: 2 } } },
            },
          ],
        },
      },
    ])
    render(<A2uiSurfaceView payload={payload} sourceKey="actions" onAction={onAction} />)
    const button = await screen.findByRole('button', { name: 'Approve' })
    fireEvent.click(button)
    await waitFor(() => { expect(onAction).toHaveBeenCalledTimes(1) })
    expect(onAction.mock.calls[0]?.[0]).toMatchObject({
      name: 'approve',
      surfaceId: 'actions',
      sourceComponentId: 'go',
      context: { step: 2 },
    })
  })

  it('renders data-bound Form controls, reflects edits and submits their values', async () => {
    const onAction = vi.fn<(action: A2uiUserAction) => void>()
    const payload = payloadOf([
      { createSurface: { surfaceId: 'form' } },
      {
        updateDataModel: {
          surfaceId: 'form',
          path: '/form',
          value: { note: 'hello', env: 'staging', notify: true },
        },
      },
      {
        updateComponents: {
          surfaceId: 'form',
          components: [
            {
              id: 'root',
              component: 'Form',
              child: 'fields',
              submitLabel: 'Send',
              action: {
                event: {
                  name: 'submit',
                  context: {
                    note: { '@path': '/form/note' },
                    env: { '@path': '/form/env' },
                    notify: { '@path': '/form/notify' },
                  },
                },
              },
            },
            { id: 'fields', component: 'Column', children: ['note', 'env', 'notify'] },
            { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/form/note' } },
            {
              id: 'env',
              component: 'Select',
              label: 'Environment',
              value: { '@path': '/form/env' },
              options: [{ label: 'Staging', value: 'staging' }, { label: 'Production', value: 'production' }],
            },
            { id: 'notify', component: 'Checkbox', label: 'Notify', value: { '@path': '/form/notify' } },
          ],
        },
      },
    ])
    render(<A2uiSurfaceView payload={payload} sourceKey="form" onAction={onAction} />)
    const note = await screen.findByLabelText('Note') as HTMLInputElement
    expect(note.value).toBe('hello')
    fireEvent.change(note, { target: { value: 'updated' } })
    await waitFor(() => { expect(note.value).toBe('updated') })
    const env = screen.getByLabelText('Environment') as HTMLSelectElement
    expect(env.value).toBe('staging')
    fireEvent.change(env, { target: { value: 'production' } })
    await waitFor(() => { expect(env.value).toBe('production') })
    const notify = screen.getByLabelText('Notify') as HTMLInputElement
    expect(notify.checked).toBe(true)
    fireEvent.click(notify)
    await waitFor(() => { expect(notify.checked).toBe(false) })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => { expect(onAction).toHaveBeenCalledTimes(1) })
    expect(onAction.mock.calls[0]?.[0]).toMatchObject({
      name: 'submit',
      surfaceId: 'form',
      sourceComponentId: 'root',
      context: { note: 'updated', env: 'production', notify: false },
    })
  })

  it('keeps literal-valued controls editable through local fallback state', async () => {
    const payload = payloadOf([
      { createSurface: { surfaceId: 'literal' } },
      {
        updateComponents: {
          surfaceId: 'literal',
          components: [
            { id: 'root', component: 'Column', children: ['note', 'env', 'notify'] },
            { id: 'note', component: 'TextField', label: 'Note', value: 'hello' },
            {
              id: 'env',
              component: 'Select',
              label: 'Environment',
              value: 'staging',
              options: [{ label: 'Staging', value: 'staging' }, { label: 'Production', value: 'production' }],
            },
            { id: 'notify', component: 'Checkbox', label: 'Notify', value: true },
          ],
        },
      },
    ])
    render(<A2uiSurfaceView payload={payload} sourceKey="literal" />)
    const note = await screen.findByLabelText('Note') as HTMLInputElement
    expect(note.value).toBe('hello')
    fireEvent.change(note, { target: { value: 'edited locally' } })
    expect(note.value).toBe('edited locally')
    const env = screen.getByLabelText('Environment') as HTMLSelectElement
    expect(env.value).toBe('staging')
    fireEvent.change(env, { target: { value: 'production' } })
    expect(env.value).toBe('production')
    const notify = screen.getByLabelText('Notify') as HTMLInputElement
    expect(notify.checked).toBe(true)
    fireEvent.click(notify)
    expect(notify.checked).toBe(false)
  })

  it('reports strict-validation failures and renders nothing for an uncatalogued payload', async () => {
    const onError = vi.fn<(message: string) => void>()
    // Bypass the envelope gate to prove the renderer itself refuses a bad payload.
    const payload = {
      version: '1.0' as const,
      catalogId: 'https://multica.ai/catalogs/a2ui/v1.json',
      messages: [
        { version: '1.0', createSurface: { surfaceId: 'bad', catalogId: 'https://multica.ai/catalogs/a2ui/v1.json' } },
        { version: '1.0', updateComponents: { surfaceId: 'bad', components: [{ id: 'root', component: 'Unknown' }] } },
      ],
    }
    const { container } = render(<A2uiSurfaceView payload={payload} sourceKey="bad" onError={onError} />)
    await waitFor(() => { expect(onError).toHaveBeenCalled() })
    expect(container.textContent).toBe('')
  })
})
