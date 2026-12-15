'use client'

import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { CheckBadgeIcon, ComputerDesktopIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import DashboardLayout from '@/components/DashboardLayout'
import { useConfirm, usePrompt } from '@/components/ConfirmProvider'
import { Field, SubmitButton } from '@/components/FormField'
import { ErrorState, SkeletonList } from '@/components/states'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validatePassword } from '@/lib/auth'
import { timeAgo } from '@/lib/format'
import {
  useCapabilities,
  useChangePassword,
  useDeleteAccount,
  useLogoutAll,
  useMe,
  useResendVerification,
  useRevokeSession,
  useSessions,
  useUpdateProfile,
} from '@/lib/hooks'

const profileSchema = z.object({ name: z.string().trim().min(1, 'Enter your name').max(100) })

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: z.string(),
    confirmPassword: z.string(),
  })
  .superRefine((d, ctx) => {
    const problem = validatePassword(d.newPassword)
    if (problem) ctx.addIssue({ code: 'custom', path: ['newPassword'], message: problem })
    if (d.newPassword !== d.confirmPassword)
      ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: 'Passwords do not match' })
  })

type ProfileValues = z.infer<typeof profileSchema>
type PasswordValues = z.infer<typeof passwordSchema>

function Section({
  title,
  description,
  children,
  danger,
}: {
  title: string
  description?: string
  children: React.ReactNode
  danger?: boolean
}) {
  return (
    <section
      className={`mb-6 rounded-lg bg-white p-6 shadow ${danger ? 'border border-red-200' : ''}`}
      aria-labelledby={`${title}-heading`}
    >
      <h2
        id={`${title}-heading`}
        className={`text-lg font-semibold ${danger ? 'text-red-800' : 'text-gray-900'}`}
      >
        {title}
      </h2>
      {description && <p className="mt-1 text-sm text-gray-600">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  )
}

function ProfileSection({ name, email, verified }: { name: string; email: string; verified: boolean }) {
  const update = useUpdateProfile()
  const capabilities = useCapabilities()
  const resend = useResendVerification()
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<ProfileValues>({ resolver: zodResolver(profileSchema), defaultValues: { name } })

  return (
    <Section title="Profile">
      <form
        className="max-w-md space-y-4"
        noValidate
        onSubmit={handleSubmit((values) =>
          update.mutate(values.name, { onSuccess: () => reset({ name: values.name }) }),
        )}
      >
        <Field id="profile-name" label="Name" error={errors.name?.message}>
          <input
            id="profile-name"
            className={errors.name ? 'input input-error' : 'input'}
            autoComplete="name"
            {...register('name')}
          />
        </Field>
        <div>
          <p className="mb-1 block text-sm font-medium text-gray-700">Email</p>
          <p className="flex flex-wrap items-center gap-2 text-sm text-gray-900">
            {email}
            {verified ? (
              <span className="inline-flex items-center text-green-700">
                <CheckBadgeIcon className="mr-1 h-4 w-4" aria-hidden="true" /> Confirmed
              </span>
            ) : (
              <span className="text-yellow-800">
                Not confirmed
                {capabilities.data?.email && (
                  <button
                    type="button"
                    className="ml-2 underline"
                    disabled={resend.isPending}
                    onClick={() => resend.mutate()}
                  >
                    Send a confirmation link
                  </button>
                )}
              </span>
            )}
          </p>
        </div>
        <SubmitButton pending={update.isPending} disabled={!isDirty}>
          Save profile
        </SubmitButton>
      </form>
    </Section>
  )
}

function PasswordSection() {
  const change = useChangePassword()
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<PasswordValues>({ resolver: zodResolver(passwordSchema) })
  const cls = (name: keyof PasswordValues) => (errors[name] ? 'input input-error' : 'input')

  return (
    <Section title="Password" description="Changing it signs you out on every other device.">
      <form
        className="max-w-md space-y-4"
        noValidate
        onSubmit={handleSubmit(({ currentPassword, newPassword }) =>
          change.mutate({ currentPassword, newPassword }, { onSuccess: () => reset() }),
        )}
      >
        <Field id="current-password" label="Current password" error={errors.currentPassword?.message}>
          <input
            id="current-password"
            type="password"
            autoComplete="current-password"
            maxLength={PASSWORD_MAX_LENGTH}
            className={cls('currentPassword')}
            {...register('currentPassword')}
          />
        </Field>
        <Field
          id="new-password"
          label="New password"
          error={errors.newPassword?.message}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters, with a letter and a number.`}
        >
          <input
            id="new-password"
            type="password"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH}
            className={cls('newPassword')}
            {...register('newPassword')}
          />
        </Field>
        <Field id="confirm-new-password" label="Confirm new password" error={errors.confirmPassword?.message}>
          <input
            id="confirm-new-password"
            type="password"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH}
            className={cls('confirmPassword')}
            {...register('confirmPassword')}
          />
        </Field>
        <SubmitButton pending={change.isPending}>Change password</SubmitButton>
      </form>
    </Section>
  )
}

function SessionsSection() {
  const router = useRouter()
  const confirm = useConfirm()
  const sessions = useSessions()
  const revoke = useRevokeSession()
  const logoutAll = useLogoutAll()

  async function signOutEverywhere() {
    const ok = await confirm({
      title: 'Sign out everywhere?',
      description: 'Every device, including this one, is signed out. You will need to sign in again.',
      confirmLabel: 'Sign out everywhere',
      danger: true,
    })
    if (ok) logoutAll.mutate(undefined, { onSettled: () => router.replace('/login') })
  }

  return (
    <Section
      title="Where you are signed in"
      description="Sign out of a device you no longer use or do not recognise."
    >
      {sessions.isLoading ? (
        <SkeletonList rows={2} height="h-12" />
      ) : sessions.isError ? (
        <ErrorState message="Could not load your sessions." onRetry={() => sessions.refetch()} />
      ) : (
        <ul className="divide-y divide-gray-100" aria-label="Sessions">
          {(sessions.data ?? []).map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 py-3">
              <div className="flex items-center gap-3">
                <ComputerDesktopIcon className="h-6 w-6 text-gray-500" aria-hidden="true" />
                <div>
                  <p className="text-sm font-medium text-gray-900">
                    {s.device}
                    {s.current && (
                      <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-800">
                        This device
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-gray-500">Signed in {timeAgo(s.createdAt)}</p>
                </div>
              </div>
              {!s.current && (
                <button
                  className="btn-outline"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(s.id)}
                  aria-label={`Sign out ${s.device}`}
                >
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4">
        <button className="btn-outline" onClick={signOutEverywhere} disabled={logoutAll.isPending}>
          Sign out everywhere
        </button>
      </div>
    </Section>
  )
}

function DeleteSection() {
  const router = useRouter()
  const prompt = usePrompt()
  const remove = useDeleteAccount()

  async function deleteAccount() {
    const password = await prompt({
      title: 'Delete your account?',
      description:
        'This permanently deletes your campaigns, connected platforms, media and history. Ads that already exist on the platforms are not touched. Enter your password to confirm.',
      label: 'Your password',
      type: 'password',
      confirmLabel: 'Delete account',
      danger: true,
    })
    if (password) remove.mutate(password, { onSuccess: () => router.replace('/login') })
  }

  return (
    <Section
      title="Delete account"
      danger
      description="Removes your account and everything in it. This cannot be undone."
    >
      <p className="mb-4 flex items-start text-sm text-gray-600">
        <ExclamationTriangleIcon
          className="mr-2 mt-0.5 h-4 w-4 flex-shrink-0 text-red-500"
          aria-hidden="true"
        />
        Pause your running campaigns first: deleting the account would leave their ads running and spending on
        the platforms.
      </p>
      <button className="btn-danger" onClick={deleteAccount} disabled={remove.isPending}>
        Delete my account
      </button>
    </Section>
  )
}

export default function SettingsPage() {
  const { data: user, isLoading } = useMe()
  return (
    <DashboardLayout>
      <div className="max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
        <h1 className="text-3xl font-bold text-gray-900">Settings</h1>
        <p className="mb-8 mt-2 text-gray-600">Your profile, password and sessions.</p>
        {isLoading || !user ? (
          <SkeletonList rows={3} height="h-40" />
        ) : (
          <>
            <ProfileSection name={user.name ?? ''} email={user.email} verified={user.emailVerified} />
            <PasswordSection />
            <SessionsSection />
            <DeleteSection />
          </>
        )}
      </div>
    </DashboardLayout>
  )
}
