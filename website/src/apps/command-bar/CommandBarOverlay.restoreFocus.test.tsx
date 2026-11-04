import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SETTINGS_REGISTRY } from '../../components/commandPalette/settingsRegistry.gen'
import { localizedSettingLabel } from '../../components/commandPalette/settingsSearchCore'
import CommandBarOverlay from './CommandBarOverlay'

const renderedTitle = (entry: (typeof SETTINGS_REGISTRY)[number]) => localizedSettingLabel(entry)
const channelsEntry = SETTINGS_REGISTRY.find(e => e.tab === 'channels')!

/**
 * A DISMISS (Escape, backdrop) returns focus to the opener; picking a row does
 * NOT.
 *
 * The bar captures the element that opened it on its first render and gives
 * focus back to it from the Escape and backdrop handlers only. The shared focus
 * trap keeps `restoreFocus: false`, so it does not return focus on close: that
 * matters because a row that switches chats closes the bar before its switch has
 * settled, and a blanket restore would land the caret in a composer bound to the
 * in-flight session. So the dismiss paths restore the opener and the row-pick
 * path is left to the activation code that already owns focus after a switch.
 *
 * These run against the REAL focus trap — unlike the other CommandBarOverlay
 * suites, this file deliberately does NOT mock `useDialogFocusTrap`, because the
 * interplay of its focus-in with the bar's own restore is what is under test.
 * Only the store, palette providers and viewport are stubbed, as elsewhere, so
 * the component mounts without a live gateway.
 *
 * The host mirrors the real one (`QuickSearchSurface`): the overlay is mounted
 * ONLY while open, so a close unmounts it — which is what the production bar
 * does, and what makes the captured opener the element focus can return to.
 */

const dispatch = vi.fn()
const navigate = vi.fn()
const newSessionWithToken = vi.fn()
const enterInsertOrNewSession = vi.fn()

const storeState = {
  dashboard: { slots: [] as Record<string, unknown>[], unreadSlots: [] as string[] },
  chat: { slotStatusDetail: {} as Record<string, unknown>, activeSlot: null as string | null },
}

vi.mock('../../store', () => ({
  useAppDispatch: () => dispatch,
  useAppSelector: (fn: (s: unknown) => unknown) => fn(storeState),
  useAppStore: () => ({ getState: () => storeState }),
}))
vi.mock('../../store/chatSlice', () => ({
  createSlot: (arg: unknown) => ({ type: 'createSlot', arg }),
  setPendingInput: (text: string) => ({ type: 'setPendingInput', text }),
  switchSlot: (key: string) => ({ type: 'switchSlot', key }),
}))
vi.mock('../../components/commandPalette/paletteActions', () => ({
  usePaletteActions: () => ({ navigate, enterInsertOrNewSession, newSessionWithToken }),
}))
vi.mock('../../components/commandPalette/providers/sessionsProvider', () => ({
  useSessionsProvider: () => ({ search: vi.fn(async () => []) }),
}))
vi.mock('../../components/commandPalette/providers/recentsProvider', async importOriginal => ({
  ...(await importOriginal<typeof import('../../components/commandPalette/providers/recentsProvider')>()),
  useRecentsProvider: () => ({ search: vi.fn(async () => []) }),
}))
vi.mock('../../hooks/useVisualViewport', () => ({ useVisualViewport: () => ({ height: 800 }) }))
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ cycle: vi.fn() }) }))

/**
 * A host that owns the `open` state the real dashboard owns and mounts the
 * overlay ONLY while open. The opener sets it true; the bar's `onClose` sets it
 * false, which unmounts the overlay and so runs the focus-restore. `opener` is
 * the element that holds focus when the bar opens — the header "Run a command"
 * button in one path, the message box in the other.
 */
function Host({ opener }: { opener: 'button' | 'composer' }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      {opener === 'button' ? (
        <button data-testid="opener" onClick={() => setOpen(true)}>
          Run a command
        </button>
      ) : (
        <textarea
          data-testid="opener"
          aria-label="Message box"
          onKeyDown={e => {
            // Stand-in for the composer's Ctrl+K binding that opens the bar.
            if ((e.ctrlKey || e.metaKey) && e.key === 'k') setOpen(true)
          }}
        />
      )}
      {open ? <CommandBarOverlay open onClose={() => setOpen(false)} /> : null}
    </>
  )
}

function renderHost(opener: 'button' | 'composer') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Host opener={opener} />
    </QueryClientProvider>,
  )
}

describe('CommandBarOverlay focus restore on Escape', () => {
  beforeEach(() => {
    dispatch.mockReset()
    storeState.dashboard = { slots: [], unreadSlots: [] }
    storeState.chat = { slotStatusDetail: {}, activeSlot: null }
    localStorage.clear()
  })

  it('returns focus to the header button after Escape', async () => {
    renderHost('button')
    const opener = screen.getByTestId('opener')
    opener.focus()
    expect(opener).toHaveFocus()

    fireEvent.click(opener)
    // The bar is open and its input is focused.
    const input = await screen.findByRole('combobox')
    expect(input).toHaveFocus()

    fireEvent.keyDown(input, { key: 'Escape' })
    // Escape dismisses and the bar returns focus to the opener as it closes.
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull())
    expect(opener).toHaveFocus()
  })

  it('returns focus to the message box after Ctrl+K opens the bar and Escape closes it', async () => {
    renderHost('composer')
    const opener = screen.getByTestId('opener')
    opener.focus()
    expect(opener).toHaveFocus()

    fireEvent.keyDown(opener, { key: 'k', ctrlKey: true })
    const input = await screen.findByRole('combobox')
    expect(input).toHaveFocus()

    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull())
    expect(opener).toHaveFocus()
  })

  it('does NOT return focus to the opener when a row is picked', async () => {
    // A row pick is not a dismiss: the action it runs owns where focus goes next
    // (a chat switch settles focus onto the composer once it lands). Returning
    // focus to the opener here would fight that, so the bar restores the opener
    // from its dismiss handlers only, never from a row activation. A navigate row
    // closes synchronously, so no live backend is needed to exercise the path.
    renderHost('composer')
    const opener = screen.getByTestId('opener')
    opener.focus()
    expect(opener).toHaveFocus()

    fireEvent.keyDown(opener, { key: 'k', ctrlKey: true })
    const input = await screen.findByRole('combobox')

    // Surface a navigate row by querying for it, then activate it.
    fireEvent.change(input, { target: { value: channelsEntry.label } })
    const settingsRow = (await screen.findByText(renderedTitle(channelsEntry))).closest('[role="option"]') as HTMLElement
    fireEvent.mouseDown(settingsRow)

    // The row navigated and closed the bar; it did not pull focus back to the opener.
    await waitFor(() => expect(navigate).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull())
    expect(opener).not.toHaveFocus()
  })
})
