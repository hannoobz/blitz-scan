import type { BackgroundMessage, ContentMessage, OffscreenRequest, OffscreenResponse } from './types'

const MENU_ID = 'scan-image'
const DEEP_MENU_ID = 'scan-image-deep'

const SELECTION_CSS = `.__ocr_ext_t::selection{background:rgba(51,144,255,.45)!important;}`

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: 'Scan image', contexts: ['image'] })
    chrome.contextMenus.create({
      id: DEEP_MENU_ID,
      title: 'Scan image',
      contexts: ['page', 'frame', 'link', 'selection', 'editable', 'video', 'audio'],
      visible: false,
    })
  })
})

let creating: Promise<void> | undefined
async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
  })
  if (existing.length) return
  creating ??= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS' as chrome.offscreen.Reason],
      justification: 'Run the Tesseract.js OCR engine in a Web Worker',
    })
    .finally(() => {
      creating = undefined
    })
  await creating
}

async function scanImage(tabId: number, frameId: number, srcUrl: string) {
  const send = (m: ContentMessage) =>
    chrome.tabs.sendMessage(tabId, m, { frameId }).catch(() => undefined)

  await chrome.scripting
    .insertCSS({ target: { tabId, frameIds: [frameId] }, css: SELECTION_CSS })
    .catch(() => undefined)
  await send({ type: 'OCR_STATUS', status: 'scanning' })

  try {
    let src = srcUrl

    if (src.startsWith('blob:')) {
      const reply = await chrome.tabs.sendMessage(tabId, { type: 'GET_IMAGE_DATA' } satisfies ContentMessage, { frameId })
      if (!reply?.dataUrl) throw new Error('Could not read this image from the page')
      src = reply.dataUrl
    }

    await ensureOffscreen()
    const res: OffscreenResponse = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'OCR_RUN',
      src,
    } satisfies OffscreenRequest)

    if (!res?.ok) throw new Error(res?.error ?? 'OCR failed')
    await send({ type: 'OCR_RESULT', words: res.words, imageWidth: res.width, imageHeight: res.height })
  } catch (err) {
    await send({ type: 'OCR_STATUS', status: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id == null) return
  const tabId = tab.id
  const frameId = info.frameId ?? 0

  if (info.menuItemId === MENU_ID && info.srcUrl) {
    void scanImage(tabId, frameId, info.srcUrl)
  } else if (info.menuItemId === DEEP_MENU_ID) {
    chrome.tabs
      .sendMessage(tabId, { type: 'GET_IMAGE_SRC' } satisfies ContentMessage, { frameId })
      .then((reply?: { src?: string }) => {
        if (reply?.src) void scanImage(tabId, frameId, reply.src)
      })
      .catch(() => undefined)
  }
})

chrome.runtime.onMessage.addListener((msg: BackgroundMessage) => {
  if (msg?.type === 'IMG_STATE') {
    chrome.contextMenus.update(DEEP_MENU_ID, { visible: msg.visible }).catch?.(() => undefined)
  }
  return false
})

declare const __TEST__: boolean
if (__TEST__) (globalThis as unknown as Record<string, unknown>).scanImage = scanImage
