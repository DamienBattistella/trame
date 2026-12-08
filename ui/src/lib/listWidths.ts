export const MIN_LIST_WIDTH = 240;
export const MAX_LIST_WIDTH = 640;

export type ListWidths = {
  conversationListWidth: number | null;
  mailListWidth: number | null;
};

type Pane = keyof ListWidths;
type Writes = Partial<Record<Pane, Promise<void>>>;

export function toListWidth(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value)
    && value >= MIN_LIST_WIDTH && value <= MAX_LIST_WIDTH ? value : null;
}

export class ListWidthPreferences {
  private confirmed: ListWidths;
  private writes: Writes = {};

  constructor(initial: ListWidths) {
    this.confirmed = {
      conversationListWidth: initial.conversationListWidth,
      mailListWidth: initial.mailListWidth,
    };
  }

  get pending(): Readonly<Writes> {
    return this.writes;
  }

  load(widths: ListWidths, beforeRead: Writes): Partial<ListWidths> {
    const loaded: Partial<ListWidths> = {};
    for (const pane of ["conversationListWidth", "mailListWidth"] as const) {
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
