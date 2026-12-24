import { NextResponse, type NextRequest } from "next/server";
import { getRequiredRolesForApi, requireAuthResponse } from "./lib/auth";

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (!pathname.startsWith("/api/v1/")) {
    return NextResponse.next();
  }

  const required = getRequiredRolesForApi(request.method, pathname);
  const check = await requireAuthResponse(request.headers, required);
  if (!check.ok) {
    return check.response;
  }

  const reqHeaders = new Headers(request.headers);
  reqHeaders.set("x-resolved-role", check.session.role);
  reqHeaders.set("x-resolved-user-id", check.session.userId);
  reqHeaders.set("x-auth-verified-by", check.session.verifiedBy);
  return NextResponse.next({ request: { headers: reqHeaders } });
}

export const config = {
  matcher: ["/api/v1/:path*"],
};
