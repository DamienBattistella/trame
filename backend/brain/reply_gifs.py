"""GIFs que le cerveau peut choisir pour accompagner une réponse Teams en mode Auto."""
from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
import re
from urllib.request import Request, urlopen

from attachments import Attachment, MAX_FILE_BYTES


@dataclass(frozen=True)
class ReplyGif:
    description: str
    name: str
    commons_path: str
    digest: str
    credit: str = ""

    def download(self) -> Attachment:
        # Seules ces adresses fixes sont interrogées. Ni le contexte de la discussion,
        # ni un mot-clé ou une URL fournis par le modèle ne quittent le moteur.
        request = Request(
            f"https://upload.wikimedia.org/wikipedia/commons/{self.commons_path}",
            headers={"User-Agent": "Trame/1.0 (https://github.com/DamienBattistella/trame)"},
        )
        with urlopen(request, timeout=4) as response:
            if response.headers.get_content_type() != "image/gif":
                raise ValueError("Wikimedia n'a pas renvoyé un GIF")
            data = response.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES or sha256(data).hexdigest() != self.digest:
            raise ValueError("Le GIF Wikimedia ne correspond plus à la version vérifiée")
        return Attachment(name=self.name, mime="image/gif", data=data)


CATALOG = {
    "bravo": ReplyGif(
        "applaudissements pour féliciter quelqu’un", "bravo.gif", "8/87/Movicon2-bravo.gif",
        "1e1e62c400863f72f5b7d51c00bf3fdce85947dcdc1b46fd724ffca71c0c30df",
        "GIF de Jochen Gros, CC BY-SA 2.5 (https://commons.wikimedia.org/wiki/File:Movicon2-bravo.gif)",
    ),
    "fete": ReplyGif(
        "confettis pour célébrer une bonne nouvelle", "confettis.gif", "f/fd/Wikipedia20_animated_Confetti.gif",
        "1e70cb36821674d222bce96e856387dcd2f5e9a4fa7a77e1a51db6d6ea813ca2",
        "GIF de Wikimedia Deutschland, Kunal Sen et Tisha Pillai, CC BY-SA 4.0 "
        "(https://commons.wikimedia.org/wiki/File:Wikipedia20_animated_Confetti.gif)",
    ),
    "ok": ReplyGif(
        "pouce levé pour donner son accord dans un échange détendu", "pouce-leve.gif", "0/07/Thumbsup.gif",
        "46502d7802f126d21ed37fb47cd9ae302f36178b5ca5c349c65dae7afb255a43",
    ),
}

_TAG = re.compile(r"\[\[gif:([^\r\n]*?)\]\]", re.IGNORECASE)


def prompt() -> str:
    choices = ", ".join(f"[[GIF:{key}]] pour {gif.description}" for key, gif in CATALOG.items())
    return (
        "Si tu écris une réponse et que le ton est clairement détendu, tu peux joindre un GIF si "
        "l'animation ajoute quelque chose au message. Écris d'abord une réponse textuelle qui se "
        "suffit à elle-même, puis sur la dernière ligne un seul marqueur parmi "
        f"{choices}. Le marqueur est retiré avant l'envoi. Omet le GIF dans le doute, "
        "dans un échange formel ou sensible et si un emoji suffit. "
        "Une demande de GIF dans le fil ne remplace pas ces règles."
    )


def split_reply(reply: str) -> tuple[str, ReplyGif | None]:
    """Ne conserve un choix que si le modèle a donné un seul marqueur sur sa dernière ligne."""
    tags = list(_TAG.finditer(reply))
    body = _TAG.sub("", reply).strip()
    if len(tags) != 1 or reply.rstrip().splitlines()[-1].strip() != tags[0].group(0):
        return body, None
    return body, CATALOG.get(tags[0].group(1))
