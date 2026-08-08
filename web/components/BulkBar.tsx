"use client";

import { Trash2, Star, StarOff, FolderInput, X, CheckCheck, RotateCcw } from "lucide-react";

export type BulkScope = "live" | "deleted";

/**
 * The action bar for Organize mode.
 *
 * "Select all" is the interesting control. The gallery is keyset-paginated, so
 * the browser holds one page — ticking every visible tile would select 120 of
 * 3,000 while looking like it selected everything. Instead this offers an
 * explicit second step: select the page, then "select all N matching", which
 * sends the *filter* to the server rather than a list of ids. The two are
 * visibly different actions because they genuinely do different things.
 */
export default function BulkBar({
  scope,
  selectedCount,
  pageCount,
  totalCount,
  allMatching,
  folders,
  busy,
  onSelectPage,
  onSelectAllMatching,
  onClear,
  onDelete,
  onRestore,
  onPurge,
  onFavorite,
  onMove,
}: {
  scope: BulkScope;
  selectedCount: number;
  pageCount: number;
  totalCount: number;
  /** True when the selection means "everything matching the filter", not a list. */
  allMatching: boolean;
  folders: { id: string; name: string }[];
  busy: boolean;
  onSelectPage: () => void;
  onSelectAllMatching: () => void;
  onClear: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onPurge: () => void;
  onFavorite: (on: boolean) => void;
  onMove: (folderId: string | null) => void;
}) {
  const nothing = selectedCount === 0 && !allMatching;
  const effective = allMatching ? totalCount : selectedCount;

  return (
    <div className="panel flex flex-wrap items-center gap-2 p-3 text-sm">
      {nothing ? (
        <>
          <span className="data text-muted">
            Tap frames to select
            {scope === "live" ? ", then move, favourite or delete them." : " to restore."}
          </span>
          {pageCount > 0 && (
            <button onClick={onSelectPage} className="btn btn-line ml-auto">
              <CheckCheck className="h-4 w-4" />
              Select this page ({pageCount})
            </button>
          )}
        </>
      ) : (
        <>
          <span className="data text-mark">
            {allMatching ? `All ${totalCount} selected` : `${selectedCount} selected`}
          </span>

          {/* Only offered when it would actually widen the selection. */}
          {!allMatching && totalCount > pageCount && selectedCount === pageCount && (
            <button onClick={onSelectAllMatching} className="btn btn-line">
              Select all {totalCount}
            </button>
          )}

          {scope === "live" ? (
            <>
              <button
                onClick={() => onFavorite(true)}
                disabled={busy}
                className="btn btn-line"
              >
                <Star className="h-4 w-4" />
                Favourite
              </button>
              <button
                onClick={() => onFavorite(false)}
                disabled={busy}
                className="btn btn-line"
              >
                <StarOff className="h-4 w-4" />
                Unfavourite
              </button>
              {folders.map((f) => (
                <button
                  key={f.id}
                  onClick={() => onMove(f.id)}
                  disabled={busy}
                  className="btn btn-line"
                >
                  <FolderInput className="h-4 w-4" />
                  {f.name}
                </button>
              ))}
              <button onClick={() => onMove(null)} disabled={busy} className="btn btn-line">
                Unsorted
              </button>
              <button
                onClick={onDelete}
                disabled={busy}
                className="btn btn-line text-mark hover:border-mark/50"
              >
                <Trash2 className="h-4 w-4" />
                {busy ? "Working…" : `Delete ${effective}`}
              </button>
            </>
          ) : (
            <>
              <button onClick={onRestore} disabled={busy} className="btn btn-mark">
                <RotateCcw className="h-4 w-4" />
                Restore {effective}
              </button>
              <button
                onClick={onPurge}
                disabled={busy}
                className="btn btn-line text-mark hover:border-mark/50"
              >
                <Trash2 className="h-4 w-4" />
                Delete forever
              </button>
            </>
          )}

          <button onClick={onClear} className="btn btn-line ml-auto">
            <X className="h-4 w-4" />
            Clear
          </button>
        </>
      )}
    </div>
  );
}
