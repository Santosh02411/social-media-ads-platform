'use client'

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  CurrencyDollarIcon,
  CursorArrowRaysIcon,
  EyeIcon,
  PercentBadgeIcon,
} from '@heroicons/react/24/outline'
import { PLATFORM_LABELS, formatChange, formatMoney, formatNumber, formatPercent } from '@/lib/format'
import type { AnalyticsSummary } from '@/types'

function Delta({ change, days }: { change: number | null; days: number }) {
  const text = formatChange(change)
  if (!text) return <span className="text-sm text-gray-500">No data for the previous {days} days</span>
  return (
    <span className={`text-sm ${change! >= 0 ? 'text-green-600' : 'text-red-600'}`}>
      {text} <span className="text-gray-500">vs previous {days} days</span>
    </span>
  )
}

/** Spend, impressions, clicks and CTR with the real change against the previous period (or an honest "no data"). */
export function KpiGrid({ summary, days }: { summary: AnalyticsSummary; days: number }) {
  const money = (n: number) => formatMoney(n, summary.currency || 'USD')
  const kpis = [
    {
      name: 'Spend',
      value: money(summary.totals.spend),
      change: summary.changes.spend,
      icon: CurrencyDollarIcon,
      color: 'bg-yellow-500',
    },
    {
      name: 'Impressions',
      value: formatNumber(summary.totals.impressions),
      change: summary.changes.impressions,
      icon: EyeIcon,
      color: 'bg-blue-500',
    },
    {
      name: 'Clicks',
      value: formatNumber(summary.totals.clicks),
      change: summary.changes.clicks,
      icon: CursorArrowRaysIcon,
      color: 'bg-green-500',
    },
    {
      name: 'CTR',
      value: formatPercent(summary.totals.ctr),
      change: summary.changes.ctr,
      icon: PercentBadgeIcon,
      color: 'bg-purple-500',
    },
  ]

  return (
    <div className="mb-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-4">
      {kpis.map((kpi) => {
        const Icon = kpi.icon
        return (
          <div key={kpi.name} className="rounded-lg bg-white p-6 shadow">
            <div className="flex items-center">
              <div className={`${kpi.color} rounded-lg p-3`}>
                <Icon className="h-6 w-6 text-white" aria-hidden="true" />
              </div>
              <div className="ml-4">
                <p className="text-sm font-medium text-gray-600">{kpi.name}</p>
                <p className="text-2xl font-semibold text-gray-900">{summary.hasData ? kpi.value : '–'}</p>
              </div>
            </div>
            <div className="mt-4">
              {summary.hasData ? (
                <Delta change={kpi.change} days={days} />
              ) : (
                <span className="text-sm text-gray-500">No data yet</span>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function SpendClicksChart({ summary, days }: { summary: AnalyticsSummary; days: number }) {
  const money = (n: number) => formatMoney(n, summary.currency || 'USD')
  return (
    <div className="mb-8 rounded-lg bg-white p-6 shadow">
      <h2 className="mb-4 text-lg font-semibold text-gray-900">Spend and clicks, last {days} days</h2>
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={summary.series}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} fontSize={12} />
            <YAxis yAxisId="spend" fontSize={12} tickFormatter={(v: number) => money(v)} width={70} />
            <YAxis yAxisId="clicks" orientation="right" fontSize={12} width={50} />
            <Tooltip
              formatter={(value: number, name: string) =>
                name === 'Spend' ? money(value) : formatNumber(value)
              }
            />
            <Legend />
            <Line
              yAxisId="spend"
              type="monotone"
              dataKey="spend"
              name="Spend"
              stroke="#2563eb"
              strokeWidth={2}
              dot={false}
            />
            <Line
              yAxisId="clicks"
              type="monotone"
              dataKey="clicks"
              name="Clicks"
              stroke="#16a34a"
              strokeWidth={2}
              dot={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

export function PlatformSpendChart({ summary }: { summary: AnalyticsSummary }) {
  const money = (n: number) => formatMoney(n, summary.currency || 'USD')
  return (
    <div className="rounded-lg bg-white p-6 shadow">
      <h2 className="mb-4 text-lg font-semibold text-gray-900">Spend by platform</h2>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={summary.byPlatform.map((p) => ({ ...p, name: PLATFORM_LABELS[p.platform] || p.platform }))}
          >
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="name" fontSize={12} />
            <YAxis fontSize={12} tickFormatter={(v: number) => money(v)} width={70} />
            <Tooltip formatter={(value: number) => money(value)} />
            <Bar dataKey="spend" name="Spend" fill="#2563eb" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
