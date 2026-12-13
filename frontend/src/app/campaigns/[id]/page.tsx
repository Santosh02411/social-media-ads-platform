'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeftIcon,
  ArrowDownTrayIcon,
  PauseIcon,
  PencilSquareIcon,
  PlayIcon,
  RocketLaunchIcon,
  TrashIcon,
} from '@heroicons/react/24/outline'
import DashboardLayout from '@/components/DashboardLayout'
import { useConfirm } from '@/components/ConfirmProvider'
import { KpiGrid, PlatformSpendChart, SpendClicksChart } from '@/components/PerformanceCharts'
import { ErrorState, SkeletonList } from '@/components/states'
import { campaignBadge, platformBadge } from '@/lib/campaignUi'
import { COUNTRIES } from '@/lib/countries'
import { API_URL, PLATFORM_LABELS, formatMoney, timeAgo } from '@/lib/format'
import {
  downloadPerformanceCsv,
  isCampaignBusy,
  useCampaign,
  useCampaignAction,
  useCampaignMetrics,
  useDeleteCampaign,
} from '@/lib/hooks'

const RANGES = [7, 30, 90]

function Card({
  title,
  children,
  action,
}: {
  title: string
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <section className="mb-6 rounded-lg bg-white p-6 shadow">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-gray-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-gray-900 break-words">{children || '–'}</dd>
    </div>
  )
}

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const confirm = useConfirm()
  const [days, setDays] = useState(30)
  const detail = useCampaign(id)
  const metrics = useCampaignMetrics(id, days)
  const action = useCampaignAction()
  const remove = useDeleteCampaign()

  if (detail.isLoading) {
    return (
      <DashboardLayout>
        <div className="px-4 py-8 sm:px-6 lg:px-8">
          <SkeletonList rows={3} height="h-40" />
        </div>
      </DashboardLayout>
    )
  }

  if (detail.isError || !detail.data) {
    return (
      <DashboardLayout>
        <div className="px-4 py-8 sm:px-6 lg:px-8">
          <ErrorState
            message="This campaign could not be loaded. It may have been deleted."
            onRetry={() => detail.refetch()}
          />
          <p className="mt-4 text-center">
            <Link href="/campaigns" className="text-primary-600 underline">
              Back to campaigns
            </Link>
          </p>
        </div>
      </DashboardLayout>
    )
  }

  const { campaign: c, media, jobs } = detail.data
  const platforms = c.platforms ?? []
  const published = platforms.filter((p) => p.status === 'success').length
  const hasFailed = platforms.some((p) => p.status === 'failed')
  const busy = isCampaignBusy(c) || action.isPending
  const canPublish =
    c.status !== 'publishing' && c.status !== 'completed' && platforms.some((p) => p.status !== 'success')
  const badge = campaignBadge(c)
  const currency = metrics.data?.currency || 'USD'
  const platformName = (platformId: string) =>
    platforms.find((p) => p.platformId === platformId)?.platformName ?? 'Platform'

  const run = (act: 'publish' | 'activate' | 'pause') => action.mutate({ id: c.id, action: act })

  async function confirmDelete() {
    const ok = await confirm({
      title: `Delete "${c.title}"?`,
      description: 'The campaign is removed from this app. Paused ads may still exist in your ad accounts.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (ok) remove.mutate(c.id, { onSuccess: () => router.replace('/campaigns') })
  }

  return (
    <DashboardLayout>
      <div className="px-4 py-8 sm:px-6 lg:px-8">
        <Link
          href="/campaigns"
          className="mb-4 inline-flex items-center text-sm text-gray-600 hover:text-gray-900"
        >
          <ArrowLeftIcon className="mr-1 h-4 w-4" aria-hidden="true" /> Back to campaigns
        </Link>

        <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-3xl font-bold text-gray-900 break-words">{c.title}</h1>
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.style}`}
              >
                {badge.label}
              </span>
            </div>
            <p className="mt-2 text-gray-600">
              {Number(c.budget).toFixed(2)} {c.budget_type === 'daily' ? 'per day' : 'in total'} ·{' '}
              {c.objective === 'TRAFFIC' ? 'Website traffic' : 'Awareness'} · updated {timeAgo(c.updated_at)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canPublish && (
              <button className="btn-primary" disabled={busy} onClick={() => run('publish')}>
                <RocketLaunchIcon className="mr-1 h-4 w-4" aria-hidden="true" />
                {hasFailed ? 'Retry failed' : 'Publish'}
              </button>
            )}
            {published > 0 && c.status === 'paused' && (
              <button className="btn-success" disabled={busy} onClick={() => run('activate')}>
                <PlayIcon className="mr-1 h-4 w-4" aria-hidden="true" />
                Activate
              </button>
            )}
            {published > 0 && c.status === 'active' && (
              <button className="btn-warning" disabled={busy} onClick={() => run('pause')}>
                <PauseIcon className="mr-1 h-4 w-4" aria-hidden="true" />
                Pause
              </button>
            )}
            {c.status !== 'publishing' && (
              <Link href={`/campaigns/${c.id}/edit`} className="btn-outline">
                <PencilSquareIcon className="mr-1 h-4 w-4" aria-hidden="true" />
                Edit
              </Link>
            )}
            <button
              className="btn-outline text-red-700"
              disabled={busy}
              onClick={confirmDelete}
              aria-label="Delete campaign"
            >
              <TrashIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Performance */}
        <Card
          title="Performance"
          action={
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-md shadow-sm" role="group" aria-label="Date range">
                {RANGES.map((r) => (
                  <button
                    key={r}
                    onClick={() => setDays(r)}
                    className={`-ml-px border px-3 py-1.5 text-sm font-medium first:ml-0 first:rounded-l-md last:rounded-r-md ${
                      days === r
                        ? 'border-primary-600 bg-primary-600 text-white'
                        : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    {r}d
                  </button>
                ))}
              </div>
              <button className="btn-outline" onClick={() => downloadPerformanceCsv(days, c.id)}>
                <ArrowDownTrayIcon className="mr-1 h-4 w-4" aria-hidden="true" />
                Export CSV
              </button>
            </div>
          }
        >
          {metrics.isError ? (
            <ErrorState message="Could not load this campaign's numbers." onRetry={() => metrics.refetch()} />
          ) : !metrics.data ? (
            <SkeletonList rows={1} height="h-32" />
          ) : !metrics.data.hasData ? (
            <p className="text-sm text-gray-600">
              {published === 0
                ? 'Nothing to show yet: this campaign has not been published.'
                : 'No numbers yet. They appear once the ads have delivered impressions and the next sync has run.'}
            </p>
          ) : (
            <>
              <KpiGrid summary={metrics.data} days={days} />
              <SpendClicksChart summary={metrics.data} days={days} />
              <PlatformSpendChart summary={metrics.data} />
              <p className="mt-3 text-xs text-gray-500">
                Total spend {formatMoney(metrics.data.totals.spend, currency)} · last synced{' '}
                {timeAgo(metrics.data.lastSyncedAt)}
              </p>
            </>
          )}
        </Card>

        {/* Platforms */}
        <Card title="Platforms">
          <ul className="divide-y divide-gray-100">
            {platforms.map((p) => {
              const pill = platformBadge(p.status, c.status)
              return (
                <li
                  key={p.id}
                  className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <span className="font-medium text-gray-900">
                      {PLATFORM_LABELS[p.platformType] || p.platformType}
                    </span>{' '}
                    <span className="text-sm text-gray-500">({p.platformName})</span>
                    {p.errorMessage && (
                      <p
                        className={`mt-1 text-sm ${p.status === 'failed' ? 'text-red-700' : 'text-yellow-700'}`}
                      >
                        {p.errorMessage}
                      </p>
                    )}
                  </div>
                  <div className="text-sm text-gray-500 sm:text-right">
                    <span className={`rounded-full px-2 py-0.5 text-xs ${pill.style}`}>{pill.label}</span>
                    {p.publishedAt && <span className="ml-2">published {timeAgo(p.publishedAt)}</span>}
                    {p.externalId && (
                      <span className="ml-2 font-mono text-xs">id {p.externalId.split('/').pop()}</span>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </Card>

        {/* Creative + audience */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card title="Ad creative">
            <dl className="space-y-3">
              <Fact label="Headline">{c.headline}</Fact>
              <Fact label="Ad text">{c.ad_copy}</Fact>
              <Fact label="Button">{c.call_to_action.replace('_', ' ').toLowerCase()}</Fact>
              <Fact label="Destination">{c.destination_url}</Fact>
              {c.variants.headlines.length > 0 && (
                <Fact label="More headlines (Google)">{c.variants.headlines.join(' · ')}</Fact>
              )}
              {c.variants.descriptions.length > 0 && (
                <Fact label="Descriptions (Google)">{c.variants.descriptions.join(' · ')}</Fact>
              )}
            </dl>
            {media.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-3">
                {media.map((m) =>
                  m.mime_type.startsWith('image/') ? (
                    <img
                      key={m.id}
                      src={`${API_URL}${m.url}`}
                      alt={m.original_name}
                      className="h-20 w-20 rounded-md object-cover"
                    />
                  ) : (
                    <div
                      key={m.id}
                      className="flex h-20 w-28 items-center justify-center rounded-md bg-gray-100 px-1 text-center text-xs text-gray-600"
                    >
                      Video: {m.original_name}
                    </div>
                  ),
                )}
              </div>
            )}
          </Card>

          <Card title="Audience, budget and schedule">
            <dl className="space-y-3">
              <Fact label="Countries">
                {c.targeting.countries.map((code) => COUNTRIES[code] ?? code).join(', ')}
              </Fact>
              <Fact label="Ages">
                {c.targeting.ageMin}–{c.targeting.ageMax}
              </Fact>
              {c.targeting.keywords.length > 0 && (
                <Fact label="Google keywords">{c.targeting.keywords.join(', ')}</Fact>
              )}
              <Fact label="Budget">
                {Number(c.budget).toFixed(2)} {c.budget_type === 'daily' ? 'per day' : 'for the whole run'}
              </Fact>
              <Fact label="Runs">
                {c.schedule_start ? c.schedule_start.slice(0, 10) : 'as soon as it is activated'} →{' '}
                {c.schedule_end ? c.schedule_end.slice(0, 10) : 'no end date'}
              </Fact>
              <Fact label="First publish">
                {c.publish_paused ? 'Created paused (recommended)' : 'Goes live straight away'}
              </Fact>
            </dl>
          </Card>
        </div>

        {/* Activity */}
        <Card title="Recent activity">
          {jobs.length === 0 ? (
            <p className="text-sm text-gray-600">Nothing has happened yet.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {jobs.map((j) => (
                <li
                  key={j.id}
                  className="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <span>
                    <span className="font-medium text-gray-900">
                      {j.action === 'publish' ? 'Publish to' : 'Switch on/off on'}{' '}
                      {platformName(j.platform_id)}
                    </span>
                    {j.error_message && <span className="ml-2 text-red-700">{j.error_message}</span>}
                  </span>
                  <span className="text-gray-500">
                    {j.status}
                    {j.retry_count > 1 ? ` after ${j.retry_count} attempts` : ''} · {timeAgo(j.updated_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </DashboardLayout>
  )
}
