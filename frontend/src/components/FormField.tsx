import type { ReactNode } from 'react'

/** A labelled input with an inline, announced error and an optional hint. */
export function Field({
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
  children: ReactNode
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

export function SubmitButton({
  pending,
  disabled = false,
  children,
  className = '',
}: {
  pending: boolean
  /** Not clickable yet (e.g. nothing to save). A disabled control looks disabled instead of being faded. */
  disabled?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      className={`btn-primary justify-center disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      {pending ? 'Please wait…' : children}
    </button>
  )
}
