<template>
  <div
    class="flex flex-col items-center justify-center gap-3 rounded-xl border border-gray-200 px-6 py-8 text-center dark:border-gray-800"
  >
    <Icon icon="lucide:table" class="h-7 w-7 text-gray-400 dark:text-gray-500" />
    <div>
      <h3 class="text-sm font-medium text-gray-900 dark:text-gray-100">Table too large to display here</h3>
      <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">Download it to see the full results.</p>
    </div>
    <button class="gray-btn" :disabled="downloading" @click="download">
      <LoadingIcon v-if="downloading" class="mr-2 h-4 w-4" />
      <Icon v-else icon="lucide:download" class="mr-2 h-4 w-4" />
      <!-- The other label holds the cell unseen, so the centered button keeps its width while it prepares. -->
      <span class="label-stack" :data-alt="downloading ? 'Download CSV' : 'Preparing…'">
        <span>{{ downloading ? 'Preparing…' : 'Download CSV' }}</span>
      </span>
    </button>
    <p v-if="signInHref" class="text-sm text-ink-muted">
      <a :href="signInHref" target="_blank" rel="noopener noreferrer" class="link">Sign in</a>
      to download this data.
    </p>
    <p v-else-if="error" class="text-sm text-danger">{{ error }}</p>
  </div>
</template>

<script setup>
  import { ref } from 'vue'
  import { Icon } from '@iconify/vue'
  import axios from '@/axiosInstance'
  import LoadingIcon from './icons/LoadingIcon.vue'
  import { downloadBlob, signInToDownloadPath } from '@/utils/download'
  import { useOrgStore } from '@/stores/orgStore'
  import { useUserStore } from '@/stores/userStore'

  const props = defineProps({
    dfKey: { type: String, required: true },
    chatId: { type: String, required: true },
  })

  const orgStore = useOrgStore()
  const userStore = useUserStore()
  const downloading = ref(false)
  const error = ref('')
  const signInHref = ref('')

  async function download() {
    downloading.value = true
    error.value = ''
    signInHref.value = ''
    const endpoint = '/api/download_big_csv_agentic'
    const urlOrgId = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('org_id') : null
    const params = {
      chat_id: props.chatId,
      df_key: props.dfKey,
      org_id: orgStore.org?.id || userStore.user?.org_id || urlOrgId || undefined,
    }
    try {
      const response = await axios.get(endpoint, { params, responseType: 'blob' })
      const name = props.dfKey.startsWith('df_') ? props.dfKey.slice(3) : props.dfKey
      downloadBlob(new Blob([response.data]), `${name}.csv`)
    } catch (e) {
      console.error('Error downloading truncated table:', e)
      // Downloads are for signed-in members: a share link's viewer who is signed out signs in
      // on a new tab, which then downloads the file and leaves this page as it is.
      if (e.response?.status === 401) signInHref.value = signInToDownloadPath(endpoint, params)
      else error.value = 'Download failed. Try again.'
    } finally {
      downloading.value = false
    }
  }
</script>
