export const PALETTE = [
  "#F59E0B", "#10B981", "#3B82F6", "#EF4444", "#8B5CF6",
  "#EC4899", "#14B8A6", "#F97316", "#84CC16", "#06B6D4",
  "#A78BFA", "#FB7185", "#34D399", "#FBBF24", "#60A5FA",
];

export const startOf = (time) => (time || "").split("-")[0].trim();

export const coveredTimes = (PERIOD_SLOTS = [], time, span = 1) => {
  const i = PERIOD_SLOTS.findIndex((p) => p.time === time);
  if (i === -1) return [time];
  return PERIOD_SLOTS.slice(i, i + (span || 1)).map((p) => p.time);
};

export const isAdjacentPeriod = (PERIOD_SLOTS = [], SLOTS = [], i0, i1) => {
  const a = SLOTS.findIndex((s) => s.time === PERIOD_SLOTS[i0]?.time);
  const b = SLOTS.findIndex((s) => s.time === PERIOD_SLOTS[i1]?.time);
  return a !== -1 && b === a + 1;
};
