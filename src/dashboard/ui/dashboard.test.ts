import { Key, visibleWidth } from '@earendil-works/pi-tui'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  type MockInstance,
  vi,
} from 'vitest'

import type { SessionState } from '../../stores/consts.js'
import type { SessionRecord } from '../../stores/state-store.js'
import {
  isProcessAlive,
  pruneSessions,
  toggleSessionStarred,
} from '../../stores/state-store.js'
import { jumpToSessionTmuxWindow } from '../tmux-jump.js'
import { Dashboard } from './dashboard.js'
import type { Theme, ThemeColor } from './theme.js'

vi.mock('../tmux-jump.js', () => ({
  jumpToSessionTmuxWindow: vi.fn(),
}))

vi.mock('../../stores/state-store.js', () => ({
  toggleSessionStarred: vi.fn(),
  isProcessAlive: vi.fn(() => true),
  pruneSessions: vi.fn(async () => {}),
}))

const theme: Theme = {
  fg: (_color: ThemeColor, text: string) => `\x1b[90m${text}\x1b[0m`,
  underline: (text: string) => `\x1b[4m${text}\x1b[0m`,
}

const ANSI_RE =
  // eslint-disable-next-line no-control-regex
  /\[[0-9;?]*[ -/]*[@-~]/g
const stripAnsi = (line: string): string => line.replace(ANSI_RE, '')

function makeSession(overrides: Partial<SessionRecord>): SessionRecord {
  return {
    pid: 123,
    sessionId: 'abc123',
    cwd: '/tmp',
    projectName: 'proj',
    startedAt: Date.now(),
    state: 'idle',
    ...overrides,
  }
}

async function makeDashboard(
  sessions: SessionRecord[],
  overrides: Partial<{
    loadSessions: () => Promise<SessionRecord[]>
    onClose: () => void
    notifySymbol: string
  }> = {},
) {
  const loadSessions = overrides.loadSessions ?? (async () => sessions)
  const dashboard = new Dashboard({
    tui: { requestRender: () => {} },
    theme,
    notifySymbol: overrides.notifySymbol ?? '',
    loadSessions,
    onClose: overrides.onClose ?? (() => {}),
  })
  await dashboard.loadAndPrune()
  return dashboard
}
describe('Dashboard render clipping', () => {
  const longNameSession = makeSession({
    projectName: 'a-very-long-project-name-that-exceeds-any-narrow-width',
  })

  it('clips every line to the terminal width at narrow widths', async () => {
    const dashboard = await makeDashboard([longNameSession])
    for (const line of dashboard.render(40)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(40)
    }
    dashboard.dispose()
  })

  it('does not add ellipsis or padding at wide widths', async () => {
    const dashboard = await makeDashboard([longNameSession])
    for (const line of dashboard.render(200)) {
      expect(line).not.toContain('…')
      expect(line.endsWith(' ')).toBe(false)
    }
    dashboard.dispose()
  })

  it('wraps the footer hint units at width 20 without truncation', async () => {
    const dashboard = await makeDashboard([makeSession({})])
    const lines = dashboard.render(20)
    const visible = lines.map(stripAnsi)
    const header = visible.find((l) => l.includes('STATE'))
    expect(header).toBeDefined()
    if (!header) throw new Error('unreachable')
    expect(header.startsWith('  🔔 ★')).toBe(true)
    expect(header.endsWith('…')).toBe(true)
    const footer = visible.filter((l) => l.startsWith('['))
    expect(footer).toEqual([
      '[j/k/↑↓] move',
      '[g/G] top/bottom',
      '[enter] jump',
      '[space] star',
      '[x] kill',
      '[o] show/hide ids',
      '[r] refresh',
      '[q] close',
    ])
    dashboard.dispose()
  })

  it('keeps two units on one line when they fit the width exactly', async () => {
    const dashboard = await makeDashboard([makeSession({})])
    const unitA = '[j/k/↑↓] move'
    const unitB = '[g/G] top/bottom'
    const exactWidth =
      visibleWidth(unitA) + visibleWidth(' · ') + visibleWidth(unitB)
    const footer = dashboard
      .render(exactWidth)
      .map(stripAnsi)
      .filter((l) => l.startsWith('['))
    expect(footer[0]).toBe(`${unitA} · ${unitB}`)
    dashboard.dispose()
  })

  it('wraps the next unit when the exact fit is one column short', async () => {
    const dashboard = await makeDashboard([makeSession({})])
    const unitA = '[j/k/↑↓] move'
    const unitB = '[g/G] top/bottom'
    const narrowWidth =
      visibleWidth(unitA) + visibleWidth(' · ') + visibleWidth(unitB) - 1
    const footer = dashboard
      .render(narrowWidth)
      .map(stripAnsi)
      .filter((l) => l.startsWith('['))
    expect(footer[0]).toBe(unitA)
    expect(footer[1]).toBe(`${unitB} · [enter] jump`)
    dashboard.dispose()
  })

  it('truncates a single unit wider than the terminal', async () => {
    const dashboard = await makeDashboard([makeSession({})])
    const wideUnit = '[o] show/hide ids'
    const width = visibleWidth(wideUnit) - 1
    const footer = dashboard
      .render(width)
      .map(stripAnsi)
      .filter((l) => l.startsWith('['))
    const truncated = footer.find((l) => l.startsWith('[o] show'))
    expect(truncated).toBeDefined()
    if (!truncated) throw new Error('unreachable')
    expect(truncated.includes('…')).toBe(true)
    expect(visibleWidth(truncated)).toBeLessThanOrEqual(width)
    dashboard.dispose()
  })

  it('aligns header columns with session rows via the 2-char gutter', async () => {
    const dashboard = await makeDashboard([makeSession({ starred: true })])
    const lines = dashboard.render(200).map(stripAnsi)
    const header = lines.find((l) => l.includes('STATE'))
    const row = lines.find((l) => l.includes('proj'))
    expect(header).toBeDefined()
    expect(row).toBeDefined()
    if (!header || !row) throw new Error('unreachable')
    expect(header.indexOf('★')).toBe(row.indexOf('★'))
    expect(header.indexOf('PROJECT')).toBe(row.indexOf('proj'))
    expect(header.indexOf('STATE')).toBe(8)
    dashboard.dispose()
  })

  it('counts CJK project names by display width', async () => {
    const dashboard = await makeDashboard([
      makeSession({ projectName: '中文项目名' }),
    ])
    for (const line of dashboard.render(40)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(40)
    }
    dashboard.dispose()
  })
})

describe('hidden column toggle', () => {
  it('hides hidden columns by default and toggles with o', async () => {
    const dashboard = await makeDashboard([makeSession({})])
    try {
      const headerOf = () => {
        const lines = dashboard.render(200).map(stripAnsi)
        return lines.find((l) => l.includes('STATE') && l.includes('RUNNING'))
      }

      let header = headerOf()
      expect(header).toContain('STATE')
      expect(header).not.toContain('SESSION_ID')
      expect(header).not.toContain('PID')

      dashboard.handleInput('o')
      header = headerOf()
      expect(header).toContain('SESSION_ID')
      expect(header).toContain('PID')

      dashboard.handleInput('o')
      header = headerOf()
      expect(header).not.toContain('SESSION_ID')
      expect(header).not.toContain('PID')
    } finally {
      dashboard.dispose()
    }
  })
})

describe('summary running count', () => {
  // Activity-prefixed states are "recent activity" markers, not running.
  it.each<[SessionState]>([
    ['ui:custom:'],
    ['notify:test'],
    ['event:x'],
    ['tool_call:bash'],
  ])('%s state is not counted as running', async (state) => {
    const dashboard = await makeDashboard([makeSession({ state })])
    try {
      const line = dashboard
        .render(300)
        .map(stripAnsi)
        .find((l) => l.includes('total 1'))
      expect(line).toBeDefined()
      expect(line).toContain('running 0')
      expect(line).toContain('idle 1')
    } finally {
      dashboard.dispose()
    }
  })
})

describe('dashboard state display', () => {
  it('renders dashboard as state for the dashboard pid from env', async () => {
    const previous = process.env.PI_NOTIFY_DASHBOARD_PID
    process.env.PI_NOTIFY_DASHBOARD_PID = '123'
    const dashboard = await makeDashboard([
      makeSession({ pid: 123, state: 'idle' }),
    ])
    dashboard.handleInput('o')
    try {
      const row = dashboard
        .render(200)
        .map(stripAnsi)
        .find((l) => l.includes('abc123'))
      expect(row).toBeDefined()
      expect(row).toContain('dashboard')
      expect(row).not.toContain('idle')
    } finally {
      if (previous === undefined) delete process.env.PI_NOTIFY_DASHBOARD_PID
      else process.env.PI_NOTIFY_DASHBOARD_PID = previous
      dashboard.dispose()
    }
  })

  it('keeps real state for other pids', async () => {
    const dashboard = await makeDashboard([
      makeSession({ pid: 999, state: 'running' }),
    ])
    dashboard.handleInput('o')
    try {
      const row = dashboard
        .render(200)
        .map(stripAnsi)
        .find((l) => l.includes('abc123'))
      expect(row).toBeDefined()
      expect(row).toContain('running')
      expect(row).not.toContain('dashboard')
    } finally {
      dashboard.dispose()
    }
  })
})

describe('auto-refresh', () => {
  it('manual r triggers refresh', async () => {
    const loadSessions = vi.fn(async () => [makeSession({})])
    const dashboard = await makeDashboard([makeSession({})], { loadSessions })
    expect(loadSessions).toHaveBeenCalledTimes(1)
    dashboard.handleInput('r')
    await vi.waitFor(() => {
      expect(loadSessions).toHaveBeenCalledTimes(2)
    })
    dashboard.dispose()
  })

  it('dispose stops further refreshes', async () => {
    const loadSessions = vi.fn(async () => [makeSession({})])
    const dashboard = await makeDashboard([makeSession({})], { loadSessions })
    dashboard.dispose()
    dashboard.handleInput('r')
    expect(loadSessions).toHaveBeenCalledTimes(1)
  })
})

describe('selection navigation', () => {
  const rows = (dashboard: Dashboard) =>
    dashboard
      .render(200)
      .map(stripAnsi)
      .filter((l) => l.includes('proj'))

  it('starts with first row selected and moves with j/k and arrows', async () => {
    const dashboard = await makeDashboard([
      makeSession({ pid: 1, sessionId: 'abc123' }),
      makeSession({ pid: 2, sessionId: 'def456' }),
      makeSession({ pid: 3, sessionId: 'ghi789' }),
    ])
    try {
      dashboard.handleInput('o')
      let [first, second, third] = rows(dashboard)
      expect(first?.startsWith('> ')).toBe(true)
      expect(second?.startsWith('  ')).toBe(true)

      dashboard.handleInput('j')
      ;[first, second, third] = rows(dashboard)
      expect(first?.startsWith('  ')).toBe(true)
      expect(second?.startsWith('> ')).toBe(true)

      dashboard.handleInput('\x1b[B')
      ;[first, second, third] = rows(dashboard)
      expect(third?.startsWith('> ')).toBe(true)

      dashboard.handleInput('k')
      dashboard.handleInput('\x1b[A')
      ;[first, second, third] = rows(dashboard)
      expect(first?.startsWith('> ')).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })

  it('jumps to top with g and bottom with G', async () => {
    const dashboard = await makeDashboard([
      makeSession({ pid: 1, sessionId: 'abc123' }),
      makeSession({ pid: 2, sessionId: 'def456' }),
      makeSession({ pid: 3, sessionId: 'ghi789' }),
    ])
    try {
      dashboard.handleInput('o')

      dashboard.handleInput('j')
      dashboard.handleInput('g')
      expect(rows(dashboard)[0]?.startsWith('> ')).toBe(true)

      dashboard.handleInput('G')
      expect(rows(dashboard)[2]?.startsWith('> ')).toBe(true)
      expect(rows(dashboard)[0]?.startsWith('  ')).toBe(true)

      dashboard.handleInput('g')
      expect(rows(dashboard)[0]?.startsWith('> ')).toBe(true)

      dashboard.handleInput('G')
      dashboard.handleInput('G')
      expect(rows(dashboard)[2]?.startsWith('> ')).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })

  it('clamps selection at first and last row', async () => {
    const dashboard = await makeDashboard([
      makeSession({ pid: 1, sessionId: 'abc123' }),
      makeSession({ pid: 2, sessionId: 'def456' }),
    ])
    try {
      dashboard.handleInput('o')
      dashboard.handleInput('k')
      expect(rows(dashboard)[0]?.startsWith('> ')).toBe(true)

      dashboard.handleInput('j')
      dashboard.handleInput('j')
      const rowsNow = rows(dashboard)
      expect(rowsNow[0]?.startsWith('  ')).toBe(true)
      expect(rowsNow[1]?.startsWith('> ')).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })

  it('clamps selection to the last row after refresh shrinks the list', async () => {
    const shrunk = [makeSession({ pid: 3, sessionId: 'ghi789' })]
    const seed = [
      makeSession({ pid: 1, sessionId: 'abc123' }),
      makeSession({ pid: 2, sessionId: 'def456' }),
      makeSession({ pid: 4, sessionId: 'jkl012' }),
    ]
    const loadSessions = vi.fn(async () => shrunk)
    loadSessions.mockImplementationOnce(async () => seed)
    const dashboard = await makeDashboard([], { loadSessions })
    try {
      dashboard.handleInput('o')
      dashboard.handleInput('j')
      dashboard.handleInput('j')
      expect(rows(dashboard)[2]?.startsWith('> ')).toBe(true)

      dashboard.handleInput('r')
      await vi.waitFor(() => {
        expect(loadSessions).toHaveBeenCalledTimes(2)
      })

      dashboard.handleInput('j')
      const visible = rows(dashboard)
      expect(visible).toHaveLength(1)
      expect(visible[0]?.startsWith('> ')).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })

  it('no-ops on empty session list', async () => {
    const dashboard = await makeDashboard([])
    try {
      dashboard.handleInput('j')
      dashboard.handleInput('k')
      dashboard.handleInput('x')
      expect(
        dashboard.render(200).some((l) => stripAnsi(l).startsWith('> ')),
      ).toBe(false)
    } finally {
      dashboard.dispose()
    }
  })
})

describe('enter jump', () => {
  const jump = vi.mocked(jumpToSessionTmuxWindow)

  it('jumps to the selected session tmux window on enter', async () => {
    const dashboard = await makeDashboard([
      makeSession({ pid: 1, sessionId: 'abc123' }),
      makeSession({ pid: 2, sessionId: 'def456' }),
    ])
    try {
      dashboard.handleInput('j')
      dashboard.handleInput('\r')
      expect(jump).toHaveBeenCalledWith(2)
    } finally {
      dashboard.dispose()
      jump.mockClear()
    }
  })

  it('does not jump on empty session list', async () => {
    const dashboard = await makeDashboard([])
    try {
      dashboard.handleInput('\r')
      expect(jump).not.toHaveBeenCalled()
    } finally {
      dashboard.dispose()
      jump.mockClear()
    }
  })
})

describe('kill action', () => {
  let killSpy: ReturnType<typeof vi.spyOn>

  const rows = (dashboard: Dashboard) =>
    dashboard
      .render(200)
      .map(stripAnsi)
      .filter((l) => l.includes('proj'))

  it('kills the selected session with SIGTERM', async () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const loadSessions = vi.fn(async () => [
      makeSession({ pid: process.pid, sessionId: 'self001' }),
      makeSession({ pid: 999, sessionId: 'target1' }),
    ])
    const dashboard = await makeDashboard([], { loadSessions })
    try {
      dashboard.handleInput('o')
      dashboard.handleInput('j')
      expect(rows(dashboard)[1]?.startsWith('> ')).toBe(true)
      dashboard.handleInput('x')
      dashboard.handleInput('y')
      expect(killSpy).toHaveBeenCalledWith(999, 'SIGTERM')
      await vi.waitFor(() => {
        expect(loadSessions).toHaveBeenCalledTimes(2)
      })
    } finally {
      dashboard.dispose()
      killSpy.mockRestore()
    }
  })

  it('does not kill the dashboard own row', async () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const dashboard = await makeDashboard([
      makeSession({ pid: process.pid, sessionId: 'abc123' }),
    ])
    try {
      dashboard.handleInput('x')
      expect(killSpy).not.toHaveBeenCalled()
    } finally {
      dashboard.dispose()
      killSpy.mockRestore()
    }
  })

  it('ignores ESRCH errors from kill', async () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
    })
    const dashboard = await makeDashboard([
      makeSession({ pid: 999, sessionId: 'abc123' }),
    ])
    try {
      expect(() => {
        dashboard.handleInput('x')
      }).not.toThrow()
    } finally {
      dashboard.dispose()
      killSpy.mockRestore()
    }
  })
})

describe('selection degradation', () => {
  it('follows the selected session as the list shrinks', async () => {
    const loadSessions = vi.fn(async () => [
      makeSession({ pid: 2, sessionId: 'bbb' }),
    ])
    const dashboard = await makeDashboard(
      [
        makeSession({ pid: 1, sessionId: 'aaa' }),
        makeSession({ pid: 2, sessionId: 'bbb' }),
      ],
      { loadSessions },
    )
    try {
      dashboard.handleInput('r')
      await vi.waitFor(() => {
        expect(loadSessions).toHaveBeenCalled()
      })
      const visible = dashboard
        .render(200)
        .map(stripAnsi)
        .filter((l) => l.includes('proj'))
      expect(visible).toHaveLength(1)
      expect(visible[0]?.startsWith('> ')).toBe(true)

      const emptyRefresh = vi.fn(async () => [])
      const dashboard2 = await makeDashboard(
        [makeSession({ pid: 2, sessionId: 'abc123' })],
        { loadSessions: emptyRefresh },
      )
      try {
        dashboard2.handleInput('r')
        await vi.waitFor(() => {
          expect(emptyRefresh).toHaveBeenCalled()
        })
        const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
        try {
          dashboard2.handleInput('j')
          dashboard2.handleInput('x')
          expect(
            dashboard2.render(200).some((l) => stripAnsi(l).startsWith('> ')),
          ).toBe(false)
          expect(killSpy).not.toHaveBeenCalled()
        } finally {
          killSpy.mockRestore()
        }
      } finally {
        dashboard2.dispose()
      }
    } finally {
      dashboard.dispose()
    }
  })
})

describe('star toggle', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    vi.mocked(toggleSessionStarred).mockClear()
  })

  it('space calls toggleSessionStarred with the selected pid then refreshes', async () => {
    vi.mocked(toggleSessionStarred).mockResolvedValue(true)
    const loadSessions = vi.fn(async () => [makeSession({ pid: 42 })])
    const dashboard = await makeDashboard([makeSession({ pid: 42 })], {
      loadSessions,
    })
    try {
      dashboard.handleInput(' ')
      await flush()

      expect(toggleSessionStarred).toHaveBeenCalledWith(42)
      expect(loadSessions).toHaveBeenCalled()
    } finally {
      dashboard.dispose()
    }
  })

  it('does nothing on space with an empty list', async () => {
    const dashboard = await makeDashboard([], {
      loadSessions: vi.fn(async () => []),
    })
    try {
      dashboard.handleInput(' ')
      await flush()

      expect(toggleSessionStarred).not.toHaveBeenCalled()
    } finally {
      dashboard.dispose()
    }
  })

  it('keeps selection on the same session after a re-sorting refresh', async () => {
    const first = makeSession({ pid: 1 })
    const second = makeSession({ pid: 2 })
    const resorted = [{ ...second, starred: true }, first]
    const loadSessions = vi.fn(async () => resorted)
    loadSessions.mockImplementationOnce(async () => [first, second])
    const dashboard = await makeDashboard([], { loadSessions })
    try {
      dashboard.handleInput('j')
      dashboard.handleInput('r')
      await flush()

      const rows = dashboard
        .render(200)
        .map(stripAnsi)
        .filter((l) => l.includes('proj'))
      expect(rows[0]?.startsWith('> ')).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })
})

describe('kill confirmation', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  let killSpy: MockInstance
  let onClose: Mock
  let dashboard: Dashboard

  const confirming = () =>
    dashboard.render(200).some((l) => l.includes('[y] confirm'))

  beforeEach(async () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    onClose = vi.fn()
    dashboard = await makeDashboard([makeSession({ pid: 42 })], { onClose })
  })

  afterEach(() => {
    dashboard.dispose()
    killSpy.mockRestore()
  })

  it('x alone does not kill and shows the confirm line', async () => {
    dashboard.handleInput('x')
    expect(killSpy).not.toHaveBeenCalled()
    expect(confirming()).toBe(true)
  })

  it('x then y kills with SIGTERM and refreshes', async () => {
    const loadSessions = vi.fn(async () => [makeSession({ pid: 42 })])
    dashboard = await makeDashboard([makeSession({ pid: 42 })], {
      loadSessions,
      onClose,
    })
    dashboard.handleInput('x')
    expect(confirming()).toBe(true)
    dashboard.handleInput('y')
    expect(killSpy).toHaveBeenCalledWith(42, 'SIGTERM')
    await flush()
    expect(loadSessions).toHaveBeenCalled()
  })

  it('x then n cancels without killing', async () => {
    dashboard.handleInput('x')
    dashboard.handleInput('n')
    expect(killSpy).not.toHaveBeenCalled()
    expect(confirming()).toBe(false)
  })

  it('other keys cancel the confirmation without their own action', async () => {
    dashboard = await makeDashboard(
      [
        makeSession({ pid: 1, sessionId: 'a' }),
        makeSession({ pid: 2, sessionId: 'b' }),
      ],
      { onClose },
    )
    dashboard.handleInput('x')
    dashboard.handleInput('j')
    expect(killSpy).not.toHaveBeenCalled()
    expect(confirming()).toBe(false)
    const selected = dashboard
      .render(200)
      .map(stripAnsi)
      .filter((l) => l.includes('proj'))
    expect(selected[0]?.startsWith('> ')).toBe(true)
  })

  it('esc cancels the confirmation without closing the dashboard', async () => {
    dashboard.handleInput('x')
    dashboard.handleInput(Key.escape)
    expect(killSpy).not.toHaveBeenCalled()
    expect(confirming()).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('esc does not close the dashboard', async () => {
    dashboard.handleInput(Key.escape)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('x on own-pid session does not enter confirmation', async () => {
    dashboard = await makeDashboard([makeSession({ pid: process.pid })], {
      onClose,
    })
    dashboard.handleInput('x')
    expect(killSpy).not.toHaveBeenCalled()
    expect(confirming()).toBe(false)
  })

  it('y does nothing when the pending session is no longer present', async () => {
    dashboard.handleInput('x')
    Object.defineProperty(dashboard, 'sessions', { value: [] })
    dashboard.handleInput('y')
    expect(killSpy).not.toHaveBeenCalled()
    expect(confirming()).toBe(false)
  })

  it('y does not kill when the pid now belongs to a different session', async () => {
    dashboard = await makeDashboard(
      [makeSession({ pid: 42, sessionId: 'victim' })],
      {
        onClose,
        loadSessions: async () => [
          makeSession({ pid: 42, sessionId: 'impostor' }),
        ],
      },
    )
    dashboard.handleInput('x')
    dashboard.handleInput('r')
    await flush()
    dashboard.handleInput('y')
    expect(killSpy).not.toHaveBeenCalled()
    expect(confirming()).toBe(false)
  })

  it('cancels pending confirmation when the session disappears after refresh', async () => {
    dashboard = await makeDashboard([makeSession({ pid: 42 })], {
      onClose,
      loadSessions: async () => [],
    })
    dashboard.handleInput('x')
    dashboard.handleInput('r')
    await flush()
    expect(confirming()).toBe(false)
  })
})

describe('prune dead sessions', () => {
  const isAlive = vi.mocked(isProcessAlive)
  const prune = vi.mocked(pruneSessions)
  const rows = (dashboard: Dashboard) =>
    dashboard
      .render(200)
      .map(stripAnsi)
      .filter((l) => l.includes('proj'))

  beforeEach(() => {
    isAlive.mockClear()
    prune.mockClear()
  })

  it('prunes unstarred dead sessions and keeps alive ones', async () => {
    isAlive.mockImplementation((pid) => pid !== 2)
    const dashboard = await makeDashboard([
      makeSession({ pid: 1, sessionId: 'alive1' }),
      makeSession({ pid: 2, sessionId: 'dead001' }),
    ])
    try {
      dashboard.handleInput('o')
      expect(prune).toHaveBeenCalledTimes(1)
      expect(prune).toHaveBeenCalledWith([2], [])
      const visible = rows(dashboard)
      expect(visible.some((l) => l.includes('dead001'))).toBe(false)
      expect(visible.some((l) => l.includes('alive1'))).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })

  it('keeps starred dead sessions without pruning', async () => {
    isAlive.mockImplementation(() => false)
    const dashboard = await makeDashboard([
      makeSession({
        pid: 2,
        sessionId: 's1',
        projectName: 'starred-proj',
        starred: true,
      }),
    ])
    try {
      dashboard.handleInput('o')
      expect(prune).toHaveBeenCalledTimes(1)
      expect(prune).toHaveBeenCalledWith([], [2])
      expect(rows(dashboard).some((l) => l.includes('starred-proj'))).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })

  it('marks starred dead sessions as dead while keeping the row', async () => {
    isAlive.mockImplementation(() => false)
    const dashboard = await makeDashboard([
      makeSession({
        pid: 2,
        sessionId: 's1',
        projectName: 'starred-proj',
        state: 'running',
        starred: true,
      }),
    ])
    try {
      dashboard.handleInput('o')
      expect(prune).toHaveBeenCalledWith([], [2])
      expect(rows(dashboard).some((l) => l.includes('starred-proj'))).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })

  it('does not re-prune starred sessions already marked dead', async () => {
    isAlive.mockImplementation(() => false)
    const dashboard = await makeDashboard([
      makeSession({
        pid: 2,
        sessionId: 's1',
        projectName: 'starred-proj',
        state: 'dead',
        starred: true,
      }),
    ])
    try {
      dashboard.handleInput('o')
      expect(prune).not.toHaveBeenCalled()
      expect(rows(dashboard).some((l) => l.includes('starred-proj'))).toBe(true)
    } finally {
      dashboard.dispose()
    }
  })

  it('does not write when all sessions are alive', async () => {
    isAlive.mockImplementation(() => true)
    const dashboard = await makeDashboard([
      makeSession({ pid: 1, sessionId: 'a' }),
      makeSession({ pid: 2, sessionId: 'b' }),
    ])
    try {
      expect(prune).not.toHaveBeenCalled()
    } finally {
      dashboard.dispose()
    }
  })
})

describe('Dashboard unread icon', () => {
  it('renders the icon only on unread session rows and keeps columns aligned', async () => {
    const dashboard = await makeDashboard(
      [
        makeSession({ pid: 1, projectName: 'bell-proj', unread: true }),
        makeSession({ pid: 2, projectName: 'plain-proj' }),
      ],
      { notifySymbol: '🔔' },
    )
    const rows = dashboard.render(200).map(stripAnsi)
    const unreadRow = rows.find((l) => l.includes('bell-proj'))
    const readRow = rows.find((l) => l.includes('plain-proj'))
    expect(unreadRow).toBeDefined()
    expect(readRow).toBeDefined()
    if (!unreadRow || !readRow) throw new Error('unreachable')
    expect(unreadRow.includes('🔔')).toBe(true)
    expect(readRow.includes('🔔')).toBe(false)
    expect(readRow.indexOf('plain-proj')).toBe(unreadRow.indexOf('bell-proj'))
    dashboard.dispose()
  })

  it('aligns the header with data rows when the unread symbol is set', async () => {
    const dashboard = await makeDashboard(
      [
        makeSession({ pid: 1, projectName: 'bell-proj', unread: true }),
        makeSession({ pid: 2, projectName: 'plain-proj' }),
      ],
      { notifySymbol: '🔔' },
    )
    const rows = dashboard.render(200).map(stripAnsi)
    const header = rows.find((l) => l.includes('PROJECT'))
    expect(header).toBeDefined()
    if (!header) throw new Error('unreachable')
    const rowsByProject = ['bell-proj', 'plain-proj'].map((project) => {
      const row = rows.find((l) => l.includes(project))
      expect(row).toBeDefined()
      if (!row) throw new Error('unreachable')
      return [project, row] as const
    })
    for (const [project, row] of rowsByProject) {
      expect(header.indexOf('PROJECT')).toBe(row.indexOf(project))
    }
    dashboard.dispose()
  })

  it('aligns the header with data rows when the unread symbol is empty', async () => {
    const dashboard = await makeDashboard([
      makeSession({ pid: 1, projectName: 'bell-proj', unread: true }),
    ])
    const rows = dashboard.render(200).map(stripAnsi)
    const header = rows.find((l) => l.includes('PROJECT'))
    const row = rows.find((l) => l.includes('bell-proj'))
    expect(header).toBeDefined()
    expect(row).toBeDefined()
    if (!header || !row) throw new Error('unreachable')
    expect(header.indexOf('PROJECT')).toBe(row.indexOf('bell-proj'))
    dashboard.dispose()
  })

  it('does not truncate the last column when the unread symbol is set', async () => {
    const dashboard = await makeDashboard(
      [makeSession({ pid: 1, projectName: 'proj', unread: true })],
      { notifySymbol: '🔔' },
    )
    const rows = dashboard.render(200).map(stripAnsi)
    const row = rows.find((l) => l.includes('proj'))
    expect(row).toBeDefined()
    if (!row) throw new Error('unreachable')
    expect(row.includes('0s')).toBe(true)
    expect(visibleWidth(row)).toBe(200)
    dashboard.dispose()
  })

  it('keeps the empty-symbol column as a placeholder when the unread symbol is empty', async () => {
    const dashboard = await makeDashboard([
      makeSession({ pid: 1, projectName: 'bell-proj', unread: true }),
    ])
    const rows = dashboard.render(200).map(stripAnsi)
    const header = rows.find((l) => l.includes('PROJECT'))
    const row = rows.find((l) => l.includes('bell-proj'))
    expect(header).toBeDefined()
    expect(row).toBeDefined()
    if (!header || !row) throw new Error('unreachable')
    expect(header.includes('🔔')).toBe(true)
    expect(row.includes('🔔')).toBe(false)
    expect(header.indexOf('PROJECT')).toBe(row.indexOf('bell-proj'))
    dashboard.dispose()
  })
})
