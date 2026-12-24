import type { ZodType } from "zod";
import type { JobError } from "@/core/jobs/schema";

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
}

export interface EventTypeDef {
  /** A function when it depends on what happened. */
  severity: Severity | ((payload: Record<string, unknown>) => Severity);
  readPermission: Permission;
  ackPermission?: Permission;
  /** For news without an end, such as "X changed": acknowledging it takes it off the open list. */
  closeOnAck?: boolean;
  /** False keeps the event in the system without sending email/Telegram. */
  notify?: boolean;
  /** `link` turns an app path into an absolute URL, `date` formats in the workspace timezone. */
  render(event: EventRecord, ctx: { link(path: string): string; date(d: Date): string }): RenderedEvent;
}

export interface JobDef {
  key: string;
  label: string;
  cron: string;
  /** Allows "Run now" for a single site. */
  perSite?: boolean;
  /** Alert the admins when there was no successful run for this long. */
  staleAfterMinutes?: number;
  timeoutSeconds: number;
  retries: number;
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

/** Job handlers: imported by the worker only. */
export interface ModuleWorker {
  key: string;
  handlers: Record<string, (ctx: JobContext) => Promise<JobResult>>;
}
