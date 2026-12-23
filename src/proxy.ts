import { NextResponse, type NextRequest } from "next/server";

/**
 * Only passes the path on, so a signed-out user returns to it after login.
 * Access checks live in the pages and services, never here.
 */
export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set("x-path", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ["/((?!_next/|api/|favicon).*)"] };
