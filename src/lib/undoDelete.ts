import { DELETE_HOLD_MS, restoreDeleted, type DeletedRows } from '@/db/db'
import { useSync } from '@/state/sync'
import { toast, useToasts } from '@/state/toast'

/** Jak dlugo widac „Cofnij” po usunieciu (krocej niz DELETE_HOLD_MS — chmura czeka dluzej). */
export const UNDO_WINDOW_MS = 10_000

/**
 * Komunikat o usunieciu z przyciskiem „Cofnij”, ktory przywraca dokladnie to, co
 * usunieto (wiersze, zdjecia, opisy, ogloszenia). Po oknie wstrzymania synchronizacja
 * dostaje szanse wypchnac usuniecie od razu, a nie dopiero przy nastepnej zmianie.
 */
export function toastWithUndo(
  message: string,
  deleted: DeletedRows | undefined,
  /** Co wróciło, np. „rozmiar 38” albo „model „Buty Nike””. */
  what: string,
): void {
  if (!deleted) {
    toast.success(message)
    return
  }
  useToasts.getState().push('success', message, {
    durationMs: UNDO_WINDOW_MS,
    action: {
      label: 'Cofnij',
      run: () => {
        void restoreDeleted(deleted).then(
          (ok) => {
            if (!ok) {
              toast.error('Nie da się cofnąć — model tego rozmiaru został już usunięty.')
              return
            }
            toast.success(`Przywrócono ${what}.`)
          },
          () => toast.error('Nie udało się przywrócić.'),
        )
      },
    },
  })
  setTimeout(() => void useSync.getState().syncNow(), DELETE_HOLD_MS + 1000)
}
