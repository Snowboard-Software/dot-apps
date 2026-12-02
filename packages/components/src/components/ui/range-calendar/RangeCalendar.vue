<script setup>
  import {
    RangeCalendarRoot,
    RangeCalendarHeader,
    RangeCalendarHeading,
    RangeCalendarGrid,
    RangeCalendarCell,
    RangeCalendarHeadCell,
    RangeCalendarNext,
    RangeCalendarPrev,
    RangeCalendarGridHead,
    RangeCalendarGridBody,
    RangeCalendarGridRow,
    RangeCalendarCellTrigger,
  } from 'reka-ui'
  import { cn } from '@/lib/utils'
  import { shallowRef, watch } from 'vue'

  const props = defineProps({
    modelValue: { type: Object, default: undefined },
    // Mapped to Reka's `default-placeholder` (uncontrolled). Controlled
    // `:placeholder` without `@update:placeholder` would pin the calendar
    // to the original month, breaking the prev/next nav arrows.
    placeholder: { type: Object, default: undefined },
    numberOfMonths: { type: Number, default: 2 },
    class: { type: String, default: '' },
  })

  const emit = defineEmits(['update:modelValue'])

  // Reka's RangeCalendar is controlled whenever modelValue is provided, so
  // every emitted value must be fed back to it. Keep its in-progress start
  // date local while consumers decide when a complete range should commit.
  const draftValue = shallowRef(props.modelValue)

  const rangeKey = value => `${value?.start?.toString() ?? ''}..${value?.end?.toString() ?? ''}`

  watch(
    () => rangeKey(props.modelValue),
    () => {
      draftValue.value = props.modelValue
    }
  )

  function handleModelValueUpdate(value) {
    draftValue.value = value
    emit('update:modelValue', value)
  }
</script>

<template>
  <RangeCalendarRoot
    v-slot="{ grid, weekDays }"
    :model-value="draftValue"
    :default-placeholder="placeholder"
    :number-of-months="numberOfMonths"
    :class="cn('p-3', props.class)"
    @update:model-value="handleModelValueUpdate"
  >
    <RangeCalendarHeader class="relative flex w-full items-center justify-between pb-2">
      <RangeCalendarPrev
        class="inline-flex h-7 w-7 items-center justify-center rounded-md text-sm hover:bg-[hsl(var(--accent))]"
        style="border-radius: calc(var(--radius, 0.5rem) - 2px)"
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
      </RangeCalendarPrev>
      <RangeCalendarHeading class="text-sm font-medium" />
      <RangeCalendarNext
        class="inline-flex h-7 w-7 items-center justify-center rounded-md text-sm hover:bg-[hsl(var(--accent))]"
        style="border-radius: calc(var(--radius, 0.5rem) - 2px)"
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
      </RangeCalendarNext>
    </RangeCalendarHeader>

    <div class="flex gap-4">
      <RangeCalendarGrid v-for="month in grid" :key="month.value.toString()">
        <RangeCalendarGridHead>
          <RangeCalendarGridRow class="flex">
            <RangeCalendarHeadCell
              v-for="day in weekDays"
              :key="day"
              class="w-8 text-center text-xs font-normal text-[hsl(var(--muted-foreground))]"
            >
              {{ day }}
            </RangeCalendarHeadCell>
          </RangeCalendarGridRow>
        </RangeCalendarGridHead>
        <RangeCalendarGridBody>
          <RangeCalendarGridRow v-for="(weekDates, index) in month.rows" :key="`weekDate-${index}`" class="flex">
            <RangeCalendarCell
              v-for="weekDate in weekDates"
              :key="weekDate.toString()"
              :date="weekDate"
              class="relative p-0 text-center text-sm"
            >
              <RangeCalendarCellTrigger :day="weekDate" :month="month.value" class="range-calendar-day" />
            </RangeCalendarCell>
          </RangeCalendarGridRow>
        </RangeCalendarGridBody>
      </RangeCalendarGrid>
    </div>
  </RangeCalendarRoot>
</template>

<style scoped>
  /* Base day cell */
  .range-calendar-day {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    font-size: 0.875rem;
    cursor: pointer;
    transition:
      background-color 0.1s,
      color 0.1s;
    border-radius: calc(var(--radius, 0.5rem) - 4px);
  }

  .range-calendar-day:hover {
    background: hsl(var(--accent));
  }

  /* Outside month — faded */
  .range-calendar-day[data-outside-month] {
    color: hsl(var(--muted-foreground));
    opacity: 0.3;
  }

  /* Today — emphasized with ring that follows radius */
  .range-calendar-day[data-today] {
    font-weight: 700;
    outline: 1.5px solid hsl(var(--primary));
    outline-offset: -1.5px;
  }

  /* Highlighted range (during hover/drag) — subtle tint */
  .range-calendar-day[data-highlighted] {
    background: hsl(var(--primary) / 0.12);
    border-radius: 0;
  }

  /* Selected range (after confirmation) — middle days get subtle tint */
  .range-calendar-day[data-selected] {
    background: hsl(var(--primary) / 0.12);
    border-radius: 0;
  }

  /* Selection start and end — full primary color */
  .range-calendar-day[data-selection-start],
  .range-calendar-day[data-selection-end] {
    background: hsl(var(--primary)) !important;
    color: hsl(var(--primary-foreground)) !important;
  }

  .range-calendar-day[data-selection-start] {
    border-radius: calc(var(--radius, 0.5rem) - 4px) 0 0 calc(var(--radius, 0.5rem) - 4px);
  }

  .range-calendar-day[data-selection-end] {
    border-radius: 0 calc(var(--radius, 0.5rem) - 4px) calc(var(--radius, 0.5rem) - 4px) 0;
  }

  /* When start == end (single day selected) */
  .range-calendar-day[data-selection-start][data-selection-end] {
    border-radius: calc(var(--radius, 0.5rem) - 4px);
  }

  /* Disabled */
  .range-calendar-day[data-disabled] {
    opacity: 0.5;
    pointer-events: none;
  }
</style>
