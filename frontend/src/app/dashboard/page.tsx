'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowPathIcon, PlusIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import DashboardLayout from '@/components/DashboardLayout'
import { downloadPerformanceCsv, useAnalytics, useOverview, useSyncAnalytics } from '@/lib/hooks'
import { ErrorState } from '@/components/states'
import { KpiGrid, PlatformSpendChart, SpendClicksChart } from '@/components/PerformanceCharts'
import { formatMoney, formatNumber, formatPercent, timeAgo } from '@/lib/format'

const RANGES = [7, 30, 90]

export default function DashboardPage() {
  const [days, setDays] = useState(7)
  const analytics = useAnalytics(days)
  const overviewQuery = useOverview()
  const sync = useSyncAnalytics()

  const summary = analytics.data
  const overview = overviewQuery.data
  const loading = analytics.isLoading || overviewQuery.isLoading
  const refreshing = sync.isPending

  const currency = summary?.currency || 'USD'
  const money = (n: number) => formatMoney(n, currency)

  const failedJobs = overview?.jobs.failed_jobs || 0

  if (loading) {
    return (
      <DashboardLayout>
        <div className="animate-pulse px-4 sm:px-6 lg:px-8 py-8">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
            {[...Array(4)].map((_, i) => (
              <div key={i} className="bg-white p-6 rounded-lg shadow h-28" />
            ))}
          </div>
          <div className="bg-white rounded-lg shadow h-80" />
        </div>
      </DashboardLayout>
    )
  }

  return (
    <DashboardLayout>
      <div className="px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
          <div>
            <h1 className="text-3xl font-bold text-gray-900">Dashboard</h1>
            <p className="mt-2 text-gray-600">
              Performance pulled from your ad platforms · last synced {timeAgo(summary?.lastSyncedAt)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-md shadow-sm" role="group" aria-label="Date range">
              {RANGES.map((r) => (
                <button
                  key={r}
                  onClick={() => setDays(r)}
                  className={`px-3 py-2 text-sm font-medium border first:rounded-l-md last:rounded-r-md -ml-px first:ml-0 ${
                    days === r
                      ? 'bg-primary-600 text-white border-primary-600'
                      : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  {r}d
                </button>
              ))}
            </div>
            <button
              onClick={() => sync.mutate()}
              disabled={refreshing}
              className="btn-outline"
              title="Fetch the latest numbers from the platforms"
            >
              <ArrowPathIcon className={`h-5 w-5 mr-2 ${refreshing ? 'animate-spin' : ''}`} />
              Sync
            </button>
            <button
              type="button"
              onClick={() => downloadPerformanceCsv(days)}
              className="btn-outline"
              title="Download the numbers as a spreadsheet-ready CSV file"
            >
              Export CSV
            </button>
            <Link href="/campaigns/new" className="btn-primary">
              <PlusIcon className="h-5 w-5 mr-2" />
              New Campaign
            </Link>
          </div>
        </div>

        {analytics.isError && (
          <div className="mb-6">
            <ErrorState
              message="Could not load your performance numbers."
              onRetry={() => analytics.refetch()}
            />
          </div>
        )}

        {failedJobs > 0 && (
          <div className="mb-6 rounded-md bg-red-50 p-4 flex items-start">
            <ExclamationTriangleIcon className="h-5 w-5 text-red-500 mt-0.5 mr-3" />
            <p className="text-sm text-red-800">
              {failedJobs} publishing {failedJobs === 1 ? 'job has' : 'jobs have'} failed.{' '}
              <Link href="/status" className="font-medium underline">
                See why and retry
              </Link>
            </p>
          </div>
        )}

        {summary?.mixedCurrencies && (
          <div className="mb-6 rounded-md bg-yellow-50 p-4 text-sm text-yellow-800">
            Your ad accounts use different currencies. Spend totals add the raw amounts together, so treat
            them as approximate.
          </div>
        )}

        {summary && <KpiGrid summary={summary} days={days} />}

        {!summary?.hasData ? (
          <div className="bg-white rounded-lg shadow p-10 text-center mb-8">
            <h2 className="text-lg font-semibold text-gray-900">No performance data yet</h2>
            <p className="mt-2 text-gray-600 max-w-xl mx-auto">
              Numbers appear here after a campaign is published, activated and has delivered impressions. They
              come straight from Facebook, Instagram, Google Ads and TikTok, nothing is estimated.
            </p>
            <div className="mt-6 flex justify-center gap-3">
              <Link href="/integrations" className="btn-outline">
                Connect a platform
              </Link>
              <Link href="/campaigns" className="btn-primary">
                Go to campaigns
              </Link>
            </div>
          </div>
        ) : (
          <>
            <SpendClicksChart summary={summary} days={days} />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 mb-8">
              <PlatformSpendChart summary={summary} />

              <div className="bg-white rounded-lg shadow p-6">
                <h2 className="text-lg font-semibold text-gray-900 mb-4">Top campaigns by spend</h2>
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-500">
                      <th className="pb-2 font-medium">Campaign</th>
                      <th className="pb-2 font-medium text-right">Spend</th>
                      <th className="pb-2 font-medium text-right">Clicks</th>
                      <th className="pb-2 font-medium text-right">CTR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {summary.topCampaigns.map((c) => (
                      <tr key={c.id}>
                        <td className="py-2 text-gray-900 truncate max-w-[12rem]">{c.title}</td>
                        <td className="py-2 text-right">{money(c.spend)}</td>
                        <td className="py-2 text-right">{formatNumber(c.clicks)}</td>
                        <td className="py-2 text-right">
                          {c.impressions ? formatPercent((c.clicks / c.impressions) * 100) : '–'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* Account state */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 mb-8">
          <Link
            href="/campaigns"
            className="bg-white p-5 rounded-lg shadow hover:shadow-md transition-shadow"
          >
            <p className="text-sm text-gray-600">Active campaigns</p>
            <p className="text-2xl font-semibold text-gray-900">
              {overview?.campaigns.active_campaigns || 0}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              {overview?.campaigns.draft_campaigns || 0} drafts · {overview?.campaigns.paused_campaigns || 0}{' '}
              paused
            </p>
          </Link>
          <Link
            href="/integrations"
            className="bg-white p-5 rounded-lg shadow hover:shadow-md transition-shadow"
          >
            <p className="text-sm text-gray-600">Connected platforms</p>
            <p className="text-2xl font-semibold text-gray-900">
              {overview?.platforms.connected_platforms || 0}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              {overview?.platforms.total_platforms || 0} added in total
            </p>
          </Link>
          <Link href="/status" className="bg-white p-5 rounded-lg shadow hover:shadow-md transition-shadow">
            <p className="text-sm text-gray-600">Publishing jobs</p>
            <p className="text-2xl font-semibold text-gray-900">{overview?.jobs.success_jobs || 0} done</p>
            <p className="text-xs text-gray-500 mt-1">
              {overview?.jobs.pending_jobs || 0} waiting · {failedJobs} failed
            </p>
          </Link>
        </div>

        {/* Recent activity */}
        <div className="bg-white rounded-lg shadow">
          <div className="px-6 py-4 border-b border-gray-200">
            <h2 className="text-lg font-semibold text-gray-900">Recent activity</h2>
          </div>
          <ul className="divide-y divide-gray-100">
            {(overview?.recentActivity || []).length === 0 && (
              <li className="px-6 py-8 text-center text-gray-500">Nothing yet.</li>
            )}
            {(overview?.recentActivity || []).map((log, i) => (
              <li key={i} className="px-6 py-3 flex items-center justify-between text-sm">
                <span className="flex items-center">
                  <span
                    className={`h-2 w-2 rounded-full mr-3 ${log.level === 'error' ? 'bg-red-500' : log.level === 'warn' ? 'bg-yellow-500' : 'bg-green-500'}`}
                  />
                  <span className="text-gray-900">{log.message}</span>
                </span>
                <span className="text-gray-500">{timeAgo(log.created_at)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </DashboardLayout>
  )
}
