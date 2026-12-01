/**
 * The settings glyph.
 *
 * Deliberately a cog and not the previous circle-plus-eight-arms: at 30px that
 * drawing read as a brightness/sun control, and settings was reported as
 * "shortcut only" because nothing on screen looked like it.
 *
 * The outline is generated (8 teeth: 20° outer arcs, 17° root arcs, radii
 * 10 / 7.4 on a 24 grid) rather than a stroke-and-spokes sketch, because a
 * thick ring with short teeth is what survives 16px: spokes long enough to see
 * turn into sun rays, and a thin ring turns the whole thing into a donut.
 * Stroke 2.1 on the 24 grid is 1.4px at the 16px display size — the same
 * weight as the rest of `components/ui/Icon.tsx`.
 */
const GEAR_OUTLINE =
  'M21.85 10.26A10 10 0 0 1 21.85 13.74L19.18 13.79A7.4 7.4 0 0 1 18.34 15.81L20.19 17.74A10 10 0 0 1 17.74 20.19L15.81 18.34A7.4 7.4 0 0 1 13.79 19.18L13.74 21.85A10 10 0 0 1 10.26 21.85L10.21 19.18A7.4 7.4 0 0 1 8.19 18.34L6.26 20.19A10 10 0 0 1 3.81 17.74L5.66 15.81A7.4 7.4 0 0 1 4.82 13.79L2.15 13.74A10 10 0 0 1 2.15 10.26L4.82 10.21A7.4 7.4 0 0 1 5.66 8.19L3.81 6.26A10 10 0 0 1 6.26 3.81L8.19 5.66A7.4 7.4 0 0 1 10.21 4.82L10.26 2.15A10 10 0 0 1 13.74 2.15L13.79 4.82A7.4 7.4 0 0 1 15.81 5.66L17.74 3.81A10 10 0 0 1 20.19 6.26L18.34 8.19A7.4 7.4 0 0 1 19.18 10.21Z'

export function GearIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={GEAR_OUTLINE} />
      <circle cx="12" cy="12" r="3.2" />
    </svg>
  )
}
