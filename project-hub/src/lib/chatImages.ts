import type { ChatImage } from '@/lib/claudeSessions'

// Images pasted (or attached) into the Claude chat composer. The API takes
// PNG, JPEG, GIF and WebP up to 5 MB, and works best at up to ~1568 px on the
// long side, so larger images are scaled down before they're sent.

const TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_SIDE = 2000
const MAX_BYTES = 3_700_000 // base64 of this stays under the 5 MB limit

export const MAX_IMAGES = 20

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error ?? new Error('Could not read the image'))
    r.readAsDataURL(blob)
  })
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Not an image StashHub can read'))
    img.src = url
  })
}

function toImage(url: string): ChatImage {
  const [head, data] = url.split(',', 2)
  const mediaType = /^data:([^;]+)/.exec(head)?.[1] ?? 'image/png'
  return { mediaType, data, url }
}

/** A pasted or picked file as an image to send, scaled down when it's too big. */
export async function imageFromFile(file: Blob): Promise<ChatImage> {
  const url = await readDataUrl(file)
  const img = await loadImage(url)
  const side = Math.max(img.naturalWidth, img.naturalHeight)
  if (TYPES.has(file.type) && side <= MAX_SIDE && file.size <= MAX_BYTES) return toImage(url)

  // Too big, or a type the API doesn't take (e.g. BMP): redraw it.
  const scale = Math.min(1, MAX_SIDE / side)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
  // PNG keeps screenshots sharp; fall back to JPEG when PNG is still too large.
  let out = canvas.toDataURL('image/png')
  if (out.length * 0.75 > MAX_BYTES) out = canvas.toDataURL('image/jpeg', 0.88)
  return toImage(out)
}

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|bmp)$/i

/**
 * The image files in a paste or drop: a screenshot comes as an image item; a
 * file copied in Explorer comes as a file, sometimes with no type, so its name decides.
 */
export function imageFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  const isImage = (f: File) => f.type.startsWith('image/') || IMAGE_NAME.test(f.name)
  const fromItems = Array.from(data.items)
    .filter((i) => i.kind === 'file')
    .map((i) => i.getAsFile())
    .filter((f): f is File => !!f && isImage(f))
  return fromItems.length ? fromItems : Array.from(data.files).filter(isImage)
}
