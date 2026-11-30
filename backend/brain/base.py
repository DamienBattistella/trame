from __future__ import annotations
from abc import ABC, abstractmethod


class Brain(ABC):
    @abstractmethod
    def draft(self, soul: str, thread_summary: str, incoming: str, github_context: str = "", people_context: str = "") -> str:
        """Return the reply text only, in the persona's voice. No preamble, no quotes."""

    def complete(self, prompt: str, timeout: float | None = None) -> str:
        """Run a free-form prompt and return the raw text answer."""
        raise RuntimeError("Ce cerveau ne sait pas traiter une demande libre.")


def build_prompt(soul: str, thread_summary: str, incoming: str, github_context: str, people_context: str = "") -> str:
    parts = [
        soul.strip(),
        "\nTu rédiges UNIQUEMENT la réponse à envoyer, dans la voix définie ci-dessus.",
        "Pas de préambule, pas de guillemets, juste le texte du message.",
    ]
    if people_context:
        parts.append(
            "\nQui sont tes interlocuteurs (adapte le ton, le tutoiement et le niveau de détail) :\n"
            f"{people_context}"
        )
    if thread_summary:
        parts.append(
            "\nContexte du fil (derniers messages ; les réactions Teams sont notées entre crochets, "
            f"elles disent qui a réagi et comment) :\n{thread_summary}"
        )
    if github_context:
        parts.append(f"\nContexte GitHub pertinent :\n{github_context}")
    parts.append(f"\nDernier message reçu :\n{incoming}\n\nRéponse :")
    return "\n".join(parts)
