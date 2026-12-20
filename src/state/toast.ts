import { create } from 'zustand'
import { uid } from '@/lib/id'

export type ToastType = 'success' | 'error' | 'info'

/** Przycisk na komunikacie (np. „Cofnij”); po kliknieciu komunikat znika. */
export interface ToastAction {
  label: string
  run: () => void
}

export interface Toast {
  id: string
  type: ToastType
  message: string
  action?: ToastAction
}

interface ToastState {
  toasts: Toast[]
  push: (type: ToastType, message: string, opts?: { action?: ToastAction; durationMs?: number }) => void
  dismiss: (id: string) => void
}

export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (type, message, opts) => {
    const id = uid()
    // Nowy komunikat z akcją zastępuje starsze z akcją — „Cofnij” zawsze dotyczy ostatniej zmiany.
    set((s) => ({
      toasts: [
        ...(opts?.action ? s.toasts.filter((t) => !t.action) : s.toasts),
        { id, type, message, action: opts?.action },
      ],
    }))
    // auto-dismiss
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }, opts?.durationMs ?? (type === 'error' ? 6000 : 3500))
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))

/** Skroty pomocnicze. */
export const toast = {
  success: (m: string) => useToasts.getState().push('success', m),
  error: (m: string) => useToasts.getState().push('error', m),
  info: (m: string) => useToasts.getState().push('info', m),
}
