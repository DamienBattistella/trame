import { AtSign, Clock, History, Hash, Mail, MessageSquareText, Search, SquarePen } from "lucide-react";
import type { PaletteCommand, PaletteSearch } from "@/lib/commandPalette";
import type { SectionRequest } from "@/lib/sectionRequest";

/** Les commandes de Discussions dans la palette, les mêmes depuis toutes les sections. */
export function inboxCommands(ask: (r: SectionRequest) => void): PaletteCommand[] {
  const group = "Discussions";
  return [
    { id: "new", group, label: "Nouvelle conversation", icon: SquarePen, keys: ["Ctrl", "N"], keywords: ["écrire", "message"], run: () => ask({ to: "inbox", do: "new" }) },
    { id: "search", group, label: "Rechercher un message", icon: Search, keys: ["Ctrl", "F"], run: () => ask({ to: "inbox", do: "search", query: "" }) },
    { id: "catchup", group, label: "Rattraper les non-lus", icon: History, keys: ["Alt", "R"], run: () => ask({ to: "inbox", do: "catchup" }) },
    { id: "teams", group, label: "Équipes et canaux", icon: Hash, keywords: ["parcourir", "teams", "canal"], run: () => ask({ to: "inbox", do: "teams" }) },
    { id: "older", group, label: "Anciennes conversations", icon: Clock, keywords: ["historique"], run: () => ask({ to: "inbox", do: "older" }) },
    { id: "activity", group, label: "Activité Teams", icon: AtSign, keywords: ["mentions", "réactions", "appels"], run: () => ask({ to: "inbox", do: "activity" }) },
  ];
}

/** Le texte tapé dans la palette, cherché dans les messages ou dans les mails. */
export function sectionSearches(ask: (r: SectionRequest) => void): PaletteSearch[] {
  return [
    { id: "find:messages", icon: MessageSquareText, label: (t) => `Rechercher « ${t} » dans les discussions`, run: (query) => ask({ to: "inbox", do: "search", query }) },
    { id: "find:mails", icon: Mail, label: (t) => `Rechercher « ${t} » dans les mails`, run: (query) => ask({ to: "mail", do: "search", query }) },
  ];
}
