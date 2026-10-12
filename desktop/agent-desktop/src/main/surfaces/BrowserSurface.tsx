export function BrowserSurface() {
  return (
    <div className="browser" aria-label="浏览器">
      <div className="browser-chrome">127.0.0.1 /login</div>
      <form className="browser-page" onSubmit={(event) => event.preventDefault()}>
        <label>
          邮箱
          <input readOnly value="ada@example.com" />
        </label>
        <p className="field-error">密码和账号不匹配</p>
        <button type="button">登录</button>
      </form>
    </div>
  )
}
