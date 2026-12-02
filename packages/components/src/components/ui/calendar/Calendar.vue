<script setup>
  import { ref, computed, watch } from 'vue'
  import { cn } from '@/lib/utils'

  const props = defineProps({
    modelValue: { type: String, default: '' },
    class: { type: String, default: '' },
  })

  const emit = defineEmits(['update:modelValue'])

  const currentDate = ref(props.modelValue ? new Date(props.modelValue) : new Date())
  const viewYear = ref(currentDate.value.getFullYear())
  const viewMonth = ref(currentDate.value.getMonth())

  watch(
    () => props.modelValue,
    val => {
      if (val) {
        const d = new Date(val)
        viewYear.value = d.getFullYear()
        viewMonth.value = d.getMonth()
      }
    }
  )

  const daysInMonth = computed(() => new Date(viewYear.value, viewMonth.value + 1, 0).getDate())
  const firstDayOfWeek = computed(() => new Date(viewYear.value, viewMonth.value, 1).getDay())

  const monthName = computed(() =>
    new Date(viewYear.value, viewMonth.value).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  )

  const days = computed(() => {
    const arr = []
    for (let i = 0; i < firstDayOfWeek.value; i++) arr.push(null)
    for (let i = 1; i <= daysInMonth.value; i++) arr.push(i)
    return arr
  })

  function selectDay(day) {
    if (!day) return
    const date = `${viewYear.value}-${String(viewMonth.value + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    emit('update:modelValue', date)
  }

  function prevMonth() {
    if (viewMonth.value === 0) {
      viewMonth.value = 11
      viewYear.value--
    } else viewMonth.value--
  }

  function nextMonth() {
    if (viewMonth.value === 11) {
      viewMonth.value = 0
      viewYear.value++
    } else viewMonth.value++
  }

  function isSelected(day) {
    if (!day || !props.modelValue) return false
    const date = `${viewYear.value}-${String(viewMonth.value + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    return date === props.modelValue
  }

  function isToday(day) {
    if (!day) return false
    const today = new Date()
    return day === today.getDate() && viewMonth.value === today.getMonth() && viewYear.value === today.getFullYear()
  }
</script>

<template>
  <div :class="cn('p-3', props.class)">
    <div class="mb-2 flex items-center justify-between">
      <button
        type="button"
        class="inline-flex h-7 w-7 items-center justify-center rounded-md text-sm hover:bg-[hsl(var(--accent))]"
        @click="prevMonth"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <span class="text-sm font-medium">{{ monthName }}</span>
      <button
        type="button"
        class="inline-flex h-7 w-7 items-center justify-center rounded-md text-sm hover:bg-[hsl(var(--accent))]"
        @click="nextMonth"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
      </button>
    </div>
    <div class="mb-1 grid grid-cols-7 gap-0 text-center text-xs text-[hsl(var(--muted-foreground))]">
      <div v-for="d in ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']" :key="d" class="py-1">{{ d }}</div>
    </div>
    <div class="grid grid-cols-7 gap-0 text-center text-sm">
      <button
        v-for="(day, i) in days"
        :key="i"
        type="button"
        :disabled="!day"
        :class="
          cn(
            'inline-flex h-8 w-8 items-center justify-center rounded-md text-sm transition-colors',
            day ? 'cursor-pointer hover:bg-[hsl(var(--accent))]' : 'invisible',
            isSelected(day)
              ? 'bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] hover:bg-[hsl(var(--primary))]'
              : '',
            isToday(day) && !isSelected(day) ? 'bg-[hsl(var(--accent))] font-semibold' : ''
          )
        "
        @click="selectDay(day)"
      >
        {{ day }}
      </button>
    </div>
  </div>
</template>
