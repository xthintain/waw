import type { NetdiskProblem } from '../../lib/netdisk-problem'

/** A failure as the sync surface renders it: title, reason, diagnostic rows. */
export function NetdiskProblemBlock({ problem }: { problem: NetdiskProblem }) {
  return (
    <div className="netdisk-problem" role="alert">
      <strong className="netdisk-problem-title">{problem.title}</strong>
      <p className="netdisk-problem-reason">{problem.reason}</p>
      {problem.meta.length > 0 ? (
        <dl className="netdisk-problem-meta">
          {problem.meta.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  )
}
