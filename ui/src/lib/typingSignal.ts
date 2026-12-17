// « En train d'écrire » sortant : quand signaler à Teams que tu écris, au rythme de son propre
// client (docs/teams-web-api.md § 23). Un signal au début de la saisie, répété au plus toutes
// les 20 s tant que tu écris, et un signal de fin quand la zone se vide.
// Cadence portée du projet rusty-teams (licence MIT, © 2026 Daniel Däschle :
// crates/app-state/src/typing.rs, `OutgoingTyping`). Logique pure, testée dans
// tests/typingSignal.test.ts.

/** Délai minimal entre deux signaux « en train d'écrire » pour une même conversation. */
export const TYPING_EVERY_MS = 20_000;

export class OutgoingTyping {
  private sentAt: number | null = null;

  /** Une frappe dans la zone de saisie. true : signaler « en train d'écrire » ; false : signaler
   *  la fin (la zone vient de se vider) ; null : rien à envoyer. */
  onText(hasText: boolean, now: number): boolean | null {
    if (!hasText) {
      if (this.sentAt === null) return null;
      this.sentAt = null;
      return false;
    }
    if (this.sentAt !== null && now - this.sentAt < TYPING_EVERY_MS) return null;
    this.sentAt = now;
    return true;
  }

  /** Tu quittes la conversation en cours de saisie : true s'il faut signaler la fin. */
  stop(): boolean {
    const was = this.sentAt !== null;
    this.sentAt = null;
    return was;
  }

  /** Le message est parti : Teams efface l'indicateur à son arrivée, rien à signaler. */
  reset(): void {
    this.sentAt = null;
  }
}

/** Le signal part-il ? Seulement pour une vraie frappe de l'utilisateur, moteur connecté,
 *  réglage activé. Un texte posé par Trame (proposition acceptée, brouillon d'un agent,
 *  correction, restauration de la saisie) n'est pas une frappe. */
export function typingAllowed(o: { enabled: boolean; connected: boolean; userInput: boolean }): boolean {
  return o.enabled && o.connected && o.userInput;
}
