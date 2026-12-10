import { s, MUTED, WARN } from "../../theme.js"

// Where an entry came from. Manual / schedule entries were added by an admin (see supabase/manual-time-entries.sql).
export const entrySourceLabel = (src) => (src === "schedule" ? "From schedule" : src === "manual" ? "Added by admin" : "")
export function SourceTag({ src, by, edited }) {
  const label = entrySourceLabel(src)
  return (
    <>
      {label && <span title={by ? `Added by ${by}` : label} style={s.badge(WARN)}>{label}</span>}
      {edited && <span title={`Times last changed by ${edited}`} style={{ ...s.badge(MUTED, "#eef0ec"), marginLeft: label ? 4 : 0 }}>Edited</span>}
    </>
  )
}

