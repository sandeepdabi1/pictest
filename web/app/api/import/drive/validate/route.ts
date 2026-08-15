import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import {
  DriveError,
  driveConfigured,
  inspectFolder,
  listFolderFiles,
  parseFolderId,
} from "@/lib/drive";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Check a pasted Drive link and report what is in it, before committing.
 *
 * Split from /start deliberately: the photographer gets "Wedding — Raw, 1,284
 * photos, 38GB. Import?" and can correct a wrong link or a wrong sharing
 * setting in seconds, rather than starting a job that fails eleven files in.
 *
 * Body:  { link }
 * Reply: { folderId, folderName, fileCount, totalBytes }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  if (!driveConfigured()) {
    return NextResponse.json(
      { error: "Google Drive import isn't set up on this server yet." },
      { status: 501 },
    );
  }

  const body = await req.json().catch(() => ({}));
  const folderId = parseFolderId((body.link ?? "").toString());
  if (!folderId) {
    return NextResponse.json(
      {
        error:
          "That doesn't look like a Drive folder link. In Drive, open the folder, " +
          "press Share, and copy the link.",
      },
      { status: 400 },
    );
  }

  try {
    const folder = await inspectFolder(folderId);
    const files = await listFolderFiles(folderId);
    return NextResponse.json({
      folderId: folder.id,
      folderName: folder.name,
      fileCount: files.length,
      totalBytes: files.reduce((s, f) => s + (f.size ?? 0), 0),
      // Enough to show a preview list without sending 1,284 names.
      sample: files.slice(0, 5).map((f) => f.name),
    });
  } catch (err) {
    if (err instanceof DriveError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.code === "rate_limited" ? 429 : 400 },
      );
    }
    throw err;
  }
}
