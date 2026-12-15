import { Fragment, useEffect, useState } from "react";
import { CircleDot, Cloud, FileText, GitCommitHorizontal, GitPullRequest } from "lucide-react";
import { openExternal } from "@/desktop";
import { ConfluenceLogo, FigmaLogo, GithubLogo, GitlabLogo, JiraLogo, TeamsLogo } from "@/brands";
import { APP_NAME, appRef, jiraTicketRef, type App, type JiraTicketRef } from "@/lib/apps";
import { mentionSpans } from "@/lib/blocks";
import { MessageMarkdown } from "@/components/MessageMarkdown";
import { githubRef, linkify, linkLabel, type GithubRef, type Segment, type TextLink } from "@/lib/linkify";
import { shortUrl, updatedLabel } from "@/lib/linkPreview";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { GH_ICON, GH_TONE, GithubLabel, GithubStatePill } from "@/components/GithubState";
import { githubStatus, type GithubStatus } from "@/lib/githubStatus";
import { cn } from "@/lib/utils";
import type { BriefGithubItem, JiraLinkItem } from "@/types";

export type GithubLookup = (ref: GithubRef) => Promise<BriefGithubItem | null>;
type JiraLookup = (ref: JiraTicketRef) => Promise<JiraLinkItem | null>;
type LinkInfo = BriefGithubItem | JiraLinkItem;

// Les occurrences d'un même lien partagent la requête. Un échec est retenté au survol suivant.
const lookups = new Map<string, Promise<LinkInfo | null>>();

function lookup(key: string, fetch: () => Promise<LinkInfo | null>) {
  let p = lookups.get(key);
  if (!p) {
    const asked = fetch().catch(() => null);
    p = asked;
    lookups.set(key, asked);
    void asked.then((i) => {
      if (!i && lookups.get(key) === asked) lookups.delete(key);
    });
  }
  return p;
}

function useLinkInfo(key: string | null, fetch: (() => Promise<LinkInfo | null>) | undefined, eager: boolean) {
  const [result, setResult] = useState<{ key: string; info: LinkInfo | null } | null>(null);
  const [request, setRequest] = useState<{ key: string } | null>(null);
  const enabled = Boolean(key && fetch && (eager || request?.key === key));
  const current = enabled && result?.key === key ? result : null;
  const loading = enabled && !current;
  useEffect(() => {
    if (!enabled || !key || !fetch) return;
    let alive = true;
    void lookup(key, fetch).then((info) => {
      if (alive) setResult({ key, info });
    });
    return () => {
      alive = false;
    };
    // La clé identifie la requête même si la fonction change à chaque rendu.
  }, [enabled, key, request]);
  const retry = () => {
    if (key && fetch && !current?.info && !loading) {
      setResult(null);
      setRequest({ key });
    }
  };
  return { info: current?.info ?? null, loading, retry };
}

/** Icône de l'application d'une pastille ; décorative (le nom de l'application est dans l'infobulle). */
const APP_ICON: Record<Exclude<App, "github">, React.ComponentType<{ className?: string }>> = {
  gitlab: GitlabLogo,
  jira: JiraLogo,
  confluence: ConfluenceLogo,
  teams: TeamsLogo,
  sharepoint: FileText,
  onedrive: Cloud,
  figma: FigmaLogo,
};

function jiraStatus(info: JiraLinkItem): GithubStatus | null {
  if (!info.status) return null;
  if (info.statusCategory === "done") return { label: info.status, tone: "done", icon: "issue-done" };
  if (info.statusCategory === "indeterminate") return { label: info.status, tone: "open", icon: "issue" };
  return { label: info.status, tone: "neutral", icon: "issue" };
}

/** Infobulle d'une pastille, avec les métadonnées du ticket lorsqu'elles sont disponibles. */
function LinkPreview({ seg, github, jira, loading, icon }: {
  seg: Extract<Segment, { type: "link" }>;
  github: BriefGithubItem | null;
  jira: JiraLinkItem | null;
  loading: boolean;
  icon: React.ReactNode;
}) {
  const app = seg.app?.app ?? null;
  const info = github ?? jira;
  const url = <p className="mt-2 truncate text-[11px] text-muted-foreground/80">{shortUrl(seg.url)}</p>;
  if (info) {
    const status = github ? githubStatus(github.kind, github) : jira && jiraStatus(jira);
    const updated = updatedLabel(info.updatedAt, new Date());
    const identifier = github?.number != null ? `#${github.number}` : jira?.key;
    return (
      <div className="flex flex-col gap-2 text-left">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {github ? <GithubLogo className="size-3.5 shrink-0 text-foreground/70" /> : <JiraLogo className="size-3.5 shrink-0" />}
          <span className="min-w-0 truncate">{github?.repo ?? jira?.project}</span>
          {status && <GithubStatePill status={status} className="ml-auto" />}
        </div>
        <div className="flex gap-2">
          {icon}
          <p className="line-clamp-3 min-w-0 text-sm leading-snug font-semibold text-foreground">
            {info.title}
            {identifier && <span className="ml-1 font-normal text-muted-foreground tabular-nums">{identifier}</span>}
          </p>
        </div>
        {info.summary ? (
          <p className="line-clamp-4 text-xs leading-relaxed text-muted-foreground">{info.summary}</p>
        ) : (
          <p className="text-xs text-muted-foreground/80 italic">Aucune description.</p>
        )}
        {info.labels && info.labels.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {info.labels.map((l, i) => (
              <GithubLabel key={l} name={l} color={github?.labelColors?.[i]} />
            ))}
          </div>
        )}
        <div className="-mx-3 -mb-3 mt-0.5 flex flex-col gap-0.5 rounded-b-xl border-t bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
          {(info.author || updated) && (
            <p className="truncate">
              {info.author && (
                <>
                  par <span className="font-medium text-foreground/80">{info.author}</span>
                </>
              )}
              {info.author && updated && " · "}
              {updated}
            </p>
          )}
          <p className="truncate text-muted-foreground/80">{shortUrl(seg.url)}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 text-left">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        <span>{app ? APP_NAME[app] : "Lien"}</span>
      </div>
      <p className="line-clamp-3 text-sm leading-snug font-semibold text-foreground">{seg.title || seg.label}</p>
      {loading && (
        <div aria-hidden className="mt-0.5 flex flex-col gap-1.5">
          <span className="h-2.5 w-full animate-pulse rounded bg-muted" />
          <span className="h-2.5 w-2/3 animate-pulse rounded bg-muted" />
        </div>
      )}
      {url}
    </div>
  );
}

/** Pastille d'application : icône et libellé court, comme dans un outil de développement.
 *  Discrète (teinte du texte), lisible sur une bulle comme sur le fond. */
const CHIP =
  "inline-flex max-w-full items-center gap-1 rounded-md bg-foreground/[0.06] px-1.5 align-[-0.2em] text-compact leading-5 font-medium text-foreground ring-1 ring-foreground/10 ring-inset";

/** Lien cliquable : ouvert dans le navigateur du système, jamais dans la fenêtre de Trame.
 *  Application reconnue : pastille icône + libellé court ; adresse complète au survol. */
function Link({ seg, github, jiraIssue, interactive }: {
  seg: Extract<Segment, { type: "link" }>;
  github?: GithubLookup;
  jiraIssue?: JiraLookup;
  interactive: boolean;
}) {
  const githubRef = seg.github;
  const jiraRef = seg.app?.app === "jira" ? jiraTicketRef(seg.url) : null;
  const key = githubRef ? `github/${githubRef.kind}/${githubRef.owner}/${githubRef.repo}/${githubRef.number}`.toLowerCase()
    : jiraRef ? `jira/${jiraRef.site}/browse/${jiraRef.key}` : null;
  const fetchInfo = githubRef && github ? () => github(githubRef) : jiraRef && jiraIssue ? () => jiraIssue(jiraRef) : undefined;
  const { info, loading, retry } = useLinkInfo(key, interactive ? fetchInfo : undefined, Boolean(githubRef));
  const githubInfo = info && "repo" in info ? info : null;
  const jiraInfo = info && "project" in info ? info : null;
  const ghKind = seg.app?.app === "github" ? seg.app.kind : null;
  const status = ghKind === "pr" || ghKind === "issue" ? githubStatus(ghKind, githubInfo) : null;
  const open = (e: React.MouseEvent) => {
    e.preventDefault();
    void openExternal(seg.url);
  };
  const app = seg.app?.app ?? null;
  // Le titre d'une PR / issue (GitHub) ou le résumé d'un ticket nommé (Jira) suit la pastille.
  const after = githubInfo && seg.label === linkLabel(seg.url) ? githubInfo.title : seg.title;

  let body: React.ReactNode;
  let icon: React.ReactNode = null;
  if (app) {
    if (app === "github") {
      const kind = seg.app!.kind;
      const Icon =
        kind === "commit" ? GitCommitHorizontal : kind === "repo" ? null
          : status ? GH_ICON[status.icon] : kind === "issue" ? CircleDot : GitPullRequest;
      icon = Icon ? (
        <Icon aria-hidden className={cn("size-3.5 shrink-0", status ? GH_TONE[status.tone].text : "text-muted-foreground")} />
      ) : (
        <GithubLogo className="size-3.5 shrink-0" />
      );
    } else {
      const Icon = APP_ICON[app];
      icon = (
        <span aria-hidden className="inline-flex shrink-0 text-muted-foreground">
          <Icon className="size-3.5" />
        </span>
      );
    }
    body = (
      <>
        <span className={cn(CHIP, interactive && "transition-colors group-hover/link:bg-foreground/[0.1] group-hover/link:ring-foreground/20")}>
          {icon}
          <span className="truncate">{seg.label}</span>
        </span>
        {after && <span className="ml-1 text-muted-foreground group-hover/link:text-foreground">{after}</span>}
      </>
    );
  } else {
    body = (
      <span className={cn("text-link", interactive && "underline decoration-link/40 underline-offset-2 group-hover/link:decoration-link")}>{seg.label}</span>
    );
  }
  if (!interactive) return <span className="break-words">{body}</span>;
  const anchor = (
    <a
      href={seg.url}
      title={app ? undefined : seg.url}
      onClick={open}
      onAuxClick={open}
      className="group/link break-words rounded-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
    >
      {body}
    </a>
  );
  // Adresse simple : son infobulle native suffit. Pastille : une vraie infobulle, avec le résumé.
  if (!app) return anchor;
  return (
    <HoverCard onOpenChange={(open) => open && retry()}>
      <HoverCardTrigger asChild>{anchor}</HoverCardTrigger>
      <HoverCardContent>
        <LinkPreview seg={seg} github={githubInfo} jira={jiraInfo} loading={loading} icon={icon} />
      </HoverCardContent>
    </HoverCard>
  );
}

/** Personne mentionnée : en couleur et en gras, comme dans Teams. */
const MENTION = "font-semibold text-link";
const HIGHLIGHT = "rounded-sm bg-warning/30 px-0.5 text-foreground";

/** Texte simple avec ses mentions mises en valeur. */
function withMentions(text: string, names: string[] | undefined): React.ReactNode {
  if (!names?.length) return text;
  return mentionSpans(text, names).map((s, i) => (s.mention ? <span key={i} className={MENTION}>{s.text}</span> : s.text));
}

export function MessageText({
  text,
  range = null,
  interactive = true,
  github,
  jiraIssue,
  links,
  jira,
  rich = false,
  markdown = false,
  mentions,
}: {
  text: string;
  /** Personnes mentionnées (lues dans Teams) : mises en valeur dans le texte. */
  mentions?: string[];
  /** Liens lus dans Teams dont le texte n'est pas l'adresse : ce texte devient cliquable. */
  links?: TextLink[];
  /** Bases Jira connues par projet : une clé seule (« ALL-94 ») devient une pastille. */
  jira?: Record<string, string>;
  /** Plage [début, fin) à surligner (recherche). */
  range?: [number, number] | null;
  /** false dans un bouton ou un aperçu : liens raccourcis et colorés, mais pas cliquables. */
  interactive?: boolean;
  /** Titre et état des PR / issues GitHub liées (vue conversation). */
  github?: GithubLookup;
  /** Détails d'un ticket Jira, chargés à l'ouverture de l'infobulle. */
  jiraIssue?: JiraLookup;
  /** Vue conversation : rendu Markdown avec les blocs. */
  rich?: boolean;
  /** Aperçu compact : mise en forme en ligne. */
  markdown?: boolean;
}) {
  if (!text) return null;

  const renderLink = (seg: Extract<Segment, { type: "link" }>) => {
    const node = <Link seg={seg} github={github} jiraIssue={jiraIssue} interactive={interactive} />;
    return range && seg.start < range[1] && seg.end > range[0]
      ? <mark className={HIGHLIGHT}>{node}</mark>
      : node;
  };
  const renderText = (start: number, end: number, value?: string, names?: string[]): React.ReactNode => {
    if (!range || start >= range[1] || end <= range[0]) return withMentions(value ?? text.slice(start, end), names);
    if (value !== undefined) return <mark className={HIGHLIGHT}>{value}</mark>;
    const from = Math.max(start, range[0]);
    const to = Math.min(end, range[1]);
    return (
      <>
        {withMentions(text.slice(start, from), names)}
        <mark className={HIGHLIGHT}>{withMentions(text.slice(from, to), names)}</mark>
        {withMentions(text.slice(to, end), names)}
      </>
    );
  };
  const renderSegments = (start: number, end: number, nativeLinks?: TextLink[]) =>
    linkify(text.slice(start, end), nativeLinks, jira).map((seg) => (
      <Fragment key={start + seg.start}>
        {seg.type === "link"
          ? renderLink({ ...seg, start: start + seg.start, end: start + seg.end })
          : renderText(start + seg.start, start + seg.end, undefined, mentions)}
      </Fragment>
    ));

  if (!rich && !markdown) return <span>{renderSegments(0, text.length, links)}</span>;

  // Les libellés de liens Teams peuvent se répéter. On retrouve leurs positions une seule fois.
  const nativeLinks = links?.length ? linkify(text, links).filter(
    (seg): seg is Extract<Segment, { type: "link" }> => seg.type === "link" && seg.text !== seg.url,
  ) : [];
  const renderLeaf = (start: number, end: number) => {
    const nodes: React.ReactNode[] = [];
    let from = start;
    for (const seg of nativeLinks) {
      if (seg.start < from || seg.end > end) continue;
      nodes.push(...renderSegments(from, seg.start));
      nodes.push(<Fragment key={seg.start}>{renderLink(seg)}</Fragment>);
      from = seg.end;
    }
    nodes.push(...renderSegments(from, end));
    return nodes;
  };

  return (
    <MessageMarkdown
      source={text}
      compact={!rich}
      text={renderLeaf}
      literal={renderText}
      link={(start, end, url, label) => renderLink({
        type: "link", text: text.slice(start, end), start, end, url, label, title: "",
        app: appRef(url), github: githubRef(url),
      })}
    />
  );
}
