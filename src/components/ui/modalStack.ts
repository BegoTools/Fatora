// Module-level stack for nested ModalShell instances so Escape always closes only the topmost dialog.
const openModalIds: string[] = [];

export function pushModal(id: string): void {
  const idx = openModalIds.indexOf(id);
  if (idx !== -1) {
    openModalIds.splice(idx, 1);
  }
  openModalIds.push(id);
}

export function removeModal(id: string): void {
  const idx = openModalIds.indexOf(id);
  if (idx !== -1) {
    openModalIds.splice(idx, 1);
  }
}

export function isTopModal(id: string): boolean {
  return openModalIds.length > 0 && openModalIds[openModalIds.length - 1] === id;
}

export function getOpenModalCount(): number {
  return openModalIds.length;
}

export function clearModalStack(): void {
  openModalIds.length = 0;
}
