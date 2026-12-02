import { provide } from 'vue'

export const APP_CONTEXT_KEY = Symbol('appContext')

/**
 * Provide app-level reactive data to child components.
 * Call this in AppPage, EmbedAppPage, and AppPreview.
 */
export function provideAppContext(ctx) {
  provide(APP_CONTEXT_KEY, ctx)
}
