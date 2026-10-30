/** Local workspace glyph for project headers (remote uses RemoteIcon).
 *
 * The glyph carries the open/closed state itself, so the header needs no
 * separate chevron: at 260px wide the extra 20px went straight out of the
 * project name.
 */
export function ProjectIcon({ open = false }: { open?: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden
    >
      {open ? (
        <>
          <path d="M2.2 6.3V4.1a1.2 1.2 0 0 1 1.2-1.2h2.1l1.2 1.3h5.9a1.2 1.2 0 0 1 1.2 1.2v.9" />
          <path d="M2.8 6.3h10.5l-1.2 5.6a1.2 1.2 0 0 1-1.2 1H3.6a1.2 1.2 0 0 1-1.2-1z" />
        </>
      ) : (
        <path d="M2.2 5.2V4.1A1.2 1.2 0 0 1 3.4 2.9h2.1L6.7 4.2h5.9A1.2 1.2 0 0 1 13.8 5.4v6.3A1.2 1.2 0 0 1 12.6 13H3.4A1.2 1.2 0 0 1 2.2 11.7V5.2z" />
      )}
    </svg>
  )
}
