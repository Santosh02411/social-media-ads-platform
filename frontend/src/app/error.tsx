'use client'

import { useEffect } from 'react'

// Shown when a page throws while rendering (instead of a blank screen)
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
      <div role="alert" className="max-w-md rounded-xl bg-white p-8 text-center shadow-lg">
        <h1 className="text-xl font-semibold text-gray-900">Something went wrong</h1>
        <p className="mt-2 text-sm text-gray-600">
          The page hit an unexpected problem. Your data is safe. Try again, or go back to the dashboard.
        </p>
        <div className="mt-6 flex justify-center gap-3">
          <button className="btn-primary" onClick={reset}>
            Try again
          </button>
          <a className="btn-outline" href="/dashboard">
            Dashboard
          </a>
        </div>
      </div>
    </div>
  )
}
