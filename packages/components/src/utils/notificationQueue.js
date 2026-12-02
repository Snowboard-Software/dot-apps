// Simple notification queue for errors that occur before Pinia is initialized
let notificationQueue = []
let globalStore = null

// Set the global store reference once it's available
export function setGlobalStore(store) {
  globalStore = store
  // Process any queued notifications
  processQueue()
}

// Add a notification to the queue or show it immediately if store is available
export function showNotification(type, message, options) {
  if (globalStore && globalStore.notify) {
    // Store is available, show immediately
    globalStore.notify[type](message, options)
  } else {
    // Queue for later
    notificationQueue.push({ type, message, options })
  }
}

// Process any queued notifications
function processQueue() {
  if (globalStore && globalStore.notify && notificationQueue.length > 0) {
    notificationQueue.forEach(({ type, message, options }) => {
      globalStore.notify[type](message, options)
    })
    notificationQueue = []
  }
}

// Export convenience methods
export const notify = {
  error: (message, options) => showNotification('error', message, options),
  success: (message, options) => showNotification('success', message, options),
  info: (message, options) => showNotification('info', message, options),
}
