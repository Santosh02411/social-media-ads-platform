'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  CubeIcon,
  DocumentDuplicateIcon,
  MagnifyingGlassIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RocketLaunchIcon,
  TrashIcon,
} from '@heroicons/react/24/outline'
import DashboardLayout from '@/components/DashboardLayout'
import {
  isCampaignBusy as isBusy,
  useCampaignAction,
  useCampaigns,
  useDeleteCampaign,
  useDuplicateCampaign,
} from '@/lib/hooks'
import { useConfirm, usePrompt } from '@/components/ConfirmProvider'
import { EmptyState, ErrorState, SkeletonList } from '@/components/states'
import { PLATFORM_LABELS } from '@/lib/format'
import type { Campaign, CampaignPlatform } from '@/types'

const PAGE_SIZE = 10

const SORTS: { value: string; label: string; sort: string; order: 'asc' | 'desc' }[] = [
  { value: 'newest', label: 'Newest first', sort: 'created_at', order: 'desc' },
  { value: 'oldest', label: 'Oldest first', sort: 'created_at', order: 'asc' },
  { value: 'name', label: 'Name A–Z', sort: 'title', order: 'asc' },
  { value: 'budget', label: 'Budget: high to low', sort: 'budget', order: 'desc' },
  { value: 'updated', label: 'Recently updated', sort: 'updated_at', order: 'desc' },
]

const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-800',
  publishing: 'bg-blue-100 text-blue-800',
  active: 'bg-green-100 text-green-800',
  paused: 'bg-yellow-100 text-yellow-800',
  completed: 'bg-blue-100 text-blue-800',
}

const PLATFORM_STATUS: Record<CampaignPlatform['status'], { label: string; style: string }> = {
  pending: { label: 'queued', style: 'bg-gray-100 text-gray-700' },
  processing: { label: 'publishing…', style: 'bg-blue-100 text-blue-800' },
  retrying: { label: 'retrying…', style: 'bg-yellow-100 text-yellow-800' },
  success: { label: 'created', style: 'bg-green-100 text-green-800' },
  failed: { label: 'failed', style: 'bg-red-100 text-red-800' },
}

export default function CampaignsPage() {
  const confirm = useConfirm()
  const prompt = usePrompt()
  const [searchTerm, setSearchTerm] = useState('')
  const [query, setQuery] = useState('') // debounced search text actually sent to the API
  const [filterStatus, setFilterStatus] = useState('all')
  const [sortKey, setSortKey] = useState('newest')
  const [page, setPage] = useState(0)

  // Wait for the user to stop typing before searching
  useEffect(() => {
    const t = setTimeout(() => setQuery(searchTerm.trim()), 300)
    return () => clearTimeout(t)
  }, [searchTerm])

  // Any change to the filters goes back to the first page
  useEffect(() => setPage(0), [query, filterStatus, sortKey])

  const chosen = SORTS.find((s) => s.value === sortKey) || SORTS[0]
  const list = useCampaigns({
    q: query,
    status: filterStatus,
    sort: chosen.sort,
    order: chosen.order,
    page,
    pageSize: PAGE_SIZE,
  })
  const action = useCampaignAction()
  const remove = useDeleteCampaign()
  const duplicateCampaign = useDuplicateCampaign()

  const campaigns = list.data?.campaigns ?? []
  const pagination = list.data?.pagination
  const loading = list.isLoading

  const run = (campaign: Campaign, act: 'publish' | 'activate' | 'pause') =>
    action.mutate({ id: campaign.id, action: act })

  async function duplicate(campaign: Campaign) {
    const newTitle = await prompt({
      title: 'Duplicate campaign',
      label: 'Title for the copy',
      defaultValue: `${campaign.title} (copy)`,
      confirmLabel: 'Duplicate',
    })
    if (newTitle) duplicateCampaign.mutate({ id: campaign.id, newTitle })
  }

  async function confirmRemove(campaign: Campaign) {
    const ok = await confirm({
      title: `Delete "${campaign.title}"?`,
      description: 'The campaign is removed from this app. Paused ads may still exist in your ad accounts.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (ok) remove.mutate(campaign.id) // e.g. "Pause the campaign before deleting it" comes back as an error toast
  }

  const filtered = campaigns
  const filtersActive = Boolean(query) || filterStatus !== 'all'

  if (loading) {
    return (
      <DashboardLayout>
        <div className="px-4 py-8 sm:px-6 lg:px-8">
          <SkeletonList />
        </div>
      </DashboardLayout>
    )
  }

  return (
    <DashboardLayout>
      <div className="px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-3xl font-bold text-gray-900">Campaigns</h1>
            <p className="mt-2 text-gray-600">
              Create, publish and control your ads across every connected platform.
            </p>
          </div>
          <Link href="/campaigns/new" className="btn-primary">
            <PlusIcon className="h-5 w-5 mr-2" />
            New Campaign
          </Link>
        </div>

        <div className="bg-white p-4 rounded-lg shadow mb-6 flex flex-col sm:flex-row gap-4">
          <div className="relative flex-1">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-500" />
            <input
              className="input pl-10"
              placeholder="Search campaigns…"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              aria-label="Search campaigns"
            />
          </div>
          <select
            className="input sm:w-48"
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="all">All statuses</option>
            {Object.keys(STATUS_STYLES).map((s) => (
              <option key={s} value={s}>
                {s[0].toUpperCase() + s.slice(1)}
              </option>
            ))}
          </select>
          <select
            className="input sm:w-52"
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value)}
            aria-label="Sort campaigns"
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>

        {list.isError ? (
          <ErrorState message="Could not load your campaigns." onRetry={() => list.refetch()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={CubeIcon}
            title={filtersActive ? 'No campaigns match your filters' : 'No campaigns yet'}
            description={
              filtersActive
                ? 'Try a different search or clear the filters.'
                : 'Create a campaign and publish it to Facebook, Instagram, Google Ads and TikTok.'
            }
            action={
              filtersActive ? undefined : { label: 'Create your first campaign', href: '/campaigns/new' }
            }
          />
        ) : (
          <ul className="space-y-4">
            {filtered.map((c) => {
              const platforms = c.platforms || []
              const published = platforms.filter((p) => p.status === 'success').length
              const hasFailed = platforms.some((p) => p.status === 'failed')
              const busy = isBusy(c) || (action.isPending && action.variables?.id === c.id)
              const canPublish = c.status !== 'publishing' && platforms.some((p) => p.status !== 'success')

              return (
                <li key={c.id} className="bg-white rounded-lg shadow p-6">
                  <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex items-center gap-3">
                        <h2 className="text-lg font-semibold text-gray-900 truncate">{c.title}</h2>
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${c.pending_status ? STATUS_STYLES.publishing : STATUS_STYLES[c.status] || STATUS_STYLES.draft}`}
                        >
                          {c.pending_status === 'active'
                            ? 'activating…'
                            : c.pending_status === 'paused'
                              ? 'pausing…'
                              : c.status}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-gray-600">
                        {Number(c.budget).toFixed(2)} {c.budget_type === 'daily' ? 'per day' : 'total'} ·{' '}
                        {c.objective === 'TRAFFIC' ? 'Traffic' : 'Awareness'} ·{' '}
                        {c.targeting?.countries?.join(', ')}
                      </p>
                      {c.destination_url && (
                        <p className="mt-1 text-sm text-gray-500 truncate">
                          {c.headline} → {c.destination_url}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {canPublish && (
                        <button className="btn-primary" disabled={busy} onClick={() => run(c, 'publish')}>
                          <RocketLaunchIcon className="h-4 w-4 mr-1" />
                          {hasFailed ? 'Retry failed' : 'Publish'}
                        </button>
                      )}
                      {published > 0 && c.status === 'paused' && (
                        <button className="btn-success" disabled={busy} onClick={() => run(c, 'activate')}>
                          <PlayIcon className="h-4 w-4 mr-1" />
                          Activate
                        </button>
                      )}
                      {published > 0 && c.status === 'active' && (
                        <button className="btn-warning" disabled={busy} onClick={() => run(c, 'pause')}>
                          <PauseIcon className="h-4 w-4 mr-1" />
                          Pause
                        </button>
                      )}
                      <button
                        className="btn-outline"
                        disabled={busy}
                        onClick={() => duplicate(c)}
                        title="Duplicate"
                      >
                        <DocumentDuplicateIcon className="h-4 w-4" />
                      </button>
                      <button
                        className="btn-outline text-red-700"
                        disabled={busy}
                        onClick={() => confirmRemove(c)}
                        title="Delete"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {platforms.length > 0 && (
                    <div className="mt-4 border-t border-gray-100 pt-4">
                      <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {platforms.map((p) => {
                          // "pending" on a draft just means it has not been published yet
                          const state =
                            p.status === 'pending' && c.status !== 'publishing'
                              ? { label: 'not published yet', style: 'bg-gray-100 text-gray-600' }
                              : PLATFORM_STATUS[p.status] || PLATFORM_STATUS.pending
                          return (
                            <li key={p.id} className="text-sm">
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-gray-800">
                                  {PLATFORM_LABELS[p.platformType] || p.platformType}
                                </span>
                                <span className={`px-2 py-0.5 rounded-full text-xs ${state.style}`}>
                                  {state.label}
                                </span>
                              </div>
                              {p.errorMessage && (
                                <p
                                  className={`mt-1 text-xs ${p.status === 'failed' ? 'text-red-700' : 'text-yellow-700'}`}
                                >
                                  {p.errorMessage}
                                </p>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                      {c.status === 'paused' && published > 0 && (
                        <p className="mt-3 text-xs text-gray-500">
                          Ads exist on the platforms but are paused: nothing is running or spending until you
                          activate.
                        </p>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        {pagination && pagination.total > PAGE_SIZE && (
          <nav className="mt-6 flex items-center justify-between" aria-label="Pagination">
            <p className="text-sm text-gray-600">
              {pagination.offset + 1}–{Math.min(pagination.offset + pagination.limit, pagination.total)} of{' '}
              {pagination.total}
            </p>
            <div className="flex gap-2">
              <button
                className="btn-outline"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                Previous
              </button>
              <button
                className="btn-outline"
                disabled={!pagination.hasMore}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </div>
          </nav>
        )}
      </div>
    </DashboardLayout>
  )
}
