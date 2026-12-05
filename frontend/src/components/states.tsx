import Link from 'next/link'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'

interface EmptyStateProps {
  icon?: React.ComponentType<React.SVGProps<SVGSVGElement>>
  title: string
  description?: string
  action?: { label: string; href: string }
  children?: React.ReactNode
}

/** What a list shows when there is nothing in it yet (or nothing matches). */
export function EmptyState({ icon: Icon, title, description, action, children }: EmptyStateProps) {
  return (
    <div className="rounded-lg bg-white p-12 text-center shadow">
      {Icon && <Icon className="mx-auto h-12 w-12 text-gray-500" aria-hidden="true" />}
      <h3 className="mt-2 text-sm font-medium text-gray-900">{title}</h3>
      {description && <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">{description}</p>}
      {action && (
        <Link href={action.href} className="btn-primary mt-6 inline-flex">
          {action.label}
        </Link>
      )}
      {children}
    </div>
  )
}

/** A failed request, with a way to try again. */
export function ErrorState({
  message = 'Something went wrong while loading this.',
  onRetry,
}: {
  message?: string
  onRetry?: () => void
}) {
  return (
    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
      <ExclamationTriangleIcon className="mx-auto h-10 w-10 text-red-400" aria-hidden="true" />
      <p className="mt-2 text-sm text-red-800">{message}</p>
      {onRetry && (
        <button type="button" className="btn-outline mt-4" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}

export function SkeletonList({ rows = 4, height = 'h-28' }: { rows?: number; height?: string }) {
  return (
    <div className="animate-pulse space-y-4" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`${height} rounded-lg bg-white shadow`} />
      ))}
    </div>
  )
}

export function FullPageSpinner() {
  return (
    <div
      className="flex min-h-screen items-center justify-center bg-gray-50"
      role="status"
      aria-label="Loading"
    >
      <div className="h-10 w-10 animate-spin rounded-full border-b-2 border-primary-600" />
    </div>
  )
}
