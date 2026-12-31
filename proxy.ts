import { NextResponse, type NextRequest } from "next/server";
import { requestBlocker } from "@/lib/request-guard";

/**
 * Local-first mode does not use a hosted identity provider. The app binds to
 * loopback and uses a single local profile, so requests that another site
 * sends through the user's browser are refused here.
 *
 * Hosted mode is an explicit future adapter; it must not be enabled by
 * accident. When it returns, keep the Clerk middleware in a separate module
 * and branch on AUTH_MODE here.
 */
export default function proxy(request: NextRequest): NextResponse {
  const blocker = requestBlocker({
    method: request.method,
    host: request.headers.get("host"),
    origin: request.headers.get("origin"),
    fetchSite: request.headers.get("sec-fetch-site"),
    localMode: process.env.AUTH_MODE !== "hosted",
    appUrl: process.env.NEXT_PUBLIC_APP_URL,
  });
  return blocker
    ? NextResponse.json({ error: blocker }, { status: 403 })
    : NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*", "/((?!_next|.*\\..*).*)"],
};
