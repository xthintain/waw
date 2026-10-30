/**
 * Input-modality tracking for focus rings.
 *
 * WebKitGTK marks pointer-clicked buttons as `:focus-visible` far more eagerly
 * than Chromium does, so every card whose whole surface is a <button> (project
 * headers, tool cards, thinking cards) flashed the UA's blue rectangle after a
 * click. The UA heuristic cannot be trusted here, so track the modality
 * ourselves: a pointerdown flips the document to pointer mode, Tab/F6 flips it
 * back. `styles.css` only paints a ring under `html.kbd-nav`.
 */
const KEYBOARD_CLASS = 'kbd-nav'

export function installFocusModality(): void {
  const root = document.documentElement
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Tab' || event.key === 'F6') root.classList.add(KEYBOARD_CLASS)
  }
  const onPointerDown = () => root.classList.remove(KEYBOARD_CLASS)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointerdown', onPointerDown, true)
}
