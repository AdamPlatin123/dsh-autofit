/** A job can be delivered to multiple tabs, but only one may invoke the plugin manager. */
export function claimInstall(job, approved, now = Date.now()) {
  if (job.controller.signal.aborted || !job.result?.install) return false
  if (job.status !== 'ready' && job.status !== 'review') return false
  if ((job.status === 'review' || job.result.review) && approved !== true) return false
  job.status = 'installing'
  job.claimedAt = now
  return true
}

// Losing an acknowledgement means the installation outcome is unknown. Never re-issue it automatically.
export function expireClaim(job, now = Date.now()) {
  if (job.status !== 'installing' || now - job.claimedAt < 15 * 60_000) return
  job.status = 'failed'
  job.installed = { at: new Date(now).toISOString(), application: null,
    error: 'Installation not confirmed. Check the plugin manager before retrying.' }
  job.events.push({ at: now, type: 'installed', application: null, error: job.installed.error })
}
