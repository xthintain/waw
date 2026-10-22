export function DiffSurface() {
  return (
    <>
      <div className="path">src / pages / LoginPage.tsx</div>
      <div className="diff" aria-label="代码更改">
        <div className="row del">
          <span className="ln">8</span>
          <span>-</span>
          <span>{'{error ? <ErrorModal message={error} /> : null}'}</span>
        </div>
        <div className="row add">
          <span className="ln">8</span>
          <span>+</span>
          <span>{'{error ? <p className="field-error">{error}</p> : null}'}</span>
        </div>
      </div>
    </>
  )
}
