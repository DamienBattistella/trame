import { Fragment, type ReactNode } from "react";
import { GFM, parser as commonMark } from "@lezer/markdown";
import { blocksOf } from "@/lib/blocks";
import { safeUrl } from "@/lib/linkify";

type Node = ReturnType<typeof commonMark.parse>["topNode"];

const parser = commonMark.configure(GFM);
const INLINE_MARKS = ["EmphasisMark", "StrikethroughMark"];
const BLOCK_MARKS = ["HeaderMark", "ListMark", "QuoteMark"];
const ALIGN = { left: "text-left", center: "text-center", right: "text-right" };

const CODE = "rounded-[0.3rem] bg-foreground/[0.07] px-1 py-px font-mono text-[0.85em]";

type Props = {
  source: string;
  compact: boolean;
  text: (from: number, to: number) => ReactNode;
  literal: (from: number, to: number, value?: string) => ReactNode;
  link: (from: number, to: number, url: string, label: string) => ReactNode;
};

/** Le même parseur que l'éditeur Markdown, avec des positions dans le message original. */
export function MessageMarkdown({ source, compact, text, literal, link }: Props) {
  const root = parser.parse(source).topNode;
  const raw = (node: Node) => source.slice(node.from, node.to);
  const fragment = (node: Node, skip: string[], keepGaps = true): ReactNode[] => {
    const content: ReactNode[] = [];
    let from = node.from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      // On garde ces morceaux dans le texte courant pour retrouver les libellés de liens Teams.
      if (child.name === "URL" || child.name === "Entity" || (child.name === "Link" && !child.getChild("URL"))) continue;
      if (keepGaps && from < child.from) content.push(text(from, child.from));
      if (!skip.includes(child.name)) {
        content.push(<Fragment key={child.from}>{render(child)}</Fragment>);
      } else if (child.name === "QuoteMark" && source[child.to] === " ") {
        from = child.to + 1;
        continue;
      }
      from = child.to;
    }
    if (keepGaps && from < node.to) content.push(text(from, node.to));
    return content;
  };

  function render(node: Node): ReactNode {
    switch (node.name) {
      case "StrongEmphasis":
        return <strong>{fragment(node, INLINE_MARKS)}</strong>;
      case "Emphasis":
        return <em>{fragment(node, INLINE_MARKS)}</em>;
      case "Strikethrough":
        return <del>{fragment(node, INLINE_MARKS)}</del>;
      case "InlineCode": {
        const from = node.firstChild?.to ?? node.from;
        const to = node.lastChild?.from ?? node.to;
        const content = source.slice(from, to);
        const code = content.replace(/\r?\n/g, " ").replace(/^ (.*\S.*) $/, "$1");
        return <code className={CODE}>{literal(from, to, code === content ? undefined : code)}</code>;
      }
      case "Link":
      case "Autolink": {
        const destination = node.getChild("URL");
        const url = destination && safeUrl(raw(destination).replace(/^<|>$/g, ""));
        if (!url) return literal(node.from, node.to);
        const labelEnd = node.getChildren("LinkMark")[1];
        const label = node.name === "Autolink" ? url : source.slice(node.from + 1, labelEnd?.from);
        return link(node.from, node.to, url, label);
      }
      case "Escape":
        return literal(node.from + 1, node.to);
      case "HardBreak":
        return "\n";
      case "HTMLBlock":
      case "HTMLTag":
      case "Comment":
      case "CommentBlock":
      case "Image":
      case "LinkReference":
        return literal(node.from, node.to);
      case "CodeBlock":
      case "FencedCode": {
        if (compact) return literal(node.from, node.to);
        const code = node.getChildren("CodeText").map((part) => literal(part.from, part.to));
        return <pre className="my-1 max-w-full overflow-x-auto rounded-md bg-foreground/[0.07] px-2 py-1 font-mono text-xs whitespace-pre"><code>{code}</code></pre>;
      }
    }

    if (compact) return fragment(node, []);
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) {
      return <div role="heading" aria-level={Number(node.name.slice(-1))} className="font-semibold">{fragment(node, BLOCK_MARKS)}</div>;
    }

    switch (node.name) {
      case "BulletList":
        return <ul className="my-1 list-disc pl-5">{fragment(node, [], false)}</ul>;
      case "OrderedList": {
        const marker = node.firstChild?.getChild("ListMark");
        const start = marker && Number.parseInt(raw(marker), 10);
        return <ol start={start ?? undefined} className="my-1 list-decimal pl-5">{fragment(node, [], false)}</ol>;
      }
      case "ListItem":
        return <li>{fragment(node, BLOCK_MARKS, false)}</li>;
      case "Paragraph": {
        const content = fragment(node, BLOCK_MARKS);
        return node.parent?.name === "Blockquote" || node.parent?.name === "ListItem" ? <p>{content}</p> : content;
      }
      case "Task": {
        const marker = node.getChild("TaskMarker");
        const checked = marker && /x/i.test(raw(marker));
        return <>{checked ? "☑" : "☐"}{fragment(node, ["TaskMarker"])}</>;
      }
      case "Blockquote":
        return <blockquote className="my-1 border-l-2 border-border pl-2 text-muted-foreground">{fragment(node, BLOCK_MARKS, false)}</blockquote>;
      case "HorizontalRule":
        return <hr className="my-1" />;
      case "Table": {
        // Un tableau transcrit par Teams peut être suivi de texte sans ligne vide.
        const table = blocksOf(raw(node))[0];
        if (table?.type !== "table") return fragment(node, []);
        const header = node.getChild("TableHeader");
        const rows = node.getChildren("TableRow");
        const renderCells = (row: Node | null, values: string[]) => {
          // Le parseur omet les cellules vides, qui occupent tout de même une colonne.
          const parsed = row?.getChildren("TableCell") ?? [];
          let index = 0;
          return values.map((value) => {
            const cell = value ? parsed[index++] : null;
            return cell ? fragment(cell, []) : value;
          });
        };
        const alignment = (i: number) => ALIGN[table.align[i] ?? "left"];
        return (
          <>
            <div className="my-1 max-w-full overflow-x-auto rounded-xl border border-border/80 whitespace-normal">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-muted/60">
                    {renderCells(header, table.head).map((cell, i) => (
                      <th key={i} scope="col" className={`px-3 py-1.5 text-xs font-semibold text-muted-foreground ${alignment(i)}`}>{cell}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, table.rows.length).map((row, i) => (
                    <tr key={row.from} className="border-t border-border/70 align-top">
                      {renderCells(row, table.rows[i]).map((cell, j) => (
                        <td key={j} className={`px-3 py-1.5 leading-relaxed ${alignment(j)}`}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.slice(table.rows.length).map((row, i) => <Fragment key={row.from}>{i > 0 && "\n"}{fragment(row, [])}</Fragment>)}
          </>
        );
      }
      default:
        return fragment(node, BLOCK_MARKS);
    }
  }

  return compact ? <span>{render(root)}</span> : <div className="min-w-0 max-w-full">{render(root)}</div>;
}
