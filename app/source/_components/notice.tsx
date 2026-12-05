// The source views are the official record, not a translated reading surface.
// Keep the German text visible and tell the reader why the page is mixed.
export function SourceNotice() {
  return (
    <p className="rounded-lg border border-hairline bg-surface px-4 py-3 text-sm text-muted">
      Official record in German. The English answer is a reading aid; open the
      original sources to verify the wording.
    </p>
  );
}
