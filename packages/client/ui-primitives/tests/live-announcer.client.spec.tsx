// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LiveAnnouncer, StatusRegion, useLiveAnnouncer } from '../src/index.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function AnnouncerProbe() {
  const { announce, clear } = useLiveAnnouncer()
  return (
    <div>
      <button type="button" onClick={() => { announce('Polite update') }}>announce-polite</button>
      <button type="button" onClick={() => { announce('  Polite update  ', 'polite') }}>announce-polite-same</button>
      <button type="button" onClick={() => { announce('   ', 'polite') }}>announce-blank</button>
      <button type="button" onClick={() => { announce('Urgent alert', 'assertive') }}>announce-assertive</button>
      <button type="button" onClick={() => { announce('Second urgent alert', 'assertive') }}>announce-assertive-2</button>
      <button type="button" onClick={() => { clear('polite') }}>clear-polite</button>
      <button type="button" onClick={() => { clear('assertive') }}>clear-assertive</button>
      <button type="button" onClick={() => { clear() }}>clear-all</button>
    </div>
  )
}

describe('LiveAnnouncer', () => {
  it('mounts persistent polite and assertive regions and announces with clear-and-requeue', () => {
    const view = render(
      <LiveAnnouncer>
        <AnnouncerProbe />
      </LiveAnnouncer>,
    )

    const polite = view.container.querySelector('[data-live-announcer="polite"]') as HTMLElement
    const assertive = view.container.querySelector('[data-live-announcer="assertive"]') as HTMLElement
    expect(polite.getAttribute('role')).toBe('status')
    expect(polite.getAttribute('aria-live')).toBe('polite')
    expect(polite.getAttribute('aria-atomic')).toBe('true')
    expect(assertive.getAttribute('role')).toBe('alert')
    expect(assertive.getAttribute('aria-live')).toBe('assertive')
    expect(assertive.getAttribute('aria-atomic')).toBe('true')
    expect(polite.textContent).toBe('')
    expect(assertive.textContent).toBe('')

    // Blank messages are ignored.
    fireEvent.click(screen.getByText('announce-blank'))
    act(() => { vi.runAllTimers() })
    expect(polite.textContent).toBe('')

    // Polite announcement clears synchronously then populates on the next tick.
    fireEvent.click(screen.getByText('announce-polite'))
    expect(polite.textContent).toBe('')
    act(() => { vi.runAllTimers() })
    expect(polite.textContent).toBe('Polite update')

    // Repeated identical message clears first and re-queues so AT re-announces it.
    fireEvent.click(screen.getByText('announce-polite-same'))
    expect(polite.textContent).toBe('')
    act(() => { vi.runAllTimers() })
    expect(polite.textContent).toBe('Polite update')

    // Rapid assertive updates coalesce to the latest message.
    fireEvent.click(screen.getByText('announce-assertive'))
    fireEvent.click(screen.getByText('announce-assertive-2'))
    expect(assertive.textContent).toBe('')
    act(() => { vi.runAllTimers() })
    expect(assertive.textContent).toBe('Second urgent alert')

    // Targeted clear and full clear.
    fireEvent.click(screen.getByText('clear-polite'))
    expect(polite.textContent).toBe('')
    expect(assertive.textContent).toBe('Second urgent alert')

    fireEvent.click(screen.getByText('clear-assertive'))
    expect(assertive.textContent).toBe('')

    fireEvent.click(screen.getByText('announce-polite'))
    fireEvent.click(screen.getByText('announce-assertive'))
    fireEvent.click(screen.getByText('clear-all'))
    act(() => { vi.runAllTimers() })
    expect(polite.textContent).toBe('')
    expect(assertive.textContent).toBe('')
  })

  it('deduplicates nested LiveAnnouncer providers and cleans up pending timers on unmount', () => {
    const view = render(
      <LiveAnnouncer>
        <LiveAnnouncer>
          <AnnouncerProbe />
        </LiveAnnouncer>
      </LiveAnnouncer>,
    )

    expect(view.container.querySelectorAll('[data-live-announcer="polite"]')).toHaveLength(1)
    expect(view.container.querySelectorAll('[data-live-announcer="assertive"]')).toHaveLength(1)

    fireEvent.click(screen.getByText('announce-polite'))
    fireEvent.click(screen.getByText('announce-assertive'))
    expect(vi.getTimerCount()).toBe(2)

    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('provides a safe no-op handle when useLiveAnnouncer is called outside a provider', () => {
    render(<AnnouncerProbe />)
    expect(() => {
      fireEvent.click(screen.getByText('announce-polite'))
      fireEvent.click(screen.getByText('clear-all'))
    }).not.toThrow()
  })
})

describe('StatusRegion', () => {
  it('renders polite status by default and assertive alert when requested', () => {
    const view = render(
      <>
        <StatusRegion>Working</StatusRegion>
        <StatusRegion politeness="assertive" atomic={false}>Failed</StatusRegion>
      </>,
    )

    const status = view.getByRole('status')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.getAttribute('aria-atomic')).toBe('true')
    expect(status.textContent).toBe('Working')

    const alert = view.getByRole('alert')
    expect(alert.getAttribute('aria-live')).toBe('assertive')
    expect(alert.getAttribute('aria-atomic')).toBe('false')
    expect(alert.textContent).toBe('Failed')
  })
})
