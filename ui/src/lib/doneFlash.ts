// Confirmations discrètes : une coche animée à l'endroit du geste, à la place d'un toast « c'est fait ».
// Le toast reste pour ce qui demande une lecture ou un choix (erreur, Annuler, chemin d'un fichier).
// Une coche ne se montre qu'une fois la preuve reçue ; elle s'efface seule après DONE_MS.

export const DONE_MS = 1600;

type Timer = ReturnType<typeof setTimeout>;

export interface DoneFlashes {
  /** Montre la coche de `key` (une ligne, un message, un dossier) ; un nouvel appel la relance.
   *  `label` est ce que la coche annonce aux lecteurs d'écran. */
  flash(key: string, label?: string): void;
  /** La coche de `key` est-elle visible ? */
  active(key: string): boolean;
  /** Ce qu'annonce la coche visible de `key`. */
  label(key: string): string | undefined;
  subscribe(listener: () => void): () => void;
}

export function createDoneFlashes({
  ms = DONE_MS,
  setTimer = (fn: () => void, wait: number): Timer => setTimeout(fn, wait),
  clearTimer = (t: Timer) => clearTimeout(t),
}: {
  ms?: number;
  setTimer?: (fn: () => void, wait: number) => Timer;
  clearTimer?: (t: Timer) => void;
} = {}): DoneFlashes {
  const shown = new Map<string, { timer: Timer; label?: string }>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  return {
    flash(key, label) {
      const before = shown.get(key);
      if (before) clearTimer(before.timer);
      const timer = setTimer(() => {
        shown.delete(key);
        emit();
      }, ms);
      shown.set(key, { timer, label });
      emit();
    },
    active: (key) => shown.has(key),
    label: (key) => shown.get(key)?.label,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** Le magasin de l'application : une ligne de liste confirme sans que son parent re-rende. */
export const doneFlashes = createDoneFlashes();
