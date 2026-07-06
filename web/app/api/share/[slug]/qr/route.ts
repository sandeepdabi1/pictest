import { NextRequest, NextResponse } from "next/server";
import QRCode from "qrcode";
import { query } from "@/lib/db";
import { guestUrl } from "@/lib/share";

export const runtime = "nodejs";

/**
 * SVG QR code for an event's guest link. Public by design: the slug already *is*
 * the capability, so anyone who can build `/g/<slug>` can also render its QR.
 * SVG keeps it crisp at any print size with no canvas/native dependency.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;

  // Confirm the slug resolves to a real event before minting a code for it.
  const [event] = await query<{ id: string }>(
    `SELECT id FROM events WHERE share_slug = $1`,
    [slug],
  );
  if (!event) return NextResponse.json({ error: "unknown link" }, { status: 404 });

  const svg = await QRCode.toString(guestUrl(req, slug), {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 1,
    color: { dark: "#0b0b0f", light: "#ffffff" },
  });

  return new NextResponse(svg, {
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
