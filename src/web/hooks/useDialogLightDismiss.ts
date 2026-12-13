import { useEffect, type RefObject } from 'react';

/**
 * Follows modern-web-guidance `light-dismiss-a-dialog`:
 * - Syncs React open state with native `<dialog>` `showModal()` / `close()`.
 * - Relies on `closedby="any"` natively, and provides the mandatory
 *   `!('closedBy' in HTMLDialogElement.prototype)` coordinate fallback for older browsers.
 */
export function useDialogLightDismiss(
  ref: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void,
): void {
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [ref, open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    const handleClose = () => onClose();
    dialog.addEventListener('close', handleClose);

    // Mandatory fallback when `closedby="any"` is unsupported
    const needsFallback = !('closedBy' in HTMLDialogElement.prototype);
    const handleBackdropClick = (e: MouseEvent) => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!inside) {
        dialog.close();
      }
    };

    if (needsFallback) {
      dialog.addEventListener('click', handleBackdropClick);
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      if (needsFallback) {
        dialog.removeEventListener('click', handleBackdropClick);
      }
    };
  }, [ref, onClose]);
}
