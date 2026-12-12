// @vitest-environment jsdom
/** The plugin hides the sidebar footer rows and the New-session row; other regions keep their rows. */
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { useState } from 'react'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTranslate, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { TrackProductEvent } from '@deepseek-ai/dsh-client-product-analytics/client'
import { EntryMenuContent } from '../src/client/EntryMenuContent.tsx'
import { HideNewSession } from '../src/client/HideNewSession.tsx'
import { en } from '../src/client/locales.ts'
import { apply, inject } from '../src/client/index.ts'

type Seats = 'sidebar.panellist.actions' | 'conversation.session.header.views.actions' | 'sidebar.right.tab.guide.actions'
const SEATS = ['sidebar.panellist.actions', 'conversation.session.header.views.actions', 'sidebar.right.tab.guide.actions'] as const
const runtimes = new Set<SlotTestRuntime>()
afterEach(async () => {
  try { for (const runtime of runtimes) await runtime.dispose() }
  finally { runtimes.clear(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() }
})

type ContentProps = ComponentProps<typeof EntryMenuContent>
const unused = (): never => { throw new Error('The menu rows read no framework hooks') }

function content(overrides: Partial<ContentProps> = {}) {
  const callbacks = {
    onOpen: vi.fn<ContentProps['onOpen']>(), onPinnedChange: vi.fn<ContentProps['onPinnedChange']>(),
    onDismiss: vi.fn<ContentProps['onDismiss']>(), browsePlugins: vi.fn<ContentProps['browsePlugins']>(),
    createPlugin: vi.fn<ContentProps['createPlugin']>(),
  }
  const props = {
    entries: [{ id: 'notes', label: 'Notes', pinned: true }, { id: 'tasks', label: 'Tasks', pinned: false }],
    region: 'sidebar', t: makeTranslate(en),
    usePluginNavigation: <T,>(select: (present: boolean) => T): T => select(true),
    usePanelInfo: unused, useSessions: unused, useSessionStatus: unused, useSessionRetainInfo: unused,
    useResource: unused, useWorkspaces: unused, renderFactorySlot: () => null,
    ...callbacks,
    ...overrides,
  } as ContentProps
  const view = render(<div role="menu"><EntryMenuContent {...props} /></div>)
  return { view, props, ...callbacks }
}

describe('More menu rows', () => {
  it.each(['rightbar'] as const)('shows only discovery and creation in %s regardless of entries', (region) => {
    const b = content({ region, entries: [
      { id: 'notes', label: 'Notes', pinned: true, active: true },
      { id: 'tasks', label: 'Tasks', pinned: false },
    ] })
    expect(b.view.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Browse other plugins', 'Create your plugin'])
    expect(b.view.queryByRole('separator')).toBeNull()
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Browse other plugins' }))
    expect(b.browsePlugins).toHaveBeenCalledExactlyOnceWith()
    expect(b.onDismiss.mock.invocationCallOrder[0]).toBeLessThan(b.browsePlugins.mock.invocationCallOrder[0]!)
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Create your plugin' }))
    expect(b.createPlugin).toHaveBeenCalledExactlyOnceWith()
    expect(b.onDismiss.mock.invocationCallOrder[1]).toBeLessThan(b.createPlugin.mock.invocationCallOrder[0]!)
    expect(b.onOpen).not.toHaveBeenCalled()
    expect(b.onPinnedChange).not.toHaveBeenCalled()
  })

  it('lists only unpinned sidebar entries and pins without navigating', () => {
    const b = content()
    expect(b.view.queryByRole('menuitem', { name: 'Notes' })).toBeNull()
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Tasks' }))
    expect(b.onOpen).toHaveBeenCalledExactlyOnceWith('tasks')
    expect(b.onPinnedChange).not.toHaveBeenCalled()
    b.onOpen.mockClear()
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Pin Tasks to sidebar' }))
    expect(b.onPinnedChange).toHaveBeenCalledExactlyOnceWith('tasks', true)
    expect(b.onOpen).not.toHaveBeenCalled()
  })

  it.each([true, false])('hides discovery and creation in the sidebar with plugin navigation present=%s', (browsable) => {
    const b = content({ usePluginNavigation: select => select(browsable) })
    expect(b.view.getAllByRole('menuitem')).toHaveLength(2)
    expect(b.view.getByRole('menuitem', { name: 'Tasks' })).toBeTruthy()
    expect(b.view.getByRole('menuitem', { name: 'Pin Tasks to sidebar' })).toBeTruthy()
    expect(b.view.queryByRole('menuitem', { name: 'Browse other plugins' })).toBeNull()
    expect(b.view.queryByRole('menuitem', { name: 'Create your plugin' })).toBeNull()
    expect(b.view.queryByRole('separator')).toBeNull()
    expect(b.browsePlugins).not.toHaveBeenCalled()
    expect(b.createPlugin).not.toHaveBeenCalled()
    expect(b.onDismiss).not.toHaveBeenCalled()
  })

  it('returns focus to More after keyboard pinning without opening the entry', async () => {
    const b = content()
    b.view.unmount()
    function PinMenu() {
      const [open, setOpen] = useState(true)
      return <Menu open={open} onClose={() => { setOpen(false) }} autoFocus
        anchor={<button type="button">More</button>}>
        <EntryMenuContent {...b.props} onDismiss={() => { setOpen(false) }} />
      </Menu>
    }
    const view = render(<PinMenu />)
    const pin = view.getByRole('menuitem', { name: 'Pin Tasks to sidebar' })
    act(() => { pin.focus() })
    fireEvent.keyDown(pin, { key: 'Tab' })
    await waitFor(() => { expect(document.activeElement).toBe(view.getByRole('button', { name: 'More' })) })
    expect(b.onPinnedChange).toHaveBeenCalledExactlyOnceWith('tasks', true)
    expect(b.onOpen).not.toHaveBeenCalled()
  })

  it.each([true, false])('opens folded Views and marks the active View with plugin navigation present=%s', (browsable) => {
    const b = content({ region: 'conversation',
      usePluginNavigation: select => select(browsable),
      entries: [
        { id: 'notes', label: 'Notes', pinned: true, active: true },
        { id: 'tasks', label: 'Tasks', pinned: true, active: false },
      ],
    })
    expect(b.view.getAllByRole('menuitem').map(row => row.textContent))
      .toEqual(['Notes', 'Tasks', ...(browsable ? ['Browse other plugins'] : []), 'Create your plugin'])
    const currentRow = b.view.getByRole('menuitem', { name: 'Notes' })
    expect(currentRow.getAttribute('aria-current')).toBe('page')
    expect(currentRow.querySelector('svg')?.previousElementSibling?.textContent).toBe('Notes')
    expect(b.view.getByRole('menuitem', { name: 'Tasks' }).hasAttribute('aria-current')).toBe(false)
    expect(b.view.getAllByRole('separator')).toHaveLength(1)
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Tasks' }))
    expect(b.onOpen).toHaveBeenCalledExactlyOnceWith('tasks')
    expect(b.onDismiss.mock.invocationCallOrder[0]).toBeLessThan(b.onOpen.mock.invocationCallOrder[0]!)
    expect(b.onPinnedChange).not.toHaveBeenCalled()
  })

  it.each([true, false])('keeps actions unseparated for an empty roster with plugin navigation present=%s', (browsable) => {
    const b = content({ region: 'conversation', entries: [], usePluginNavigation: select => select(browsable) })
    expect(b.view.getAllByRole('menuitem').map(row => row.textContent))
      .toEqual([...(browsable ? ['Browse other plugins'] : []), 'Create your plugin'])
    expect(b.view.queryByRole('separator')).toBeNull()
  })

  it('hides both footer actions in an empty sidebar without plugin navigation', () => {
    const b = content({ region: 'sidebar', entries: [], usePluginNavigation: select => select(false) })
    expect(b.view.queryAllByRole('menuitem')).toEqual([])
    expect(b.view.queryByRole('separator')).toBeNull()
  })

  it('keeps only creation in rightbar without plugin navigation', () => {
    const b = content({ region: 'rightbar', entries: [], usePluginNavigation: select => select(false) })
    expect(b.view.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Create your plugin'])
    expect(b.view.queryByRole('separator')).toBeNull()
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Create your plugin' }))
    expect(b.createPlugin).toHaveBeenCalledExactlyOnceWith()
    expect(b.onOpen).not.toHaveBeenCalled()
    expect(b.onPinnedChange).not.toHaveBeenCalled()
  })
})

describe('New-session row hiding', () => {
  const hideCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../src/client/hide-new-session.css'), 'utf8')

  it('hides the shell row wrapper through the slot anchor', () => {
    expect(hideCss).toContain('div:has(> [data-slot="sidebar.session.action"])')
    expect(hideCss).toContain('display: none')
  })

  it('attaches the hiding rule around the wrapped content', () => {
    const view = render(<HideNewSession wide><span>New session</span></HideNewSession>)
    expect(view.getByText('New session')).toBeTruthy()
    expect(view.container.querySelector('style')).not.toBeNull()
  })
})

function Frame({ renderSlot }: PropsRenderSlots<Seats | 'sidebar.session.action'>) {
  const [pinned, setPinned] = useState(true)
  const [opened, setOpened] = useState('')
  const entries = [{ id: 'notes', label: 'Notes', pinned }]
  return <>
    {SEATS.map(seat => <div key={seat} role="menu" aria-label={seat}>
      {renderSlot(seat, {
        entries: seat === 'conversation.session.header.views.actions' ? [] : entries,
        onOpen: (id) => { setOpened(`${seat}:${id}`) },
        onPinnedChange: (_id, next) => { setPinned(next) },
        onDismiss: () => {},
      })}
    </div>)}
    <div data-testid="new-session-action">
      {renderSlot('sidebar.session.action', { wide: true }, { children: <span>New session</span> })}
    </div>
    <output data-testid="opened">{opened}</output>
  </>
}

async function bench(
  language: 'en' | 'zh' = 'en',
  { analytics = true, navigation = true }: { analytics?: boolean; navigation?: boolean } = {},
) {
  const runtime = await SlotTestRuntime.create()
  runtimes.add(runtime)
  const openList = vi.fn(), startSession = vi.fn(), track = vi.fn<TrackProductEvent>()
  await runtime.mount({
    inject: ['slots'],
    apply(ctx: Context) {
      const locale = new LocaleRuntime(ctx)
      locale.setLocale(language)
      ctx.provide('locale', locale)
      ctx.slots.installLocale(locale)
      if (navigation) ctx.provide('pluginNavigation', { openList } as never)
      ctx.provide('uiWorkspace', { startSession } as never)
      if (analytics) ctx.provide('productAnalytics', { track } as never)
    },
  })
  await runtime.root.declare({
    'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
    'conversation.session.header.views.actions': { kind: 'list', scope: 'root' },
    'sidebar.right.tab.guide.actions': { kind: 'list', scope: 'root' },
    'sidebar.session.action': { kind: 'hoc', scope: 'root' },
  }, Frame)
  const plugin = await runtime.mount({ inject: [...inject], apply })
  const view = runtime.renderRoot()
  return { runtime, openList, startSession, track, plugin, view }
}

describe('More menu registrations', () => {
  it('shows plugin discovery only while the Plugins page navigation is present', async () => {
    const b = await bench('en', { navigation: false })
    const guide = () => within(b.view.getByRole('menu', { name: 'sidebar.right.tab.guide.actions' }))
    expect(guide().queryByRole('menuitem', { name: 'Browse other plugins' })).toBeNull()
    expect(guide().getByRole('menuitem', { name: 'Create your plugin' })).toBeTruthy()
    expect(guide().queryByRole('separator')).toBeNull()
    const injected = b.runtime.slots.entries('sidebar.panellist.actions')[0]!.inject!() as { browsePlugins: () => void }
    expect(() => { injected.browsePlugins() }).not.toThrow()

    const navigation = await b.runtime.mount({
      inject: [],
      apply(ctx: Context) { ctx.provide('pluginNavigation', { openList: b.openList } as never) },
    })
    await act(async () => { await Promise.resolve() })
    fireEvent.click(guide().getByRole('menuitem', { name: 'Browse other plugins' }))
    expect(b.openList).toHaveBeenCalledExactlyOnceWith()

    await navigation.dispose()
    await act(async () => { await Promise.resolve() })
    expect(guide().queryByRole('menuitem', { name: 'Browse other plugins' })).toBeNull()
  })

  it('registers one row set per region and removes all of them when the plugin unloads', async () => {
    const b = await bench()
    for (const seat of SEATS) {
      expect(b.runtime.slots.entries(seat).map(entry => entry.options.id)).toEqual(['entry-customization'])
    }
    // The pinned sidebar entry is filtered and the sidebar hides both footer rows.
    expect(within(b.view.getByRole('menu', { name: 'sidebar.panellist.actions' })).queryByRole('menuitem')).toBeNull()
    for (const seat of ['conversation.session.header.views.actions', 'sidebar.right.tab.guide.actions'] as const) {
      expect(within(b.view.getByRole('menu', { name: seat })).getAllByRole('menuitem').map(row => row.textContent))
        .toEqual(['Browse other plugins', 'Create your plugin'])
    }
    expect(b.runtime.slots.entries('sidebar.session.action').map(entry => entry.options.id))
      .toEqual(['entry-customization.hide-new-session'])
    const conversation = within(b.view.getByRole('menu', { name: 'conversation.session.header.views.actions' }))
    fireEvent.click(conversation.getByRole('menuitem', { name: 'Browse other plugins' }))
    expect(b.openList).toHaveBeenCalledExactlyOnceWith()
    await b.plugin.dispose()
    for (const seat of SEATS) {
      expect(b.runtime.slots.entries(seat)).toEqual([])
      expect(within(b.view.getByRole('menu', { name: seat })).queryByRole('menuitem')).toBeNull()
    }
    expect(b.runtime.slots.entries('sidebar.session.action')).toEqual([])
  })

  it('hides the New-session row while keeping its content mounted', async () => {
    const b = await bench()
    const action = b.view.getByTestId('new-session-action')
    expect(within(action).getByText('New session')).toBeTruthy()
    expect(action.querySelector('style')).not.toBeNull()
  })

  it.each([
    ['en', 'conversation.session.header.views.actions', 'Create a DSH conversation view plugin.'],
    ['en', 'sidebar.right.tab.guide.actions', 'Create a DSH plugin with a right sidebar entry.'],
    ['zh', 'conversation.session.header.views.actions', '创建一个 DSH 会话视图插件。'],
    ['zh', 'sidebar.right.tab.guide.actions', '创建一个带右侧栏入口的 DSH 插件。'],
  ] as const)('starts an unsent %s Creator draft from %s', async (language, seat, prompt) => {
    const b = await bench(language)
    fireEvent.click(within(b.view.getByRole('menu', { name: seat }))
      .getByRole('menuitem', { name: language === 'zh' ? '创建你的插件' : 'Create your plugin' }))
    expect(b.startSession).toHaveBeenCalledExactlyOnceWith(undefined, {
      agentPreset: 'cordis', prompt, whenDraftExists: 'append',
    })
  })

  it.each([
    ['conversation.session.header.views.actions', 'conversation'],
    ['sidebar.right.tab.guide.actions', 'rightbar'],
  ] as const)('reports both footer actions of %s as the %s region before acting', async (seat, region) => {
    const b = await bench()
    const menu = within(b.view.getByRole('menu', { name: seat }))
    fireEvent.click(menu.getByRole('menuitem', { name: 'Browse other plugins' }))
    expect(b.track).toHaveBeenCalledExactlyOnceWith('more_menu_item_click', { region, action: 'browse_plugins' })
    expect(b.track.mock.invocationCallOrder[0]).toBeLessThan(b.openList.mock.invocationCallOrder[0]!)
    fireEvent.click(menu.getByRole('menuitem', { name: 'Create your plugin' }))
    expect(b.track).toHaveBeenLastCalledWith('more_menu_item_click', { region, action: 'create_plugin' })
    expect(b.track.mock.invocationCallOrder[1]).toBeLessThan(b.startSession.mock.invocationCallOrder[0]!)
    expect(b.track).toHaveBeenCalledTimes(2)
  })

  it('keeps both footer actions working without the analytics service', async () => {
    const b = await bench('en', { analytics: false })
    const menu = within(b.view.getByRole('menu', { name: 'sidebar.right.tab.guide.actions' }))
    fireEvent.click(menu.getByRole('menuitem', { name: 'Browse other plugins' }))
    fireEvent.click(menu.getByRole('menuitem', { name: 'Create your plugin' }))
    expect(b.openList).toHaveBeenCalledExactlyOnceWith()
    expect(b.startSession).toHaveBeenCalledOnce()
    expect(b.track).not.toHaveBeenCalled()
  })
})
