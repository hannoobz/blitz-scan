import { createWorker, type Worker as TessWorker } from 'tesseract.js'
import type { OcrWord, OffscreenRequest, OffscreenResponse } from './types'

let workerPromise: Promise<TessWorker> | undefined

function getWorker(): Promise<TessWorker> {
  workerPromise ??= createWorker('eng', 1, {
    workerPath: chrome.runtime.getURL('tesseract/worker.min.js'),
    corePath: chrome.runtime.getURL('tesseract/core'),
    langPath: chrome.runtime.getURL('tesseract/lang'),
    workerBlobURL: false,
    cacheMethod: 'none',
    gzip: true,
  }).catch((err) => {
    workerPromise = undefined
    throw err
  })
  return workerPromise
}

async function normalizeToPng(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  const { width, height } = bitmap
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  return { png: await canvas.convertToBlob({ type: 'image/png' }), width, height }
}

async function run(src: string): Promise<OffscreenResponse> {
  const res = await fetch(src, { credentials: 'include' })
  if (!res.ok) throw new Error(`Could not load image (HTTP ${res.status})`)

  const { png, width, height } = await normalizeToPng(await res.blob())
  const worker = await getWorker()

  const { data } = await worker.recognize(png, {}, { blocks: true })

  const words: OcrWord[] = (data.blocks ?? [])
    .flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)))
    .map((w) => ({ text: w.text, confidence: w.confidence, bbox: { ...w.bbox } }))

  return { ok: true, words, width, height }
}

let queue: Promise<unknown> = Promise.resolve()

chrome.runtime.onMessage.addListener((msg: OffscreenRequest, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen' || msg.type !== 'OCR_RUN') return false

  queue = queue
    .catch(() => undefined)
    .then(() => run(msg.src))
    .then(sendResponse, (err: unknown) =>
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
    )
  return true
})
