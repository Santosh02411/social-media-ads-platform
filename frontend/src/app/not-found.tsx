import Link from 'next/link'

export default function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
      <div className="max-w-md rounded-xl bg-white p-8 text-center shadow-lg">
        <p className="text-sm font-semibold text-primary-600">404</p>
        <h1 className="mt-1 text-xl font-semibold text-gray-900">Page not found</h1>
        <p className="mt-2 text-sm text-gray-600">That page does not exist or was moved.</p>
        <Link href="/dashboard" className="btn-primary mt-6 inline-flex">
          Go to the dashboard
        </Link>
      </div>
    </div>
  )
}
