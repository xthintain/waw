import type { SlashEcho } from '../slash/echo'

/**
 * A slash command in the transcript: the command the person typed, not the
 * instruction it expanded into.
 *
 * `/init` sends a page of method to the model; that page is the program's
 * voice, so drawing it as the user's own bubble made the transcript read as if
 * the person had pasted it. The command is the honest label, and the arguments
 * stay visible because they are what the person actually wrote.
 */
export function SlashTurn({ echo }: { echo: SlashEcho }) {
  return (
    <div className="slash-turn" data-command={echo.command}>
      <code className="slash-turn-cmd">/{echo.command}</code>
      {echo.args ? <span className="slash-turn-args">{echo.args}</span> : null}
    </div>
  )
}
