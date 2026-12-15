'use client'

import { Suspense, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline'
import AuthCard from '@/components/AuthCard'
import { useVerifyEmail } from '@/lib/hooks'

function Verify() {
  const token = useSearchParams().get('token') ?? ''
  const verify = useVerifyEmail()
  const started = useRef(false)
  const valid = /^[0-9a-f]{64}$/.test(token)

  // The link is single-use, so it is spent exactly once even when React runs effects twice in development
  useEffect(() => {
    if (!valid || started.current) return
    started.current = true
    verify.mutate(token)
  }, [valid, token, verify])

  if (valid && (verify.isIdle || verify.isPending)) {
    return (
      <AuthCard title="Confirming your email…">
        <div className="flex justify-center" role="status" aria-label="Loading">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary-600" />
        </div>
      </AuthCard>
    )
  }

  if (valid && verify.isSuccess) {
    return (
      <AuthCard title="Email confirmed">
        <div role="status" className="text-center">
          <CheckCircleIcon className="mx-auto h-12 w-12 text-green-500" aria-hidden="true" />
          <p className="mt-2 text-sm text-gray-700">Thanks. You can publish ads now.</p>
        </div>
        <p className="text-center">
          <Link href="/dashboard" className="btn-primary inline-flex">
            Go to the dashboard
          </Link>
        </p>
      </AuthCard>
    )
  }

  return (
    <AuthCard title="This link did not work">
      <div role="alert" className="text-center">
        <ExclamationCircleIcon className="mx-auto h-12 w-12 text-red-400" aria-hidden="true" />
        <p className="mt-2 text-sm text-gray-700">
          It may have expired or already been used. Sign in and ask for a new one in Settings.
        </p>
      </div>
      <p className="text-center">
        <Link href="/settings" className="text-sm font-medium text-primary-600 hover:text-primary-500">
          Open Settings
        </Link>
      </p>
    </AuthCard>
  )
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={null}>
      <Verify />
    </Suspense>
  )
}
