import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

/** Current session user (or null). Used by the client to render auth state. */
export async function GET() {
  const user = await getCurrentUser();
  return NextResponse.json({ user });
}
