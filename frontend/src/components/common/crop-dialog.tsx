import { Loader2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ReactCrop, { centerCrop, makeAspectCrop, type PercentCrop } from 'react-image-crop'
import 'react-image-crop/dist/ReactCrop.css'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { cropImage } from '@/lib/image'

/** Frame shapes: free, or held to a fixed shape while it is resized. */
export type CropShape = 'free' | 'square'
const ASPECT: Record<CropShape, number | undefined> = { free: undefined, square: 1 }

/** A frame of `aspect` (or 90 % × 90 % when free), centred on an image of w × h. */
function startFrame(aspect: number | undefined, w: number, h: number): PercentCrop {
  if (!aspect) return { unit: '%', x: 5, y: 5, width: 90, height: 90 }
  return centerCrop(makeAspectCrop({ unit: '%', width: 90 }, aspect, w, h), w, h)
}

/**
 * Crop a chosen image before it is used. The frame can be moved, and resized
 * from its corners and edges; `shapes` are the frame shapes offered, the first
 * one chosen at the start. Gives back the cropped JPEG, already shrunk for upload.
 */
export function CropDialog({
  file,
  shapes = ['square', 'free'],
  round = false,
  maxSize = 640,
  onCancel,
  onCropped,
  onSkip,
}: {
  /** The image to crop; null keeps the dialog closed. */
  file: Blob | null
  shapes?: CropShape[]
  /** Show a round guide for the square frame (the photo itself stays square). */
  round?: boolean
  /** Longest side of the result, in pixels. */
  maxSize?: number
  onCancel: () => void
  onCropped: (blob: Blob) => void
  /** When given, a button to use the whole image uncropped. */
  onSkip?: () => void
}) {
  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url)
    },
    [url],
  )
  const [busy, setBusy] = useState(false)

  return (
    <Dialog open={Boolean(file)} onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent className="sm:max-w-lg">
        {file && url && (
          // Keyed by the image, so each new one starts with a fresh frame.
          <CropBody
            key={url}
            file={file}
            url={url}
            shapes={shapes}
            round={round}
            maxSize={maxSize}
            busy={busy}
            setBusy={setBusy}
            onCancel={onCancel}
            onCropped={onCropped}
            onSkip={onSkip}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function CropBody({
  file,
  url,
  shapes,
  round,
  maxSize,
  busy,
  setBusy,
  onCancel,
  onCropped,
  onSkip,
}: {
  file: Blob
  url: string
  shapes: CropShape[]
  round: boolean
  maxSize: number
  busy: boolean
  setBusy: (busy: boolean) => void
  onCancel: () => void
  onCropped: (blob: Blob) => void
  onSkip?: () => void
}) {
  const { t } = useTranslation()
  const img = useRef<HTMLImageElement>(null)
  const [shape, setShape] = useState<CropShape>(shapes[0] ?? 'free')
  const [crop, setCrop] = useState<PercentCrop>()
  const [failed, setFailed] = useState(false)
  const aspect = ASPECT[shape]

  const pickShape = (next: CropShape) => {
    setShape(next)
    const el = img.current
    if (el?.naturalWidth) setCrop(startFrame(ASPECT[next], el.width, el.height))
  }

  const apply = async () => {
    const el = img.current
    if (!crop || !el?.naturalWidth || !crop.width || !crop.height) return
    setBusy(true)
    setFailed(false)
    try {
      // The frame is kept in % of the image, so it maps straight onto its real pixels.
      const area = {
        x: (crop.x / 100) * el.naturalWidth,
        y: (crop.y / 100) * el.naturalHeight,
        width: (crop.width / 100) * el.naturalWidth,
        height: (crop.height / 100) * el.naturalHeight,
      }
      onCropped(await cropImage(file, area, maxSize))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('crop.title')}</DialogTitle>
        <DialogDescription>{t('crop.description')}</DialogDescription>
      </DialogHeader>

      {shapes.length > 1 && (
        <div role="radiogroup" aria-label={t('crop.shape')} className="flex flex-wrap gap-1.5">
          {shapes.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={shape === s}
              onClick={() => pickShape(s)}
              disabled={busy}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                shape === s ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
              )}
            >
              {t(`crop.shapes.${s}`)}
            </button>
          ))}
        </div>
      )}

      <div className="flex max-h-[60vh] justify-center overflow-hidden rounded-lg bg-neutral-900">
        <ReactCrop
          crop={crop}
          onChange={(_, percent) => setCrop(percent)}
          aspect={aspect}
          circularCrop={round && shape === 'square'}
          ruleOfThirds
          keepSelection
          minWidth={24}
          minHeight={24}
          disabled={busy}
        >
          <img
            ref={img}
            src={url}
            alt=""
            className="max-h-[60vh] w-auto touch-none select-none"
            onLoad={(e) => setCrop(startFrame(aspect, e.currentTarget.width, e.currentTarget.height))}
          />
        </ReactCrop>
      </div>

      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t('crop.failed')}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          {t('common.cancel')}
        </Button>
        {onSkip && (
          <Button type="button" variant="secondary" onClick={onSkip} disabled={busy}>
            {t('crop.whole')}
          </Button>
        )}
        <Button type="button" onClick={() => void apply()} disabled={busy || !crop?.width || !crop?.height}>
          {busy && <Loader2 className="animate-spin" />}
          {t('crop.use')}
        </Button>
      </DialogFooter>
    </>
  )
}
