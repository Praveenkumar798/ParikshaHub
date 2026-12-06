import { useEffect } from 'react'
import { AlertTriangleIcon, CloseIcon } from './Icons'

export interface ConfirmModalProps {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  cancelLabel?: string
  tone?: 'danger' | 'primary'
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'primary',
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onCancel])

  if (!open) return null

  return (
    <div
      className="ph-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
    >
      <div
        className="ph-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ph-modal-title"
        aria-describedby="ph-modal-desc"
      >
        <div className="ph-modal-header">
          <div className="ph-modal-title-row">
            <AlertTriangleIcon size={18} />
            <h3 id="ph-modal-title">{title}</h3>
          </div>
          <button
            type="button"
            className="ph-icon-btn"
            onClick={onCancel}
            aria-label="Close confirmation dialog"
          >
            <CloseIcon size={18} />
          </button>
        </div>
        <p id="ph-modal-desc" className="ph-modal-desc">
          {description}
        </p>
        <div className="ph-modal-actions">
          <button type="button" className="ph-btn ph-btn-secondary" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`ph-btn ${tone === 'danger' ? 'ph-btn-danger' : 'ph-btn-primary'}`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
