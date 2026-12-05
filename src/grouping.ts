import type { OcrGroup, OcrWord } from './types'

export function groupOcrWords(
  words: OcrWord[],
  gapMultiplier = 0.5,
  maxVerticalDifference = 6
): OcrGroup[] {
  const groups: OcrGroup[] = []

  for (const word of words) {
    const { x0, y0, x1, y1 } = word.bbox
    const centerY = (y0 + y1) / 2
    const wordHeight = y1 - y0

    const currentGroup = groups[groups.length - 1]

    if (!currentGroup) {
      groups.push({ words: [word], text: word.text, averageY: centerY, right: x1, bbox: { x0, y0, x1, y1 } })
      continue
    }

    const horizontalGap = x0 - currentGroup.right
    const groupHeight = currentGroup.bbox.y1 - currentGroup.bbox.y0
    const referenceHeight = Math.max(wordHeight, groupHeight)
    const dynamicHorizontalGap = referenceHeight * gapMultiplier
    const verticalDifference = Math.abs(centerY - currentGroup.averageY)

    const isSameGroup =
      horizontalGap <= dynamicHorizontalGap && verticalDifference <= maxVerticalDifference

    if (isSameGroup) {
      const previousCount = currentGroup.words.length
      currentGroup.words.push(word)
      currentGroup.text += ` ${word.text}`
      currentGroup.averageY += (centerY - currentGroup.averageY) / (previousCount + 1)
      currentGroup.right = Math.max(currentGroup.right, x1)
      currentGroup.bbox.x0 = Math.min(currentGroup.bbox.x0, x0)
      currentGroup.bbox.y0 = Math.min(currentGroup.bbox.y0, y0)
      currentGroup.bbox.x1 = Math.max(currentGroup.bbox.x1, x1)
      currentGroup.bbox.y1 = Math.max(currentGroup.bbox.y1, y1)
    } else {
      groups.push({ words: [word], text: word.text, averageY: centerY, right: x1, bbox: { x0, y0, x1, y1 } })
    }
  }

  return groups
}
