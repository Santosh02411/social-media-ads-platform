'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import AuthCard from '@/components/AuthCard'
import { Field, SubmitButton } from '@/components/FormField'
import { FullPageSpinner } from '@/components/states'
import { useCapabilities, useForgotPassword } from '@/lib/hooks'

const schema = z.object({ email: z.string().trim().email('Enter a valid email address') })
type Values = z.infer<typeof schema>

export default function ForgotPasswordPage() {
  const capabilities = useCapabilities()
  const forgot = useForgotPassword()
  const [sentTo, setSentTo] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({ resolver: zodResolver(schema) })

  if (capabilities.isLoading) return <FullPageSpinner />

  if (!capabilities.data?.passwordReset) {
    return (
      <AuthCard title="Reset your password" subtitle="Password reset by email is not set up on this server.">
        <p className="text-center text-sm text-gray-600">
          Ask the person who runs this app to reset it for you.
        </p>
        <p className="text-center">
          <Link href="/login" className="text-sm font-medium text-primary-600 hover:text-primary-500">
            Back to sign in
          </Link>
        </p>
      </AuthCard>
    )
  }

  if (sentTo) {
    return (
      <AuthCard title="Check your email">
        <p role="status" className="text-center text-sm text-gray-700">
          If an account exists for <strong>{sentTo}</strong>, a link to choose a new password is on its way.
          It works once and expires in 1 hour.
        </p>
        <p className="text-center">
          <Link href="/login" className="text-sm font-medium text-primary-600 hover:text-primary-500">
            Back to sign in
          </Link>
        </p>
      </AuthCard>
    )
  }

  return (
    <AuthCard title="Reset your password" subtitle="Enter your email and we will send you a link.">
      <form
        className="space-y-6"
        noValidate
        onSubmit={handleSubmit(({ email }) => forgot.mutate(email, { onSuccess: () => setSentTo(email) }))}
      >
        <Field id="email" label="Email address" error={errors.email?.message}>
          <input
            id="email"
            type="email"
            autoComplete="email"
            className={errors.email ? 'input input-error' : 'input'}
            placeholder="email@example.com"
            {...register('email')}
          />
        </Field>
        <SubmitButton pending={forgot.isPending} className="w-full">
          Send reset link
        </SubmitButton>
        <p className="text-center">
          <Link href="/login" className="text-sm font-medium text-primary-600 hover:text-primary-500">
            Back to sign in
          </Link>
        </p>
      </form>
    </AuthCard>
  )
}
