export const MIN_LIST_WIDTH = 240;
export const MAX_LIST_WIDTH = 640;
/** L'appel à côté d'une section : plus étroit, la page de Teams n'est plus lisible. */
export const MIN_CALL_WIDTH = 320;
export const MAX_CALL_WIDTH = 2400;

export type ListWidths = {
  conversationListWidth: number | null;
  mailListWidth: number | null;
  callPaneWidth: number | null;
};

type Pane = keyof ListWidths;
type Writes = Partial<Record<Pane, Promise<void>>>;

export function toListWidth(value: unknown, min = MIN_LIST_WIDTH, max = MAX_LIST_WIDTH): number | null {
  return typeof value === "number" && Number.isInteger(value)
    && value >= min && value <= max ? value : null;
}

export class ListWidthPreferences {
  private confirmed: ListWidths;
  private writes: Writes = {};

  constructor(initial: ListWidths) {
    this.confirmed = {
      conversationListWidth: initial.conversationListWidth,
      mailListWidth: initial.mailListWidth,
      callPaneWidth: initial.callPaneWidth,
    };
  }

  get pending(): Readonly<Writes> {
    return this.writes;
  }

  load(widths: ListWidths, beforeRead: Writes): Partial<ListWidths> {
    const loaded: Partial<ListWidths> = {};
    for (const pane of ["conversationListWidth", "mailListWidth", "callPaneWidth"] as const) {
      if (beforeRead[pane] === this.pending[pane]) loaded[pane] = widths[pane];
    }
    this.confirmed = { ...this.confirmed, ...loaded };
    return loaded;
  }

  save(
    pane: Pane,
    width: number,
    persist: () => Promise<boolean>,
    display: (width: number | null) => void,
  ): Promise<void> {
    display(width);
    // Deux réglages successifs de la même colonne sont enregistrés dans l'ordre.
    const write = (this.pending[pane] ?? Promise.resolve()).then(async () => {
      if (await persist()) this.confirmed[pane] = width;
      else if (this.pending[pane] === write) display(this.confirmed[pane]);
    });
    this.writes = { ...this.writes, [pane]: write };
    return write;
  }
}
