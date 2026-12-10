import raw from "@/data/emoji.json";
import { canvasCanDraw, decodeCatalog, drawable, type Emoji, type EmojiCatalogData } from "@/lib/emoji";

export const emojiCatalog = decodeCatalog(raw as unknown as EmojiCatalogData);
let visible: Emoji[] | null = null;

export function visibleEmoji() {
  return (visible ??= drawable(emojiCatalog.emoji, emojiCatalog.groups.length - 1, canvasCanDraw()));
}
