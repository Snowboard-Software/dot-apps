// Standalone runtime renders directly without an iframe sandbox broker.

export function getActiveBroker() {
  return null
}

export function setActiveBroker() {
  return () => {}
}
