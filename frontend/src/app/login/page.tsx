'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import toast from 'react-hot-toast'
import { BoltIcon } from '@heroicons/react/24/outline'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validatePassword } from '@/lib/auth'
import { useLogin, useMe, useRegister } from '@/lib/hooks'
import { FullPageSpinner } from '@/components/states'

// Same rules as the API (backend/src/validation/schemas.ts), so mistakes are caught before the request
const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
})

const registerSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter your name').max(100),
    email: z.string().trim().email('Enter a valid email address'),
    password: z.string(),
    confirmPassword: z.string(),
  })
  .superRefine((data, ctx) => {
    const problem = validatePassword(data.password)
    if (problem) ctx.addIssue({ code: 'custom', path: ['password'], message: problem })
    if (data.password !== data.confirmPassword)
      ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: 'Passwords do not match' })
  })

type LoginValues = z.infer<typeof loginSchema>
type RegisterValues = z.infer<typeof registerSchema>

function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string
  label: string
  error?: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-gray-700">
        {label}
      </label>
      {children}
      {hint && !error && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  )
}

function SubmitButton({ pending, children }: { pending: boolean; children: React.ReactNode }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="btn-primary w-full justify-center disabled:cursor-not-allowed disabled:opacity-50"
    >
      {pending ? 'Please wait…' : children}
    </button>
  )
}

function LoginForm() {
  const router = useRouter()
  const login = useLogin()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginValues>({ resolver: zodResolver(loginSchema) })

  const onSubmit = (values: LoginValues) =>
    login.mutate(values, {
      onSuccess: () => {
        toast.success('Welcome back!')
        router.push('/dashboard')
      },
      // a wrong password is explained by the API error toast
    })

  return (
    <form className="mt-8 space-y-6" onSubmit={handleSubmit(onSubmit)} noValidate>
      <div className="space-y-4">
        <Field id="email" label="Email address" error={errors.email?.message}>
          <input
            id="email"
            type="email"
            autoComplete="email"
            className={errors.email ? 'input input-error' : 'input'}
            aria-invalid={!!errors.email}
            placeholder="email@example.com"
            {...register('email')}
          />
        </Field>
        <Field id="password" label="Password" error={errors.password?.message}>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            maxLength={PASSWORD_MAX_LENGTH}
            className={errors.password ? 'input input-error' : 'input'}
            aria-invalid={!!errors.password}
            placeholder="••••••••"
            {...register('password')}
          />
        </Field>
      </div>
      <SubmitButton pending={login.isPending}>Sign in</SubmitButton>
    </form>
  )
}

function RegisterForm({ onRegistered }: { onRegistered: () => void }) {
  const registerUser = useRegister()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterValues>({ resolver: zodResolver(registerSchema) })

  const onSubmit = ({ name, email, password }: RegisterValues) =>
    registerUser.mutate(
      { name, email, password },
      {
        onSuccess: () => {
          toast.success('Account created! Please sign in.')
          onRegistered()
        },
      },
    )

  const cls = (name: keyof RegisterValues) => (errors[name] ? 'input input-error' : 'input')

  return (
    <form className="mt-8 space-y-6" onSubmit={handleSubmit(onSubmit)} noValidate>
      <div className="space-y-4">
        <Field id="name" label="Full Name" error={errors.name?.message}>
          <input
            id="name"
            type="text"
            autoComplete="name"
            className={cls('name')}
            aria-invalid={!!errors.name}
            placeholder="John Doe"
            {...register('name')}
          />
        </Field>
        <Field id="email" label="Email address" error={errors.email?.message}>
          <input
            id="email"
            type="email"
            autoComplete="email"
            className={cls('email')}
            aria-invalid={!!errors.email}
            placeholder="email@example.com"
            {...register('email')}
          />
        </Field>
        <Field
          id="password"
          label="Password"
          error={errors.password?.message}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters, with a letter and a number.`}
        >
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH}
            className={cls('password')}
            aria-invalid={!!errors.password}
            placeholder="••••••••"
            {...register('password')}
          />
        </Field>
        <Field id="confirmPassword" label="Confirm Password" error={errors.confirmPassword?.message}>
          <input
            id="confirmPassword"
            type="password"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH}
            className={cls('confirmPassword')}
            aria-invalid={!!errors.confirmPassword}
            placeholder="••••••••"
            {...register('confirmPassword')}
          />
        </Field>
      </div>
      <SubmitButton pending={registerUser.isPending}>Sign up</SubmitButton>
    </form>
  )
}

export default function LoginPage() {
  const router = useRouter()
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const { data: user, isLoading } = useMe()

  // Already signed in? Go straight to the app
  useEffect(() => {
    if (user) router.replace('/dashboard')
  }, [user, router])

  if (isLoading || user) return <FullPageSpinner />

  const isLogin = mode === 'login'

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12 sm:px-6 lg:px-8">
      <div className="w-full max-w-md space-y-8 rounded-xl bg-white p-10 shadow-lg">
        <div>
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary-100">
            <BoltIcon className="h-8 w-8 text-primary-600" aria-hidden="true" />
          </div>
          <h1 className="mt-6 text-center text-3xl font-extrabold text-gray-900">
            {isLogin ? 'Sign in to account' : 'Create your account'}
          </h1>
          <p className="mt-2 text-center text-sm text-gray-600">
            {isLogin ? "Don't have an account? " : 'Already have an account? '}
            <button
              type="button"
              onClick={() => setMode(isLogin ? 'register' : 'login')}
              className="font-medium text-primary-600 hover:text-primary-500"
            >
              {isLogin ? 'Sign up' : 'Sign in'}
            </button>
          </p>
        </div>
        {isLogin ? <LoginForm /> : <RegisterForm onRegistered={() => setMode('login')} />}
      </div>
    </div>
  )
}
