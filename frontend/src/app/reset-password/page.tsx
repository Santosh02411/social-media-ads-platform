'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import toast from 'react-hot-toast'
import AuthCard from '@/components/AuthCard'
import { Field, SubmitButton } from '@/components/FormField'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validatePassword } from '@/lib/auth'
import { useResetPassword } from '@/lib/hooks'

const schema = z.object({ password: z.string(), confirmPassword: z.string() }).superRefine((d, ctx) => {
  const problem = validatePassword(d.password)
  if (problem) ctx.addIssue({ code: 'custom', path: ['password'], message: problem })
  if (d.password !== d.confirmPassword)
    ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: 'Passwords do not match' })
})
type Values = z.infer<typeof schema>

function ResetForm() {
  const router = useRouter()
  const token = useSearchParams().get('token') ?? ''
  const reset = useResetPassword()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({ resolver: zodResolver(schema) })
  const cls = (name: keyof Values) => (errors[name] ? 'input input-error' : 'input')

  if (!/^[0-9a-f]{64}$/.test(token)) {
    return (
      <AuthCard title="This link is not valid" subtitle="The reset link is incomplete or was copied wrongly.">
        <p className="text-center">
          <Link
            href="/forgot-password"
            className="text-sm font-medium text-primary-600 hover:text-primary-500"
          >
            Request a new link
          </Link>
        </p>
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title="Choose a new password"
      subtitle="You will be signed out everywhere and can sign in with the new password."
    >
      <form
        className="space-y-6"
        noValidate
        onSubmit={handleSubmit(({ password }) =>
          reset.mutate(
            { token, password },
            {
              onSuccess: () => {
                toast.success('Password updated. Please sign in.')
                router.replace('/login')
              },
            },
          ),
        )}
      >
        <Field
          id="password"
          label="New password"
          error={errors.password?.message}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters, with a letter and a number.`}
        >
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH}
            className={cls('password')}
            {...register('password')}
          />
        </Field>
        <Field id="confirmPassword" label="Confirm new password" error={errors.confirmPassword?.message}>
          <input
            id="confirmPassword"
            type="password"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH}
            className={cls('confirmPassword')}
            {...register('confirmPassword')}
          />
        </Field>
        <SubmitButton pending={reset.isPending} className="w-full">
          Set new password
        </SubmitButton>
        {reset.isError && (
          <p className="text-center text-sm text-gray-600">
            Link expired or already used?{' '}
            <Link href="/forgot-password" className="font-medium text-primary-600 hover:text-primary-500">
              Request a new one
            </Link>
          </p>
        )}
      </form>
    </AuthCard>
  )
}

export default function ResetPasswordPage() {
  // useSearchParams needs a Suspense boundary in the App Router
  return (
    <Suspense fallback={null}>
      <ResetForm />
    </Suspense>
  )
}
