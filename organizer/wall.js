// Pure geometry for a bounded DOM window over a continuous thumbnail grid.
export function wallWindow({ count, width, height, scrollTop, minimum = 220, gap = 14, overscan = 2 }) {
  width = Math.max(1, width);
  const columns = Math.max(1, Math.floor((width + gap) / (minimum + gap)));
  const cardWidth = (width - gap * (columns - 1)) / columns;
  const cardHeight = Math.ceil(cardWidth * 9 / 16) + 106;
  const stride = cardHeight + gap, totalRows = Math.ceil(count / columns);
  const totalHeight = Math.max(0, totalRows * stride - gap);
  const top = Math.max(0, Math.min(scrollTop, totalHeight - height));
  const visibleRow = Math.floor(top / stride), endRow = Math.min(totalRows, Math.ceil((top + height) / stride));
  const first = Math.max(0, visibleRow - overscan), last = Math.min(totalRows, endRow + overscan);
  return { columns, cardHeight, stride, totalHeight, top: first * stride,
    start: first * columns, end: Math.min(count, last * columns),
    visibleStart: Math.min(count, visibleRow * columns), visibleEnd: Math.min(count, endRow * columns) };
}

export function orderScenes(scenes, order) {
  const compare = { 'dialogue-asc': (a, b) => a.dialogueCount - b.dialogueCount,
    'cg-desc': (a, b) => b.cgPages / Math.max(1, b.pages) - a.cgPages / Math.max(1, a.pages),
    'dynamic-desc': (a, b) => b.dynamicPages - a.dynamicPages }[order];
  return compare ? [...scenes].sort(compare) : scenes;
}
