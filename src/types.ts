export type OcrWord = {
  text: string
  confidence: number
  bbox: { x0: number; y0: number; x1: number; y1: number }
}

export type OcrGroup = {
  words: OcrWord[]
  text: string
  averageY: number
  right: number
  bbox: { x0: number; y0: number; x1: number; y1: number }
}

export type OffscreenRequest = { target: 'offscreen'; type: 'OCR_RUN'; src: string }
export type OffscreenResponse =
  | { ok: true; words: OcrWord[]; width: number; height: number }
  | { ok: false; error: string }

export type ContentMessage =
  | { type: 'OCR_STATUS'; status: 'scanning' }
  | { type: 'OCR_STATUS'; status: 'error'; message: string }
  | { type: 'OCR_RESULT'; words: OcrWord[]; imageWidth: number; imageHeight: number }
  | { type: 'GET_IMAGE_DATA' }
  | { type: 'GET_IMAGE_SRC' }

export type BackgroundMessage = { type: 'IMG_STATE'; visible: boolean }
