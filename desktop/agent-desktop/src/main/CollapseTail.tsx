/**
 * 展开块末尾的「收起」键。
 *
 * 开合开关在标题栏上，块一展开、内容长起来，就得滚回顶部才能点它。这个尾巴
 * 贴在展开内容的最后一行，始终紧跟着正文末尾，合上和标题栏点一次等价。
 * 样式在 styles/block-tail.css，由各块自己决定放哪（思考块 / 思考栏 / 工具栏）。
 * 单张工具卡不设这个尾巴：卡面本身点标题就开合，收起键只留在工具栏底。
 */
export function CollapseTail({ onClick, label = '收起' }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" className="block-tail" onClick={onClick}>
      <span className="block-tail-caret" aria-hidden>
        ▴
      </span>
      {label}
    </button>
  )
}
