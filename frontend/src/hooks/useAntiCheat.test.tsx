import { act, cleanup, renderHook } from '@testing-library/react'
import { AxiosHeaders } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import toast from 'react-hot-toast'
import { testAPI } from '../api/api'
import useAntiCheat from './useAntiCheat'
import type { ApiResponse, ViolationUpdateResponse } from '@/types/api'
import type { AntiCheatParams } from './useAntiCheat'

function violationResponse(): ApiResponse<ViolationUpdateResponse> {
  return {
    data: { message: 'Updated' },
    status: 200,
    statusText: 'OK',
    headers: {},
    config: { headers: new AxiosHeaders() },
  }
}

vi.mock('../api/api', () => ({
  testAPI: { updateViolations: vi.fn(() => Promise.resolve()) },
}))

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: vi.fn() }),
}))

function createOptions(overrides: Partial<AntiCheatParams> = {}): AntiCheatParams {
  return {
    attemptRef: { current: { id: 3 } },
    doSubmitRef: { current: vi.fn() },
    fsViolRef: { current: 0 },
    isPreview: false,
    loadedRef: { current: true },
    setFsViolations: vi.fn(),
    setShowFsWarning: vi.fn(),
    setTabViolations: vi.fn(),
    submitLockRef: { current: false },
    tabViolRef: { current: 0 },
    testIdRef: { current: 7 },
    ...overrides,
  }
}

const originalFullscreenElement = Object.getOwnPropertyDescriptor(document, 'fullscreenElement')

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
}

function setFullscreenElement(element: Element | null): void {
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: element })
}

function restoreFullscreenElement(): void {
  if (originalFullscreenElement) {
    Object.defineProperty(document, 'fullscreenElement', originalFullscreenElement)
  } else {
    Reflect.deleteProperty(document, 'fullscreenElement')
  }
}

function dispatchFullscreenExit(): void {
  act(() => {
    document.dispatchEvent(new Event('fullscreenchange'))
    vi.advanceTimersByTime(250)
  })
}

const missingIdentifierCases: Array<[string, Partial<AntiCheatParams>]> = [
  ['test identifier', { testIdRef: { current: undefined } }],
  ['empty test identifier', { testIdRef: { current: '' } }],
  ['attempt identifier', { attemptRef: { current: null } }],
  ['empty attempt identifier', { attemptRef: { current: { id: '' } } }],
]

beforeEach(() => {
  vi.mocked(testAPI.updateViolations).mockRejectedValue(new Error('network unavailable'))
})

afterEach(() => {
  cleanup()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
  setDocumentHidden(false)
  restoreFullscreenElement()
})

describe('useAntiCheat beforeunload warning', () => {
  it('warns before leaving while an attempt is active', () => {
    const { unmount } = renderHook(() => useAntiCheat(createOptions()))
    const event = new Event('beforeunload', { cancelable: true })

    act(() => window.dispatchEvent(event))

    expect(event.defaultPrevented).toBe(true)
    unmount()
  })

  it('does not warn before an attempt has started', () => {
    const { unmount } = renderHook(() => useAntiCheat(createOptions({ attemptRef: { current: null } })))
    const event = new Event('beforeunload', { cancelable: true })

    act(() => window.dispatchEvent(event))

    expect(event.defaultPrevented).toBe(false)
    unmount()
  })
})

describe('useAntiCheat window switching', () => {
  it('counts a fullscreen exit and visibility change as one violation', () => {
    vi.useFakeTimers()
    const options = createOptions()
    const { unmount } = renderHook(() => useAntiCheat(options))

    setDocumentHidden(true)
    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'))
      document.dispatchEvent(new Event('visibilitychange'))
      vi.runAllTimers()
    })

    expect(options.fsViolRef.current).toBe(0)
    expect(options.tabViolRef.current).toBe(1)
    expect(options.setFsViolations).not.toHaveBeenCalled()
    expect(options.setTabViolations).toHaveBeenCalledWith(1)
    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { tab_violations: 1 })

    unmount()
  })

  it('still counts a standalone fullscreen exit', () => {
    vi.useFakeTimers()
    const options = createOptions()
    const { unmount } = renderHook(() => useAntiCheat(options))

    dispatchFullscreenExit()

    expect(options.fsViolRef.current).toBe(1)
    expect(options.setFsViolations).toHaveBeenCalledWith(1)
    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { fullscreen_violations: 1 })

    unmount()
  })

  it.each(missingIdentifierCases)('silently ignores fullscreen exits when the %s is missing', (_name, overrides) => {
    vi.useFakeTimers()
    const options = createOptions(overrides)
    const { unmount } = renderHook(() => useAntiCheat(options))

    dispatchFullscreenExit()

    expect(testAPI.updateViolations).not.toHaveBeenCalled()
    expect(options.fsViolRef.current).toBe(0)
    expect(options.setFsViolations).not.toHaveBeenCalled()
    expect(options.setShowFsWarning).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()

    unmount()
  })

  it('records fullscreen exits when numeric identifiers are zero', () => {
    vi.useFakeTimers()
    const options = createOptions({
      attemptRef: { current: { id: 0 } },
      testIdRef: { current: 0 },
    })
    const { unmount } = renderHook(() => useAntiCheat(options))

    dispatchFullscreenExit()

    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(0, 0, { fullscreen_violations: 1 })
    unmount()
  })

  it.each(missingIdentifierCases)('silently ignores visibility changes when the %s is missing', (_name, overrides) => {
    const options = createOptions(overrides)
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(testAPI.updateViolations).not.toHaveBeenCalled()
    expect(options.tabViolRef.current).toBe(0)
    expect(options.setTabViolations).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()

    unmount()
  })

  it('records visibility changes with the same setup when both identifiers are present', () => {
    const options = createOptions()
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { tab_violations: 1 })
    unmount()
  })

  it('records visibility changes when the attempt identifier is zero', () => {
    const options = createOptions({
      attemptRef: { current: { id: 0 } },
    })
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 0, { tab_violations: 1 })
    unmount()
  })
})

describe('useAntiCheat keyboard restrictions', () => {
  it.each(['c', 'v', 'a', 'u'])('blocks Command+%s shortcuts', key => {
    const { unmount } = renderHook(() => useAntiCheat(createOptions()))
    const event = new KeyboardEvent('keydown', {
      key,
      metaKey: true,
      cancelable: true,
    })

    act(() => document.dispatchEvent(event))

    expect(event.defaultPrevented).toBe(true)
    unmount()
  })

  it('continues to block Ctrl shortcuts', () => {
    const { unmount } = renderHook(() => useAntiCheat(createOptions()))
    const event = new KeyboardEvent('keydown', {
      key: 'c',
      ctrlKey: true,
      cancelable: true,
    })

    act(() => document.dispatchEvent(event))

    expect(event.defaultPrevented).toBe(true)
    unmount()
  })

  it('allows Ctrl+A and Cmd+A inside text-like input and textarea elements while blocking them on checkboxes, radios, and document', () => {
    const { unmount } = renderHook(() => useAntiCheat(createOptions()))
    const textInput = document.createElement('input')
    const numberInput = document.createElement('input')
    numberInput.type = 'number'
    const checkboxInput = document.createElement('input')
    checkboxInput.type = 'checkbox'
    const radioInput = document.createElement('input')
    radioInput.type = 'radio'
    const textarea = document.createElement('textarea')
    document.body.append(textInput, numberInput, checkboxInput, radioInput, textarea)

    try {
      const ctrlAText = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true })
      const cmdAText = new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })
      const ctrlANumber = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true })
      const ctrlACheckbox = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true })
      const cmdACheckbox = new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })
      const ctrlARadio = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true })
      const ctrlATextarea = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true })
      const ctrlADocument = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true })

      act(() => {
        textInput.dispatchEvent(ctrlAText)
        textInput.dispatchEvent(cmdAText)
        numberInput.dispatchEvent(ctrlANumber)
        checkboxInput.dispatchEvent(ctrlACheckbox)
        checkboxInput.dispatchEvent(cmdACheckbox)
        radioInput.dispatchEvent(ctrlARadio)
        textarea.dispatchEvent(ctrlATextarea)
        document.dispatchEvent(ctrlADocument)
      })

      expect(ctrlAText.defaultPrevented).toBe(false)
      expect(cmdAText.defaultPrevented).toBe(false)
      expect(ctrlANumber.defaultPrevented).toBe(false)
      expect(ctrlACheckbox.defaultPrevented).toBe(true)
      expect(cmdACheckbox.defaultPrevented).toBe(true)
      expect(ctrlARadio.defaultPrevented).toBe(true)
      expect(ctrlATextarea.defaultPrevented).toBe(false)
      expect(ctrlADocument.defaultPrevented).toBe(true)
    } finally {
      textInput.remove()
      numberInput.remove()
      checkboxInput.remove()
      radioInput.remove()
      textarea.remove()
      unmount()
    }
  })

  it('allows Ctrl/Cmd+V and paste inside text-like inputs while blocking copy, cut, and non-input paste', () => {
    const { unmount } = renderHook(() => useAntiCheat(createOptions()))
    const input = document.createElement('input')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    document.body.append(input, checkbox)

    try {
      const ctrlVInput = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true })
      const cmdVInput = new KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true, cancelable: true })
      const pasteInput = new Event('paste', { bubbles: true, cancelable: true })
      const copyEvent = new Event('copy', { bubbles: true, cancelable: true })
      const cutEvent = new Event('cut', { bubbles: true, cancelable: true })
      const ctrlVCheckbox = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true })
      const pasteCheckbox = new Event('paste', { bubbles: true, cancelable: true })

      act(() => {
        input.dispatchEvent(ctrlVInput)
        input.dispatchEvent(cmdVInput)
        input.dispatchEvent(pasteInput)
        input.dispatchEvent(copyEvent)
        input.dispatchEvent(cutEvent)
        checkbox.dispatchEvent(ctrlVCheckbox)
        checkbox.dispatchEvent(pasteCheckbox)
      })

      expect(ctrlVInput.defaultPrevented).toBe(false)
      expect(cmdVInput.defaultPrevented).toBe(false)
      expect(pasteInput.defaultPrevented).toBe(false)
      expect(copyEvent.defaultPrevented).toBe(true)
      expect(cutEvent.defaultPrevented).toBe(true)
      expect(ctrlVCheckbox.defaultPrevented).toBe(true)
      expect(pasteCheckbox.defaultPrevented).toBe(true)
    } finally {
      input.remove()
      checkbox.remove()
      unmount()
    }
  })

  it('warns and persists violations without auto-submitting on practice reattempts', () => {
    vi.useFakeTimers()
    const doSubmit = vi.fn()
    const setShowFsWarning = vi.fn()
    const options = createOptions({
      attemptNumber: 2,
      tabViolRef: { current: 2 },
      fsViolRef: { current: 2 },
      doSubmitRef: { current: doSubmit },
      setShowFsWarning,
    })
    const { unmount } = renderHook(() => useAntiCheat(options))

    setDocumentHidden(true)
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(testAPI.updateViolations).toHaveBeenCalledWith(7, 3, { tab_violations: 3 })
    expect(toast.error).toHaveBeenCalledWith('Practice mode: 3 tab switches recorded (no auto-submit).')
    expect(toast).not.toHaveBeenCalled()
    expect(doSubmit).not.toHaveBeenCalled()

    setDocumentHidden(false)
    setDocumentHidden(true)
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(testAPI.updateViolations).toHaveBeenCalledWith(7, 3, { tab_violations: 4 })
    expect(toast.error).toHaveBeenCalledWith('Practice mode: 4 tab switches recorded (no auto-submit).')
    expect(toast).not.toHaveBeenCalled()
    expect(doSubmit).not.toHaveBeenCalled()

    setDocumentHidden(false)
    setFullscreenElement(null)
    dispatchFullscreenExit()

    expect(testAPI.updateViolations).toHaveBeenCalledWith(7, 3, { fullscreen_violations: 3 })
    expect(toast.error).toHaveBeenCalledWith('Practice mode: 3 fullscreen exits recorded (no auto-submit).')
    expect(setShowFsWarning).toHaveBeenCalledWith(true)

    dispatchFullscreenExit()

    expect(testAPI.updateViolations).toHaveBeenCalledWith(7, 3, { fullscreen_violations: 4 })
    expect(toast.error).toHaveBeenCalledWith('Practice mode: 4 fullscreen exits recorded (no auto-submit).')
    expect(setShowFsWarning).toHaveBeenCalledTimes(2)
    expect(doSubmit).not.toHaveBeenCalled()
    unmount()
  })

  it('does not block copy, paste, or Ctrl+A in preview mode', () => {
    const { unmount } = renderHook(() => useAntiCheat(createOptions({ isPreview: true })))
    const copyEvent = new Event('copy', { cancelable: true })
    const pasteEvent = new Event('paste', { cancelable: true })
    const ctrlA = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true })

    act(() => {
      document.dispatchEvent(copyEvent)
      document.dispatchEvent(pasteEvent)
      document.dispatchEvent(ctrlA)
    })

    expect(copyEvent.defaultPrevented).toBe(false)
    expect(pasteEvent.defaultPrevented).toBe(false)
    expect(ctrlA.defaultPrevented).toBe(false)
    unmount()
  })
})

describe('useAntiCheat 3rd violation persistence, debounce, and submit lock', () => {
  it('persists the 3rd tab violation before calling doSubmitRef', async () => {
    let resolvePatch!: (value: ApiResponse<ViolationUpdateResponse>) => void
    vi.mocked(testAPI.updateViolations).mockReturnValueOnce(
      new Promise(resolve => { resolvePatch = resolve }),
    )
    const options = createOptions({ tabViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { tab_violations: 3 })
    expect(toast.error).toHaveBeenCalledWith('3 tab violations - auto submitting!')
    expect(options.doSubmitRef.current).not.toHaveBeenCalled()

    await act(async () => {
      resolvePatch(violationResponse())
      await Promise.resolve()
    })

    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)
    unmount()
  })

  it('persists the 3rd fullscreen violation before calling doSubmitRef', async () => {
    vi.useFakeTimers()
    let resolvePatch!: (value: ApiResponse<ViolationUpdateResponse>) => void
    vi.mocked(testAPI.updateViolations).mockReturnValueOnce(
      new Promise(resolve => { resolvePatch = resolve }),
    )
    const options = createOptions({ fsViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))

    dispatchFullscreenExit()

    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { fullscreen_violations: 3 })
    expect(toast.error).toHaveBeenCalledWith('3 fullscreen violations - auto submitting!')
    expect(options.doSubmitRef.current).not.toHaveBeenCalled()

    await act(async () => {
      resolvePatch(violationResponse())
      await Promise.resolve()
    })

    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)
    unmount()
  })

  it('still auto-submits when the 3rd violation PATCH rejects', async () => {
    vi.mocked(testAPI.updateViolations).mockRejectedValueOnce(new Error('network unavailable'))
    const options = createOptions({ tabViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })

    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { tab_violations: 3 })
    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)
    unmount()
  })

  it('auto-submits after timeout when the 3rd violation PATCH hangs', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.updateViolations).mockReturnValueOnce(new Promise(() => {}))
    const options = createOptions({ tabViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { tab_violations: 3 })
    expect(options.doSubmitRef.current).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999)
    })
    expect(options.doSubmitRef.current).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)
    unmount()
  })

  it('auto-submits after timeout when the 3rd fullscreen violation PATCH hangs', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.updateViolations).mockReturnValueOnce(new Promise(() => {}))
    const options = createOptions({ fsViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))

    dispatchFullscreenExit()
    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { fullscreen_violations: 3 })
    expect(options.doSubmitRef.current).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999)
    })
    expect(options.doSubmitRef.current).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)
    unmount()
  })

  it('still auto-submits when the 3rd fullscreen violation PATCH rejects', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.updateViolations).mockRejectedValueOnce(new Error('network unavailable'))
    const options = createOptions({ fsViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))

    dispatchFullscreenExit()
    await act(async () => {
      await Promise.resolve()
    })

    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { fullscreen_violations: 3 })
    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)
    unmount()
  })

  it('does not auto-submit if unmounted while waiting for the 3rd violation PATCH', async () => {
    vi.useFakeTimers()
    let resolvePatch!: (value: ApiResponse<ViolationUpdateResponse>) => void
    vi.mocked(testAPI.updateViolations).mockReturnValueOnce(
      new Promise(resolve => { resolvePatch = resolve }),
    )
    const options = createOptions({ tabViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(options.doSubmitRef.current).not.toHaveBeenCalled()

    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
      resolvePatch(violationResponse())
      await Promise.resolve()
    })

    expect(options.doSubmitRef.current).not.toHaveBeenCalled()
  })

  it('does not auto-submit if unmounted while waiting for the 3rd fullscreen violation PATCH', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.updateViolations).mockReturnValueOnce(new Promise(() => {}))
    const options = createOptions({ fsViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))

    dispatchFullscreenExit()
    expect(options.doSubmitRef.current).not.toHaveBeenCalled()

    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
    })

    expect(options.doSubmitRef.current).not.toHaveBeenCalled()
  })

  it('auto-submits in preview mode on 3rd violation without calling updateViolations', () => {
    const options = createOptions({ isPreview: true, tabViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(testAPI.updateViolations).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('3 tab violations - auto submitting!')
    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)
    unmount()
  })

  it('records nothing when exiting and re-entering fullscreen within 250ms', () => {
    vi.useFakeTimers()
    const options = createOptions()
    const { unmount } = renderHook(() => useAntiCheat(options))
    setFullscreenElement(null)

    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'))
      vi.advanceTimersByTime(100)
      setFullscreenElement(document.documentElement)
      document.dispatchEvent(new Event('fullscreenchange'))
      vi.advanceTimersByTime(500)
    })

    expect(options.fsViolRef.current).toBe(0)
    expect(options.setFsViolations).not.toHaveBeenCalled()
    expect(options.setShowFsWarning).not.toHaveBeenCalled()
    expect(testAPI.updateViolations).not.toHaveBeenCalled()
    unmount()
  })

  it('re-checks fullscreenElement before recording a fullscreen violation', () => {
    vi.useFakeTimers()
    const options = createOptions()
    const { unmount } = renderHook(() => useAntiCheat(options))
    setFullscreenElement(null)

    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'))
      setFullscreenElement(document.documentElement)
      vi.advanceTimersByTime(250)
    })

    expect(options.fsViolRef.current).toBe(0)
    expect(options.setFsViolations).not.toHaveBeenCalled()
    expect(options.setShowFsWarning).not.toHaveBeenCalled()
    expect(testAPI.updateViolations).not.toHaveBeenCalled()
    unmount()
  })

  it('suppresses fullscreen and visibility violations while submitLockRef is true, while beforeunload still warns', () => {
    vi.useFakeTimers()
    const options = createOptions({ submitLockRef: { current: true } })
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    dispatchFullscreenExit()
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(options.fsViolRef.current).toBe(0)
    expect(options.tabViolRef.current).toBe(0)
    expect(options.setFsViolations).not.toHaveBeenCalled()
    expect(options.setTabViolations).not.toHaveBeenCalled()
    expect(options.setShowFsWarning).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(testAPI.updateViolations).not.toHaveBeenCalled()

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    act(() => window.dispatchEvent(beforeUnloadEvent))
    expect(beforeUnloadEvent.defaultPrevented).toBe(true)

    options.submitLockRef.current = false
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(options.tabViolRef.current).toBe(1)
    expect(testAPI.updateViolations).toHaveBeenCalledExactlyOnceWith(7, 3, { tab_violations: 1 })

    unmount()
  })

  it('cancels recording if submitLockRef becomes true during the 250ms fullscreen debounce window', () => {
    vi.useFakeTimers()
    const options = createOptions()
    const { unmount } = renderHook(() => useAntiCheat(options))

    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'))
      options.submitLockRef.current = true
      vi.advanceTimersByTime(250)
    })

    expect(options.fsViolRef.current).toBe(0)
    expect(testAPI.updateViolations).not.toHaveBeenCalled()
    unmount()
  })

  it('suppresses subsequent tab and fullscreen violations while the 3rd tab violation PATCH wait is in flight', async () => {
    vi.useFakeTimers()
    let resolvePatch!: (value: ApiResponse<ViolationUpdateResponse>) => void
    vi.mocked(testAPI.updateViolations).mockReturnValueOnce(
      new Promise(resolve => { resolvePatch = resolve }),
    )
    const options = createOptions({ tabViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))
    setDocumentHidden(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(options.tabViolRef.current).toBe(3)
    expect(testAPI.updateViolations).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledTimes(1)

    act(() => document.dispatchEvent(new Event('visibilitychange')))
    dispatchFullscreenExit()

    expect(options.tabViolRef.current).toBe(3)
    expect(options.fsViolRef.current).toBe(0)
    expect(options.setShowFsWarning).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(testAPI.updateViolations).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolvePatch(violationResponse())
      await Promise.resolve()
    })
    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)

    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(options.tabViolRef.current).toBe(4)

    unmount()
  })

  it('suppresses visibility violations while the 3rd fullscreen violation PATCH wait is in flight', async () => {
    vi.useFakeTimers()
    let resolvePatch!: (value: ApiResponse<ViolationUpdateResponse>) => void
    vi.mocked(testAPI.updateViolations).mockReturnValueOnce(
      new Promise(resolve => { resolvePatch = resolve }),
    )
    const options = createOptions({ fsViolRef: { current: 2 } })
    const { unmount } = renderHook(() => useAntiCheat(options))

    dispatchFullscreenExit()
    expect(options.fsViolRef.current).toBe(3)
    expect(testAPI.updateViolations).toHaveBeenCalledTimes(1)

    setDocumentHidden(true)
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    expect(options.tabViolRef.current).toBe(0)
    expect(options.fsViolRef.current).toBe(3)
    expect(toast).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(testAPI.updateViolations).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolvePatch(violationResponse())
      await Promise.resolve()
    })
    expect(options.doSubmitRef.current).toHaveBeenCalledExactlyOnceWith(true)
    unmount()
  })
})
