<script setup>
import { computed } from 'vue';

// How much of a rack's — or a whole system's — HP is used: the HP of the
// modules standing in its rows against the rows' rails added up, drawn as a
// bar with the numbers beside it. The `hp` object is the server's
// (services/rackHp.js); the organizer builds the same shape from the rows it
// is editing, so the bar moves as modules are dropped.
const props = defineProps({
  hp: { type: Object, default: null },
  // One line, no notes: for tight places like a rack's box on the floor plan.
  compact: { type: Boolean, default: false },
});

const fmt = (n) => String(Math.round((Number(n) || 0) * 100) / 100);
const capacity = computed(() => Number(props.hp?.capacity_hp) || 0);
const placed = computed(() => Number(props.hp?.placed_hp) || 0);
const over = computed(() => capacity.value > 0 && placed.value > capacity.value);
const percent = computed(() =>
  capacity.value > 0 ? Math.min(100, Math.round((placed.value / capacity.value) * 100)) : 0
);
const label = computed(() =>
  capacity.value > 0
    ? `${fmt(placed.value)} / ${fmt(capacity.value)} HP used`
    : `${fmt(props.hp?.inventory_hp)} HP of modules, no rows`
);
const free = computed(() => {
  const value = Number(props.hp?.free_hp) || 0;
  return value < 0 ? `${fmt(-value)} HP over` : `${fmt(value)} HP free`;
});
</script>

<template>
  <div class="hp-gauge" :class="{ compact, over }" data-test="hp-gauge">
    <div v-if="capacity > 0" class="hp-bar" role="meter" :aria-valuenow="placed" aria-valuemin="0" :aria-valuemax="capacity" :aria-label="label">
      <span class="hp-fill" :style="{ width: `${percent}%` }"></span>
    </div>
    <span class="hp-text" data-test="hp-used">{{ label }}</span>
    <span v-if="capacity > 0" class="hp-free" data-test="hp-free">{{ free }}</span>
    <template v-if="!compact">
      <span v-if="capacity > 0 && hp.unplaced_hp > 0" class="muted hp-note" data-test="hp-unplaced">
        {{ fmt(hp.unplaced_hp) }} HP not yet placed in a row
      </span>
      <span v-if="hp?.unknown_hp > 0" class="muted hp-note" data-test="hp-unknown">
        {{ hp.unknown_hp }} module{{ hp.unknown_hp === 1 ? '' : 's' }} with no HP stated
      </span>
    </template>
  </div>
</template>

<style scoped>
.hp-gauge { display: flex; flex-wrap: wrap; align-items: center; gap: 0.15rem 0.5rem; min-width: 9rem; font-size: 0.85rem; }
.hp-bar { flex: 1 0 100%; height: 6px; border-radius: 3px; background: var(--border-strong); overflow: hidden; }
.hp-fill { display: block; height: 100%; background: var(--accent); }
.over .hp-fill { background: var(--danger); }
.over .hp-free { color: var(--danger); }
.hp-free { color: var(--muted); }
.hp-note { flex: 1 0 100%; font-size: 0.8rem; }
.compact { min-width: 0; gap: 0.4rem; font-size: inherit; }
.compact .hp-bar { flex: 0 0 3rem; }
</style>
