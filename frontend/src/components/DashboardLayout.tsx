'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  ArrowRightOnRectangleIcon,
  Bars3Icon,
  ChartBarIcon,
  CogIcon,
  CubeIcon,
  HomeIcon,
  MegaphoneIcon,
  PhotoIcon,
  UserCircleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { useCapabilities, useLogout, useMe, useResendVerification } from '@/lib/hooks'
import { FullPageSpinner } from './states'

const NAVIGATION = [
  { name: 'Dashboard', href: '/dashboard', icon: HomeIcon, match: (p: string) => p === '/dashboard' },
  {
    name: 'Campaigns',
    href: '/campaigns',
    icon: MegaphoneIcon,
    match: (p: string) => p.startsWith('/campaigns'),
  },
  { name: 'Media', href: '/media', icon: PhotoIcon, match: (p: string) => p === '/media' },
  { name: 'Integrations', href: '/integrations', icon: CogIcon, match: (p: string) => p === '/integrations' },
  { name: 'Status', href: '/status', icon: ChartBarIcon, match: (p: string) => p === '/status' },
  {
    name: 'Settings',
    href: '/settings',
    icon: UserCircleIcon,
    match: (p: string) => p.startsWith('/settings'),
  },
]

/** Shown until the address is confirmed, when the server requires that before publishing. */
function VerifyEmailBanner({ email, sandboxInbox }: { email: string; sandboxInbox?: string | null }) {
  const resend = useResendVerification()
  return (
    <div
      role="region"
      aria-label="Email confirmation"
      className="border-b border-yellow-200 bg-yellow-50 px-4 py-3 sm:px-6 lg:px-8"
    >
      <p className="text-sm text-yellow-900">
        <strong>Confirm your email to publish ads.</strong> We sent a link to {email}.{' '}
        <button
          type="button"
          className="font-medium underline disabled:opacity-50"
          disabled={resend.isPending}
          onClick={() => resend.mutate()}
        >
          {resend.isPending ? 'Sending…' : 'Send it again'}
        </button>
        {sandboxInbox && (
          <>
            {' '}
            <a
              href={sandboxInbox}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline"
            >
              Open the sandbox inbox
            </a>{' '}
            to read it.
          </>
        )}
      </p>
    </div>
  )
}

function SidebarContent({
  email,
  onNavigate,
  onSignOut,
}: {
  email: string
  onNavigate?: () => void
  onSignOut: () => void
}) {
  const pathname = usePathname()

  return (
    <div className="flex min-h-0 flex-1 flex-col border-r border-gray-200 bg-white">
      <div className="flex-1 overflow-y-auto pb-4 pt-5">
        <div className="flex items-center px-4">
          <CubeIcon className="h-8 w-8 text-primary-600" aria-hidden="true" />
          <span className="ml-2 text-xl font-bold text-gray-900">Ads SaaS</span>
        </div>
        <nav aria-label="Main" className="mt-8 space-y-1 px-2">
          {NAVIGATION.map(({ name, href, icon: Icon, match }) => {
            const current = match(pathname)
            return (
              <Link
                key={name}
                href={href}
                onClick={onNavigate}
                aria-current={current ? 'page' : undefined}
                className={`group flex items-center rounded-md px-2 py-2 text-sm font-medium ${
                  current
                    ? 'bg-primary-100 text-primary-900'
                    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                }`}
              >
                <Icon className="mr-3 h-5 w-5 flex-shrink-0" aria-hidden="true" />
                {name}
              </Link>
            )
          })}
        </nav>
      </div>
      <div className="flex-shrink-0 border-t border-gray-200 p-4">
        <Link
          href="/settings"
          onClick={onNavigate}
          className="block truncate text-sm font-medium text-gray-700 hover:text-gray-900"
          title={email}
        >
          {email}
        </Link>
        <button
          type="button"
          onClick={onSignOut}
          className="mt-1 flex items-center text-xs font-medium text-gray-500 hover:text-gray-700"
        >
          <ArrowRightOnRectangleIcon className="mr-1 h-3 w-3" aria-hidden="true" />
          Sign out
        </button>
      </div>
    </div>
  )
}

/**
 * Shell for every signed-in page. It is also the single auth guard: it asks the API who is signed in
 * (the session cookie is httpOnly, so the browser cannot tell by itself) and sends visitors to /login.
 */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const [menuOpen, setMenuOpen] = useState(false)
  const { data: user, isLoading } = useMe()
  const capabilities = useCapabilities()
  const logout = useLogout()

  useEffect(() => {
    if (!isLoading && !user) router.replace('/login')
  }, [isLoading, user, router])

  // Close the mobile menu on navigation and with Escape
  useEffect(() => setMenuOpen(false), [pathname])
  useEffect(() => {
    if (!menuOpen) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false)
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [menuOpen])

  if (isLoading || !user) return <FullPageSpinner />

  const signOut = () => logout.mutate(undefined, { onSettled: () => router.replace('/login') })

  return (
    <div className="min-h-screen bg-gray-50">
      {menuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="fixed inset-0 bg-gray-600/75" onClick={() => setMenuOpen(false)} />
          <div className="relative flex h-full w-full max-w-xs flex-col">
            <button
              type="button"
              aria-label="Close menu"
              className="absolute right-0 top-0 -mr-12 mt-2 flex h-10 w-10 items-center justify-center rounded-full focus:outline-none focus:ring-2 focus:ring-white"
              onClick={() => setMenuOpen(false)}
            >
              <XMarkIcon className="h-6 w-6 text-white" aria-hidden="true" />
            </button>
            <SidebarContent email={user.email} onNavigate={() => setMenuOpen(false)} onSignOut={signOut} />
          </div>
        </div>
      )}

      <div className="hidden lg:fixed lg:inset-y-0 lg:flex lg:w-64 lg:flex-col">
        <SidebarContent email={user.email} onSignOut={signOut} />
      </div>

      <div className="lg:pl-64">
        <div className="sticky top-0 z-10 border-b border-gray-200 bg-white shadow-sm lg:hidden">
          <div className="flex items-center px-4 sm:px-6">
            <button
              type="button"
              aria-label="Open menu"
              className="-ml-0.5 inline-flex h-12 w-12 items-center justify-center rounded-md text-gray-500 hover:text-gray-900 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-500"
              onClick={() => setMenuOpen(true)}
            >
              <Bars3Icon className="h-6 w-6" aria-hidden="true" />
            </button>
            <span className="ml-2 text-lg font-semibold text-gray-900">Ads SaaS</span>
          </div>
        </div>

        {capabilities.data?.emailVerificationRequired && !user.emailVerified && (
          <VerifyEmailBanner email={user.email} sandboxInbox={capabilities.data.sandboxInbox} />
        )}
        <main className="flex-1">{children}</main>
      </div>
    </div>
  )
}
