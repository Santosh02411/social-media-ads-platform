import type { Campaign, CampaignPlatform } from '@/types'

/** Colour of a campaign's status badge. */
export const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-800',
  publishing: 'bg-blue-100 text-blue-800',
  active: 'bg-green-100 text-green-800',
  paused: 'bg-yellow-100 text-yellow-800',
  completed: 'bg-purple-100 text-purple-800',
}

const PLATFORM_STATUS: Record<CampaignPlatform['status'], { label: string; style: string }> = {
  pending: { label: 'queued', style: 'bg-gray-100 text-gray-700' },
  processing: { label: 'publishing…', style: 'bg-blue-100 text-blue-800' },
  retrying: { label: 'retrying…', style: 'bg-yellow-100 text-yellow-800' },
  success: { label: 'created', style: 'bg-green-100 text-green-800' },
  failed: { label: 'failed', style: 'bg-red-100 text-red-800' },
}

/** Text and colour of a campaign's badge, including a switch that is still being applied. */
export function campaignBadge(c: Pick<Campaign, 'status' | 'pending_status'>) {
  if (c.pending_status === 'active') return { label: 'activating…', style: STATUS_STYLES.publishing }
  if (c.pending_status === 'paused') return { label: 'pausing…', style: STATUS_STYLES.publishing }
  return { label: c.status, style: STATUS_STYLES[c.status] || STATUS_STYLES.draft }
}

/** "pending" on a draft just means it has not been published yet; it only means "queued" while publishing. */
export function platformBadge(status: CampaignPlatform['status'], campaignStatus: Campaign['status']) {
  if (status === 'pending' && campaignStatus !== 'publishing') {
    return { label: 'not published yet', style: 'bg-gray-100 text-gray-600' }
  }
  return PLATFORM_STATUS[status] || PLATFORM_STATUS.pending
}
