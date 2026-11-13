import { useSyncExternalStore } from 'react'
import { dismissNotice, getNotices, subscribeNotices } from '../lib/app-notice'

/** Stacked one-line notices under the host status bar. */
export function NoticeBar() {
  const notices = useSyncExternalStore(subscribeNotices, getNotices, getNotices)
  if (notices.length === 0) return null
  return (
    <div className="app-notices">
      {notices.map((notice) => (
        <div className="app-notice" role="alert" key={notice.id}>
          <span className="app-notice-text">{notice.text}</span>
          <button
            type="button"
            className="app-notice-close"
            aria-label="关闭提示"
            onClick={() => dismissNotice(notice.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
