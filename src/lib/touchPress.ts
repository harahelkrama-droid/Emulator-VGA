/** Mantém a tecla pressionada enquanto houver ao menos um dedo (ou teclado) no botão. */
export function createTouchPress(emit: (pressed: boolean) => void) {
  const pointers = new Set<number>();
  return {
    press(id: number): void {
      if (pointers.has(id)) return;
      if (pointers.size === 0) emit(true);
      pointers.add(id);
    },
    release(id: number): void {
      if (!pointers.delete(id)) return;
      if (pointers.size === 0) emit(false);
    },
    releaseAll(): void {
      if (pointers.size === 0) return;
      pointers.clear();
      emit(false);
    },
  };
}
