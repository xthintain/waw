/** A 工程树 project's glyph: local working tree with `.bdynd` snapshots. */
import { TreeIcon } from './TreeIcon'

export function TreeProjectMark() {
  return (
    <span className="project-mark tree" title="工程树项目（.bdynd + Git）">
      <TreeIcon />
    </span>
  )
}
