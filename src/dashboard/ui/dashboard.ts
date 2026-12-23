import type { Component } from '@earendil-works/pi-tui'
import { orderBy, partition } from 'lodash-es'

import type { SessionRecord } from '../../stores/state-store.js'
import {
  isProcessAlive,
  pruneSessions,
  toggleSessionStarred,
} from '../../stores/state-store.js'
import { jumpToSessionTmuxWindow } from '../tmux-jump.js'
import { Confirm } from './confirm.js'
import { SessionTable } from './session-table.js'
import type { Theme } from './theme.js'

export interface DashboardProps {
  tui: { requestRender: () => void }
  theme: Theme
  notifySymbol: string
  loadSessions: () => Promise<SessionRecord[]>
  onClose: () => void
  onDispose?: () => void
}

interface KillConfirm {
  sessionId: string
  dialog: Confirm
}

export class Dashboard implements Component {
  private readonly theme: Theme
  private readonly loadSessions: DashboardProps['loadSessions']
  private readonly onDispose: DashboardProps['onDispose']
  private readonly table: SessionTable
  private sessions: SessionRecord[]
  private disposed = false
  private confirmKill: KillConfirm | null = null

  constructor({
    tui,
    theme,
    notifySymbol,
    loadSessions,
    onClose,
    onDispose,
  }: DashboardProps) {
    this.theme = theme
    this.loadSessions = loadSessions
    this.onDispose = onDispose
    this.sessions = []
    this.table = new SessionTable({
      tui,
      theme,
      initialSessions: [],
      notifySymbol,
      onRefresh: () => {
        void this.refresh()
      },
      onToggleStar: (session) => {
        this.toggleStar(session)
      },
      onKillRequest: (session) => {
        this.requestKill(session)
      },
      onJump: (session) => {
        jumpToSessionTmuxWindow(session.pid)
      },
      onClose,
    })
  }

  private toggleStar(session: SessionRecord): void {
    void toggleSessionStarred(session.pid).then(() => {
      void this.refresh()
    })
  }

  private requestKill(session: SessionRecord): void {
    if (session.pid === process.pid) return
    this.confirmKill = {
      sessionId: session.sessionId,
      dialog: new Confirm({
        theme: this.theme,
        message: `Kill "${session.projectName}" (pid ${session.pid})?`,
        onConfirm: () => {
          this.killBySessionId(session.sessionId)
        },
        onCancel: () => {
          this.confirmKill = null
          this.table.tick()
        },
      }),
    }
    this.table.tick()
  }

  private killBySessionId(sessionId: string): void {
    const session = this.sessions.find((s) => s.sessionId === sessionId)
    if (!session) {
      this.confirmKill = null
      this.table.tick()
      return
    }
    try {
      process.kill(session.pid, 'SIGTERM')
    } catch {
      // ignore ESRCH etc.
    }
    this.confirmKill = null
    void this.refresh()
  }

  tick(): void {
    if (this.disposed) return
    this.table.tick()
  }

  async refresh(): Promise<void> {
    if (this.disposed) return
    try {
      await this.loadAndPrune()
    } catch {
      return
    }
    this.clearGoneConfirmKill()
  }

  private clearGoneConfirmKill(): void {
    if (this.disposed) return
    const pendingKill = this.confirmKill
    if (pendingKill === null) return
    const stillPending = this.sessions.some(
      (s) => s.sessionId === pendingKill.sessionId,
    )
    if (!stillPending) {
      this.confirmKill = null
    }
  }

  render(width: number): string[] {
    const footerLines =
      this.confirmKill !== null
        ? this.confirmKill.dialog.render(width)
        : this.table.hintLines(width)
    return [...this.table.render(width), '', ...footerLines]
  }

  handleInput(data: string): void {
    const confirm = this.confirmKill
    if (confirm) {
      confirm.dialog.handleInput(data)
      return
    }
    this.table.handleInput(data)
  }

  invalidate(): void {
    this.table.invalidate()
  }

  dispose(): void {
    this.disposed = true
    this.onDispose?.()
  }

  async loadAndPrune(): Promise<void> {
    const all = await this.loadSessions()
    const [alive, dead] = partition(all, (session) =>
      isProcessAlive(session.pid),
    )
    const deadUnstarred = dead.filter((s) => s.starred !== true)
    const starredDead = dead.filter(
      (s) => s.starred === true && s.state !== 'dead',
    )
    if (deadUnstarred.length > 0 || starredDead.length > 0) {
      await pruneSessions(
        deadUnstarred.map((s) => s.pid),
        starredDead.map((s) => s.pid),
      )
    }
    this.sessions = orderBy(
      [...alive, ...dead.filter((s) => s.starred === true)],
      [(session) => session.starred === true],
      ['desc'],
    )
    this.table.setSessions(this.sessions)
  }
}
