import type { ReactNode } from 'react'
import { BoltIcon } from '@heroicons/react/24/outline'

/** The centred card used by the signed-out pages (forgot / reset password, confirm email). */
export default function AuthCard({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle?: string
  children: ReactNode
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12 sm:px-6 lg:px-8">
      <div className="w-full max-w-md space-y-6 rounded-xl bg-white p-10 shadow-lg">
        <div>
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary-100">
            <BoltIcon className="h-8 w-8 text-primary-600" aria-hidden="true" />
          </div>
          <h1 className="mt-6 text-center text-3xl font-extrabold text-gray-900">{title}</h1>
          {subtitle && <p className="mt-2 text-center text-sm text-gray-600">{subtitle}</p>}
        </div>
        {children}
      </div>
    </div>
  )
}
