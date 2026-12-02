// Standalone runtime does not send Dot SaaS environment pin headers.

export function withEnvHeader(headers = {}) {
  return { ...headers }
}

export function recoverFromDeadEnvironmentPin() {
  return false
}
