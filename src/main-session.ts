let mainSessionId: string | undefined

export function claimMainSession(sessionId: string): boolean {
  mainSessionId ??= sessionId
  return mainSessionId === sessionId
}

export function releaseMainSession(sessionId: string): void {
  if (mainSessionId === sessionId) mainSessionId = undefined
}
