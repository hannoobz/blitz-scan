import { groupOcrWords } from './grouping'
import type { BackgroundMessage, ContentMessage, OcrGroup, OcrWord } from './types'

const CONFIG = {
  minConfidence: 0.5,
  gapMultiplier: 1.2,
  maxVerticalDifference: 6,
  showTextByDefault: 0,
  showBoxesByDefault: true,
}

const CONF_KEY = 'ocrConfidence'
const TEXT_KEY = 'textState'

const isShowText = (v: unknown): v is SHOWTEXT =>
  typeof v === 'number' && v in SHOWTEXT

const isConfidence = (v: unknown): v is number =>
  typeof v === 'number' && v >= 0 && v <= 1

async function load<T>(
  key: string,
  fallback: T,
  validate: (v: unknown) => v is T,
): Promise<T> {
  try {
    const { [key]: v } = await chrome.storage.local.get({ [key]: fallback })
    return validate(v) ? v : fallback
  } catch {
    return fallback
  }
}

async function save<T>(key: string, value: T): Promise<void> {
  try {
    await chrome.storage.local.set({ [key]: value })
  } catch { }
}

enum SHOWTEXT {
  INVIS,
  BLACK,
  WHITE,
  RED
}

type Overlay = {
  img: HTMLImageElement
  root: HTMLDivElement
  layer: HTMLDivElement
  label: HTMLSpanElement
  groups: OcrGroup[]
  imageWidth: number
  imageHeight: number
  scale: number
  showText: number
  showBoxes: boolean
  confidence: number
  words: OcrWord[]
  destroy: () => void
}

let lastImg: HTMLImageElement | null = null
let overlay: Overlay | null = null

const measureCtx = document.createElement('canvas').getContext('2d')!

const MAX_ANCESTORS = 4
const MAX_NODES = 2000
const MIN_SIZE = 8

type Hit = { img: HTMLImageElement; direct: boolean }

function usable(img: HTMLImageElement): boolean {
  const r = img.getBoundingClientRect()
  return (
    r.width >= MIN_SIZE &&
    r.height >= MIN_SIZE &&
    !!(img.currentSrc || img.src) &&
    getComputedStyle(img).visibility !== 'hidden'
  )
}

function collectImages(start: Element): HTMLImageElement[] {
  const found: HTMLImageElement[] = []
  const stack: Element[] = [start]
  let visited = 0
  while (stack.length && visited++ < MAX_NODES) {
    const el = stack.pop()!
    if (el instanceof HTMLImageElement) {
      if (usable(el)) found.push(el)
      continue
    }
    if (el.shadowRoot) stack.push(...Array.from(el.shadowRoot.children))
    stack.push(...Array.from(el.children))
  }
  return found
}

const contains = (img: HTMLImageElement, x: number, y: number) => {
  const r = img.getBoundingClientRect()
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
}

function elementsDeep(
  root: Document | ShadowRoot,
  x: number,
  y: number,
  seen = new Set<Element>()
): Element[] {
  const out: Element[] = []
  for (const el of root.elementsFromPoint(x, y)) {
    if (seen.has(el)) continue
    seen.add(el)
    if (el.shadowRoot) out.push(...elementsDeep(el.shadowRoot, x, y, seen))
    out.push(el)
  }
  return out
}

function smallestContaining(imgs: HTMLImageElement[], x: number, y: number) {
  return imgs
    .filter((i) => contains(i, x, y))
    .sort((a, b) => {
      const ra = a.getBoundingClientRect()
      const rb = b.getBoundingClientRect()
      return ra.width * ra.height - rb.width * rb.height
    })[0]
}

function findImageAt(e: MouseEvent): Hit | null {
  const { clientX: x, clientY: y } = e
  const path = e.composedPath()

  const direct = path.find((n): n is HTMLImageElement => n instanceof HTMLImageElement)
  if (direct) return { img: direct, direct: true }

  const stacked = elementsDeep(document, x, y).find(
    (el): el is HTMLImageElement => el instanceof HTMLImageElement && usable(el)
  )
  if (stacked) return { img: stacked, direct: false }

  const target = path[0] instanceof Element ? path[0] : null
  if (!target) return null

  let el: Element | null = target
  for (let i = 0; el && i <= MAX_ANCESTORS; i++, el = el.parentElement) {
    const hit = smallestContaining(collectImages(el), x, y)
    if (hit) return { img: hit, direct: false }
  }

  const inside = collectImages(target)
  if (inside.length === 1) return { img: inside[0], direct: false }

  return null
}

let lastDetect = { x: -1, y: -1, t: 0 }
function detect(e: MouseEvent) {
  const now = performance.now()
  if (e.clientX === lastDetect.x && e.clientY === lastDetect.y && now - lastDetect.t < 800) return
  lastDetect = { x: e.clientX, y: e.clientY, t: now }

  const hit = findImageAt(e)
  lastImg = hit?.img ?? null

  try {
    const msg: BackgroundMessage = { type: 'IMG_STATE', visible: !!hit && !hit.direct }
    chrome.runtime.sendMessage(msg)?.catch?.(() => undefined)
  } catch {
  }
}
document.addEventListener('mousedown', (e) => e.button === 2 && detect(e), true)
document.addEventListener('contextmenu', detect, true)

chrome.runtime.onMessage.addListener((msg: ContentMessage, _sender, sendResponse) => {
  switch (msg.type) {
    case 'OCR_STATUS':
      if (!lastImg) break
      if (msg.status === 'scanning') mount(lastImg, 'Scanning…')
      else if (overlay) overlay.label.textContent = `OCR failed: ${msg.message}`
      break

    case 'OCR_RESULT':
      if (overlay) showResult(overlay, msg.words, msg.imageWidth, msg.imageHeight)
      break

    case 'GET_IMAGE_SRC':
      sendResponse({ src: lastImg ? lastImg.currentSrc || lastImg.src : undefined })
      break

    case 'GET_IMAGE_DATA':
      readImageAsDataUrl().then((dataUrl) => sendResponse({ dataUrl }), () => sendResponse({}))
      return true
  }
  return false
})

async function readImageAsDataUrl(): Promise<string> {
  if (!lastImg) throw new Error('no image')
  const blob = await (await fetch(lastImg.currentSrc || lastImg.src)).blob()
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(fr.result as string)
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(blob)
  })
}

function style<T extends HTMLElement>(el: T, s: Partial<CSSStyleDeclaration>): T {
  Object.assign(el.style, s)
  return el
}

function mount(img: HTMLImageElement, labelText: string) {
  overlay?.destroy()

  const root = document.createElement('div')
  root.style.setProperty('all', 'initial')
  style(root, {
    position: 'fixed',
    zIndex: '2147483647',
    pointerEvents: 'none',
  })

  const layer = style(document.createElement('div'), { position: 'absolute', inset: '0' })
  root.append(layer)

  const bar = style(document.createElement('div'), {
    position: 'absolute',
    top: '0px',
    right: '0px',
    display: 'flex',
    gap: '4px',
    alignItems: 'center',
    padding: '3px 6px',
    background: 'rgba(20,20,20,.88)',
    color: '#fff',
    font: '12px/1.2 system-ui, sans-serif',
    borderRadius: '6px',
    pointerEvents: 'auto',
    width: 'max-content',
    maxWidth: 'calc(100vw - 16px)',
    whiteSpace: 'nowrap',
  })

  const label = document.createElement('span')
  label.textContent = labelText
  bar.append(label)
  root.append(bar)

  bar.style.cursor = 'grab'
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button, input, label')) return
    e.preventDefault()
    bar.setPointerCapture(e.pointerId)
    bar.style.cursor = 'grabbing'

    const barRect = bar.getBoundingClientRect()
    const gx = e.clientX - barRect.left
    const gy = e.clientY - barRect.top

    const move = (ev: PointerEvent) => {
      const rr = root.getBoundingClientRect()
      style(bar, {
        right: 'auto',
        left: `${ev.clientX - rr.left - gx}px`,
        top: `${ev.clientY - rr.top - gy}px`,
      })
    }
    const up = (ev: PointerEvent) => {
      bar.releasePointerCapture(ev.pointerId)
      bar.style.cursor = 'grab'
      bar.removeEventListener('pointermove', move)
      bar.removeEventListener('pointerup', up)
      bar.removeEventListener('pointercancel', up)
    }
    bar.addEventListener('pointermove', move)
    bar.addEventListener('pointerup', up)
    bar.addEventListener('pointercancel', up)
  })

  const o: Overlay = {
    img,
    root,
    layer,
    label,
    groups: [],
    imageWidth: img.naturalWidth || 1,
    imageHeight: img.naturalHeight || 1,
    scale: 0,
    showText: CONFIG.showTextByDefault,
    showBoxes: CONFIG.showBoxesByDefault,
    confidence: CONFIG.minConfidence,
    words: [],
    destroy: () => undefined,
  }

  const form = (
    text: string,
    placeholder: string,
    min: number,
    max: number,
    step: number,
    onChange: (event: Event) => void
  ) => {
    const group = style(document.createElement('div'), {
      display: 'inline-flex',
      alignItems: 'stretch',
      verticalAlign: 'middle',
    });

    const l = style(document.createElement("label"), {
      padding: '1px 6px',
      border: '1px solid rgba(255,255,255,.35)',
      borderRight: 'none',
      borderRadius: '4px 0 0 4px',
      font: 'inherit',
      cursor: 'text',
    });

    const f = style(document.createElement('input'), {
      all: 'unset',
      boxSizing: 'border-box',
      width: '65px',
      minWidth: '0',
      padding: '1px 6px',
      border: '1px solid rgba(255,255,255,.35)',
      borderRadius: '0 4px 4px 0',
      font: 'inherit',
    });

    f.id = "text" + text;
    f.name = "text" + text;
    f.type = 'number';
    f.min = String(min);
    f.max = String(max);
    f.step = String(step);
    f.placeholder = placeholder;
    f.value = placeholder;

    l.htmlFor = f.id;
    l.textContent = text;

    f.addEventListener('input', onChange);

    group.append(l, f);
    bar.append(group);

    return f;
  };

  const btn = (text: string, onClick: () => void) => {
    const b = style(document.createElement('button'), {
      all: 'unset',
      cursor: 'pointer',
      padding: '1px 6px',
      border: '1px solid rgba(255,255,255,.35)',
      borderRadius: '4px',
      font: 'inherit',
      width: 'fit-content'
    })
    b.textContent = text
    b.addEventListener('click', onClick)
    bar.append(b)
    return b
  }

  const showText = btn('Text', () => {
    o.showText = (o.showText + 1) % Math.floor(Object.keys(SHOWTEXT).length / 2)
    save(TEXT_KEY, o.showText)
    applyVisibility(o)
  })

  load(TEXT_KEY, CONFIG.showTextByDefault, isShowText).then((v) => {
    if (overlay !== o) return
    o.showText = v
    showText.value = String(v)
    applyVisibility(o)
  })

  btn('Boxes', () => {
    o.showBoxes = !o.showBoxes
    applyVisibility(o)
  })
  const confidenceInput = form("Confidence", `${o.confidence}`, 0, 1, 0.1, (e) => {
    const value = (e.target as HTMLInputElement).valueAsNumber
    if (Number.isNaN(value)) return
    o.confidence = Math.min(1, Math.max(0, value))
    save(CONF_KEY, o.confidence)
    if (o.words.length) regroup(o)
  });

  load(CONF_KEY, CONFIG.minConfidence, isConfidence).then((v) => {
    if (overlay !== o) return
    o.confidence = v
    confidenceInput.value = String(v)
    if (o.words.length) regroup(o)
  })

  btn('Copy all', () => {
    copyText(o.groups.map((g) => g.text.trim()).join('\n'))
    label.textContent = 'Copied'
  })
  btn('✕', () => o.destroy())

  let raf = 0
  const schedule = () => {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => (o.img.isConnected ? place(o) : o.destroy()))
  }
  const ro = new ResizeObserver(schedule)
  ro.observe(img)
  addEventListener('scroll', schedule, { capture: true, passive: true })
  addEventListener('resize', schedule)

  const onCopy = (event: ClipboardEvent) => {
    const selection = getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return
    const range = selection.getRangeAt(0)
    const anc = range.commonAncestorContainer
    const selectionRoot = anc.nodeType === Node.ELEMENT_NODE ? anc : anc.parentNode
    if (!selectionRoot || !root.contains(selectionRoot)) return

    const selectedGroups = Array.from(
      range.cloneContents().querySelectorAll<HTMLElement>('[data-ocr-group]')
    )
    if (selectedGroups.length < 2) return

    event.clipboardData?.setData('text/plain', selectedGroups.map((g) => g.textContent ?? '').join('\n'))
    event.preventDefault()
  }
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && o.destroy()
  document.addEventListener('copy', onCopy)
  document.addEventListener('keydown', onKey)

  o.destroy = () => {
    cancelAnimationFrame(raf)
    ro.disconnect()
    removeEventListener('scroll', schedule, true)
    removeEventListener('resize', schedule)
    document.removeEventListener('copy', onCopy)
    document.removeEventListener('keydown', onKey)
    root.remove()
    if (overlay === o) overlay = null
  }

  document.documentElement.append(root)
  overlay = o
  place(o)
}

function showResult(o: Overlay, words: OcrWord[], imageWidth: number, imageHeight: number) {
  o.imageWidth = imageWidth
  o.imageHeight = imageHeight
  o.words = words
  regroup(o)
}

function regroup(o: Overlay) {
  const confident = o.words.filter((w) => w.confidence / 100 >= o.confidence)
  o.groups = groupOcrWords(confident, CONFIG.gapMultiplier, CONFIG.maxVerticalDifference)
  o.label.textContent = o.groups.length ? `${o.groups.length} text lines` : 'No text found'
  o.scale = 0
  place(o)
}

function place(o: Overlay) {
  const r = o.img.getBoundingClientRect()
  const cs = getComputedStyle(o.img)
  const num = (v: string) => parseFloat(v) || 0
  const left = r.left + num(cs.borderLeftWidth) + num(cs.paddingLeft)
  const top = r.top + num(cs.borderTopWidth) + num(cs.paddingTop)
  const width = r.width - num(cs.borderLeftWidth) - num(cs.borderRightWidth) - num(cs.paddingLeft) - num(cs.paddingRight)
  const height = r.height - num(cs.borderTopWidth) - num(cs.borderBottomWidth) - num(cs.paddingTop) - num(cs.paddingBottom)

  style(o.root, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })

  const k = width / o.imageWidth
  if (Math.abs(k - o.scale) > 0.001) {
    o.scale = k
    renderGroups(o)
  }
}

function applyVisibility(o: Overlay) {
  let style: string;
  let bgColor: string;
  let border: string;
  switch (o.showText) {
    case SHOWTEXT.INVIS:
      style = `rgba(255,255,255,0)`
      bgColor = `rgba(255, 0, 0, 0.045`
      border = '1px solid rgba(255, 0, 0, 0.95)'
      break;
    case SHOWTEXT.BLACK:
      style = `rgba(0,0,0,1)`
      bgColor = `rgba(255, 255, 255, 0.95`
      border = '1px solid rgba(0, 0, 0, 0.95)'
      break;
    case SHOWTEXT.WHITE:
      style = `rgba(255,255,255,1)`
      bgColor = `rgba(0, 0, 0, 0.75`
      border = '1px solid rgba(0, 0, 0, 0.95)'
      break;
    case SHOWTEXT.RED:
      style = `rgba(255,0,0,1)`
      bgColor = `rgba(255, 255, 255, 0.75`
      border = '1px solid rgba(0, 0, 0, 0.95)'
      break;
    default:
      style = `rgba(255,255,255,1)`
      bgColor = `rgba(255, 0, 0, 0.045`
      border = '1px solid rgba(255, 0, 0, 0.35)'
      break;
  }
  o.layer.style.color = style
  o.layer.querySelectorAll<HTMLElement>('[data-ocr-box]').forEach((b) => {
    b.style.display = o.showBoxes ? 'block' : 'none'
    b.style.backgroundColor = bgColor
    b.style.border = border
  })
}

function renderGroups(o: Overlay) {
  const { layer, scale: k } = o
  layer.replaceChildren()

  o.groups.forEach((group, key) => {
    const { x0, y0, x1, y1 } = group.bbox

    const fontSize = (y1 - y0) * k
    const bboxWidth = (x1 - x0) * k
    const groupText = group.text.trim()

    measureCtx.font = `${fontSize}px Arial`
    const textWidth = measureCtx.measureText(groupText).width
    const ratioW = textWidth > 0 ? bboxWidth / textWidth : 1

    const box = style(document.createElement('div'), {
      position: 'absolute',
      top: `${y0 * k}px`,
      left: `${x0 * k}px`,
      width: `${bboxWidth}px`,
      height: `${(y1 - y0) * k}px`,
      boxSizing: 'border-box',
      pointerEvents: 'none',
      zIndex: '1',
    })
    box.dataset.ocrBox = ''

    const text = style(document.createElement('div'), {
      position: 'absolute',
      top: `${y0 * k - 2}px`,
      left: `${x0 * k}px`,
      margin: '0',
      padding: '0',
      fontFamily: 'Arial',
      fontSize: `${fontSize}px`,
      lineHeight: 'normal',
      transform: `scaleX(${ratioW})`,
      transformOrigin: 'top left',
      whiteSpace: 'nowrap',
      zIndex: '2',
      pointerEvents: 'auto',
      cursor: 'text',
    })
    text.style.setProperty('user-select', 'text', 'important')
    text.style.setProperty('-webkit-user-select', 'text', 'important')
    text.className = '__ocr_ext_t'
    text.dataset.ocrGroup = String(key)
    text.textContent = groupText

    layer.append(box, text)
  })

  applyVisibility(o)
}

function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => legacyCopy(text))
  } else legacyCopy(text)
}
function legacyCopy(text: string) {
  const ta = document.createElement('textarea')
  ta.value = text
  style(ta, { position: 'fixed', opacity: '0' })
  document.documentElement.append(ta)
  ta.select()
  document.execCommand('copy')
  ta.remove()
}
