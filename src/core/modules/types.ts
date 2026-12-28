import type { OnboardPart } from "@/core/sites/onboarding/parts";
import type { ProviderNames } from "@/core/providers/providers";
import type { ShownPage } from "@/core/pages/findings";
import type { ZodType } from "zod";
import type { SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Executor, Tx } from "@/core/db/client";
import type { JobError } from "@/core/jobs/schema";
import type { NewsCategory } from "@/core/notifications/categories";
import type { CurrentUser } from "@/core/permissions/can";

export type Severity = "info" | "warning" | "critical";
export type SystemRoleKey = "owner" | "admin" | "developer" | "designer" | "client";
export type Permission = `${string}.${string}`;

export interface PermissionDef {
  key: Permission;
  label: string;
  /**
   * True when the permission can be limited to some sites. Roles with the
   * `assigned` site scope can only hold site-scoped permissions.
   */
  siteScoped: boolean;
  /** The setting "People who can open passwords" for two-factor sign-in is about whoever holds it. */
  needsTwoFactor?: boolean;
  /** Can also be given to one person, on top of their role. */
  perPerson?: boolean;
  /** No role can have it, only Owners. */
  ownerOnly?: boolean;
}

export interface NavItem {
  label: string;
  href: string;
  icon: string;
  permission: Permission;
  order: number;
  section?: "main" | "admin";
  /** Other words people search for. */
  keywords?: string;
  /** Not in the menu, only in the search: "Add site". */
  searchOnly?: boolean;
  /** Needs the permission for every site, not only for some. */
  everywhere?: boolean;
}

export interface SiteTab {
  key: string;
  label: string;
  permission: Permission;
  order: number;
}

export interface EventRecord {
  id: string;
  type: string;
  severity: Severity;
  payload: Record<string, unknown>;
  createdAt: Date;
  site: { id: string; name: string; domain: string } | null;
}

export interface RenderedEvent {
  title: string;
  lines: string[];
  actions: { label: string; href: string }[];
  /** The pages it is about, and where the rest of them is. */
  pages?: { shown: ShownPage[]; more?: { count: number; href: string } };
}

export type EventFacts = Pick<EventRecord, "id" | "type" | "severity" | "payload" | "createdAt"> & { siteId: string | null };

/** A problem that stays open until it is solved, in plain words. */
export interface ProblemInfo {
  /** Two events with the same key are about the same thing. It may come back later. */
  key: string;
  /** Together with the key: this one time that it happened. */
  occurrence: string;
  title: string;
  /** Without how long it lasts, for lists. */
  short: string;
  text: string;
  /** For the ticket of the end: "Back online after 12 min". */
  solved(at: Date): string;
  /** Set when it can open a ticket by itself. */
  ticket?: {
    source: "monitoring" | "renewals";
    type: "technical" | "domain" | "content";
    /** Where to see more, inside this app. */
    href: string;
    label: string;
  };
}

export interface EventTypeDef {
  /** A function when it depends on what happened. */
  severity: Severity | ((payload: Record<string, unknown>) => Severity);
  readPermission: Permission;
  ackPermission?: Permission;
  /** For news without an end, such as "X changed": acknowledging it takes it off the open list. */
  closeOnAck?: boolean;
  /** What the rules call it, from `kinds` of the manifest. Without it, it only goes where the code sends it. */
  kind?: string | ((payload: Record<string, unknown>) => string);
  /** For the end of a problem: how bad that problem was. */
  weight?: Severity | ((payload: Record<string, unknown>) => Severity);
  /** The page in this app that shows more. Without it, the page of the site. */
  path?(e: { type: string; payload: Record<string, unknown>; siteId: string | null }): string;
  /** False: it repeats something that is in the history of the site already. */
  history?: false;
  /** For events that belong to an open problem. */
  problem?(event: EventFacts, ctx: { now: Date; date(d: Date): string }): ProblemInfo;
  /**
   * For the short message on a phone, where the usual one says too much. It shows on
   * a locked screen, so never what a person wrote.
   */
  push?(event: EventRecord): { title?: string; body?: string; url?: string; tag?: string; category?: NewsCategory };
  /** For the email, which shows more. `tag` and `about` make the subject: "[Down] Eurovet · eurovet.com.tr". With `facts` or `lines`, those take the place of the usual ones. */
  mail?(event: EventRecord): { tag?: string; about?: string; facts?: [label: string, value: string][]; lines?: string[]; category?: NewsCategory };
  /** `link` turns an app path into an absolute URL, `date` formats in the workspace timezone. */
  render(event: EventRecord, ctx: { link(path: string): string; date(d: Date): string }): RenderedEvent;
}

export interface JobDef {
  key: string;
  label: string;
  /** Without it, the job only runs when the code asks for it. */
  cron?: string;
  /** Without a `cron`: when it runs, in words. */
  when?: string;
  /** How many run at once. One, when it isn't set. */
  concurrency?: number;
  /** Allows "Run now" for a single site. */
  perSite?: boolean;
  /** Alert the admins when there was no successful run for this long. */
  staleAfterMinutes?: number;
  timeoutSeconds: number;
  retries: number;
}

/** One kind of news that people can choose to hear about. */
export interface KindDef {
  category: NewsCategory;
  label: string;
}

/** Plain data and pure functions only: imported by both `web` and `worker`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface ModuleManifest<S = any> {
  key: string;
  name: string;
  permissions: PermissionDef[];
  defaultGrants: Partial<Record<Exclude<SystemRoleKey, "owner">, Permission[]>>;
  nav: NavItem[];
  siteTabs: SiteTab[];
  /** The catalog for the notification rules. The keys start with the key of the module. */
  kinds?: Record<string, KindDef>;
  events: Record<string, EventTypeDef>;
  jobs: JobDef[];
  settings?: { schema: ZodType<S>; defaults: S };
}

export interface JobContext {
  workspaceId: string;
  siteId?: string;
  /** Aborted on timeout or worker shutdown. */
  signal: AbortSignal;
}

export interface JobResult {
  processed: number;
  errors: JobError[];
}

/** One part of getting the data of a site. It throws what went wrong, in words for people. */
export type OnboardStep = (ctx: Required<JobContext>) => Promise<unknown>;
export type OnboardSteps = Partial<Record<OnboardPart, OnboardStep>>;

/** Job handlers: imported by the worker only. */
export interface ModuleWorker {
  key: string;
  handlers: Record<string, (ctx: JobContext) => Promise<JobResult>>;
  /** What this module looks up for a site that was just added. */
  onboard?: OnboardSteps;
  /** Small things that can't wait for a job. Each one runs for every workspace that has the module on. */
  loops?: { name: string; seconds: number; run(workspaceId: string): Promise<unknown> }[];
}

/** Finished work, such as a ticket or an update we noticed. */
export interface WorkDone {
  workspaceId: string;
  siteId: string;
  type: "design" | "technical" | "content" | "other";
  title: string;
  description?: string;
  /** What wrote it down. Work of the same ticket stays one entry. */
  source: "ticket" | "detected" | "link" | "redesign";
  ticketId?: string;
  ticketNumber?: number;
  /** Who did it. Null when we only saw that it was done. */
  authorId: string | null;
  at: Date;
  links?: { label: string; url: string }[];
}

/** A ticket, for the modules that show it. */
export interface TicketFacts {
  id: string;
  workspaceId: string;
  siteId: string | null;
  number: number;
  title: string;
  status: "new" | "in_progress" | "waiting" | "done";
  priority: "normal" | "high" | "urgent";
  type: "design" | "technical" | "content" | "domain" | "other";
  /** Their name. */
  assignee: string | null;
  /** A person to write down where one is needed and nobody did it: the assignee, or an Owner. */
  standIn: string | null;
}

/**
 * How modules hear from each other without importing each other. They run in the
 * transaction of what happened, and only in workspaces that have the module on.
 */
export interface ModuleHooks {
  key: string;
  /** Someone said "I'm on it". */
  eventAcked?(tx: Tx, user: CurrentUser, event: EventFacts): Promise<void>;
  /** `fromMessage`: the chat message it was made from. The actor is null when the monitor did it. `link` puts a link on the ticket. */
  ticketOpened?(tx: Tx, ticket: TicketFacts, actor: { id: string; name: string } | null, fromMessage: string | null, link: (l: { kind: "chat"; refId: string; title: string; href: string }) => Promise<unknown>): Promise<void>;
  /** Its status, title, priority or assignee. `done`: it just was finished. */
  ticketChanged?(tx: Tx, ticket: TicketFacts, actor: { id: string; name: string } | null, done: boolean): Promise<void>;
  workDone?(tx: Tx, work: WorkDone): Promise<void>;
  /** We looked who runs a site, or someone wrote it down. */
  providersKnown?(tx: Tx, site: { id: string; workspaceId: string; domain: string }, names: ProviderNames): Promise<void>;
  /** The site alerts from now on. `fresh`: it went live, so what was normal while it was built doesn't count any more. */
  siteLive?(tx: Tx, site: { id: string; workspaceId: string }, o: { fresh: boolean }): Promise<void>;
  /** What this module keeps of a site, for when it is deleted for good. Also asked when the module is off. */
  siteData?: SiteData;
  /** Tickets that are deleted for good, for whoever wrote down their ids. Also told when the module is off. */
  ticketsDeleted?(tx: Tx, ids: string[]): Promise<unknown>;
}

/** Rows that go with a site. The same list is counted in the dialog, written to the snapshot and deleted. */
export interface SiteRows {
  table: PgTable;
  where: SQL;
  /** What people call them. Rows without it are counted together as smaller records. */
  what?: string;
  /** The column with the storage key, when each row has an uploaded file. */
  files?: PgColumn;
}

export interface SiteData {
  /** In the order they can be deleted: what points at something comes before it. */
  rows(site: { id: string; workspaceId: string }): SiteRows[];
  /** Before that: things that stay stop pointing at the site. */
  unlink?(tx: Tx, site: { id: string; workspaceId: string }): Promise<void>;
  /** What stays, for the dialog. */
  stays?(ex: Executor, site: { id: string; workspaceId: string }): Promise<{ count: number; text: string }[]>;
}
