import { useCallback, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';

export interface GridCell {
  row: number;
  col: number;
}

/** Atributo da célula focável (`"linha:coluna"`) e dos itens dentro dela (cards e "+N"). */
export const CELL_ATTR = 'data-cell';
export const CELL_ITEM_ATTR = 'data-cell-item';

const cellSelector = ({ row, col }: GridCell) => `[${CELL_ATTR}="${row}:${col}"]`;

function parseCell(element: Element | null): GridCell | null {
  const value = element?.getAttribute(CELL_ATTR);
  if (!value) return null;
  const [row, col] = value.split(':').map(Number) as [number, number];
  return { row, col };
}

/**
 * Grade ARIA com tabindex móvel (CMP-NF2): só uma célula fica no Tab; as setas mudam de célula
 * (dia na visão Mês; horário e dia na Semana e no Dia), Home e End vão ao começo e ao fim da linha,
 * Page Up e Page Down saltam `pageRows`. Enter numa célula com posts entra no primeiro card; numa
 * célula vazia, ou o clique fora dos itens, chama `onActivateEmpty` (criar a partir do espaço vazio,
 * CMP-08). Dentro da
 * célula, as setas para cima e para baixo passam pelos cards e Esc volta para a célula (com a prévia
 * aberta, o primeiro Esc só a fecha).
 */
export function useCalendarGrid({
  rows,
  cols,
  initial,
  pageRows = 1,
  onActivateEmpty,
}: {
  rows: number;
  cols: number;
  initial: GridCell;
  pageRows?: number;
  onActivateEmpty?: (cell: GridCell) => void;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  // Até a pessoa mexer, a célula ativa acompanha `initial` (que muda quando os posts chegam).
  const [chosen, setActive] = useState<GridCell | null>(null);
  const active = chosen ?? initial;

  const cellElement = useCallback(
    (cell: GridCell) => gridRef.current?.querySelector<HTMLElement>(cellSelector(cell)) ?? null,
    [],
  );

  const moveTo = useCallback(
    (cell: GridCell) => {
      const next = {
        row: Math.min(rows - 1, Math.max(0, cell.row)),
        col: Math.min(cols - 1, Math.max(0, cell.col)),
      };
      setActive(next);
      cellElement(next)?.focus();
    },
    [rows, cols, cellElement],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    // Card sendo arrastado: as setas, o espaço e o Esc são do sensor de teclado do @dnd-kit.
    if (target.closest('[data-dragging]')) return;
    const cellEl = target.closest<HTMLElement>(`[${CELL_ATTR}]`);
    const cell = parseCell(cellEl);
    if (!cellEl || !cell) return;
    const items = [...cellEl.querySelectorAll<HTMLElement>(`[${CELL_ITEM_ATTR}]`)];

    if (target === cellEl) {
      const moves: Record<string, GridCell> = {
        ArrowUp: { row: cell.row - 1, col: cell.col },
        ArrowDown: { row: cell.row + 1, col: cell.col },
        ArrowLeft: { row: cell.row, col: cell.col - 1 },
        ArrowRight: { row: cell.row, col: cell.col + 1 },
        Home: { row: cell.row, col: 0 },
        End: { row: cell.row, col: cols - 1 },
        PageUp: { row: cell.row - pageRows, col: cell.col },
        PageDown: { row: cell.row + pageRows, col: cell.col },
      };
      const move = moves[event.key];
      if (move) {
        event.preventDefault();
        moveTo(move);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (items[0]) items[0].focus();
        else onActivateEmpty?.(cell);
      }
      return;
    }

    const index = items.indexOf(target);
    if (index === -1) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      items[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cellEl.focus();
    }
  };

  /** Clicar ou entrar com Tab num card também torna a célula dele a ativa. */
  const onFocus = (event: FocusEvent<HTMLElement>) => {
    const cell = parseCell((event.target as HTMLElement).closest(`[${CELL_ATTR}]`));
    if (cell && (cell.row !== active.row || cell.col !== active.col)) setActive(cell);
  };

  const isActive = (row: number, col: number) => active.row === row && active.col === col;

  /**
   * Clique no espaço vazio da célula (CMP-08): fora dos cards, do "+N" e do que vem por portal
   * (o popover do "+N" fica fora da célula no DOM, mas o evento sobe pela árvore do React).
   */
  const onCellClick = (row: number, col: number) => (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target)) return;
    if (target.closest(`[${CELL_ITEM_ATTR}], a, button`)) return;
    onActivateEmpty?.({ row, col });
  };

  return {
    gridRef,
    gridProps: { ref: gridRef, onKeyDown, onFocus },
    /** Props da célula: o tabindex móvel e o endereço lido pelas setas. */
    cellProps: (row: number, col: number) => ({
      [CELL_ATTR]: `${row}:${col}`,
      tabIndex: isActive(row, col) ? 0 : -1,
      ...(onActivateEmpty && { onClick: onCellClick(row, col), 'data-creatable': '' }),
    }),
    /** Tabindex dos itens: só os da célula ativa ficam no Tab, logo depois dela. */
    itemTabIndex: (row: number, col: number) => (isActive(row, col) ? 0 : -1),
  };
}
