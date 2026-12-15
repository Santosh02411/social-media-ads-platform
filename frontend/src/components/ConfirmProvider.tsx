'use client'

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'

interface ConfirmOptions {
  title: string
  description?: string
  confirmLabel?: string
  /** Red button for destructive actions. */
  danger?: boolean
}

interface PromptOptions {
  title: string
  label: string
  description?: string
  defaultValue?: string
  confirmLabel?: string
  /** "password" hides what is typed and tells the browser not to save it. */
  type?: 'text' | 'password'
  danger?: boolean
}

type Pending =
  | ({ kind: 'confirm'; resolve: (ok: boolean) => void } & ConfirmOptions)
  | ({ kind: 'prompt'; resolve: (value: string | null) => void } & PromptOptions)

interface Dialogs {
  confirm: (options: ConfirmOptions) => Promise<boolean>
  prompt: (options: PromptOptions) => Promise<string | null>
}

const DialogContext = createContext<Dialogs | null>(null)

/**
 * Accessible in-page replacements for window.confirm / window.prompt:
 *   const confirm = useConfirm()
 *   if (!(await confirm({ title: 'Delete campaign?', danger: true, confirmLabel: 'Delete' }))) return
 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null)

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => setPending({ kind: 'confirm', resolve, ...options })),
    [],
  )
  const prompt = useCallback(
    (options: PromptOptions) =>
      new Promise<string | null>((resolve) => setPending({ kind: 'prompt', resolve, ...options })),
    [],
  )

  const close = (result: boolean | string | null) => {
    if (!pending) return
    if (pending.kind === 'confirm') pending.resolve(result === true)
    else pending.resolve(typeof result === 'string' ? result : null)
    setPending(null)
  }

  return (
    <DialogContext.Provider value={{ confirm, prompt }}>
      {children}
      {pending && <DialogView pending={pending} onClose={close} />}
    </DialogContext.Provider>
  )
}

function DialogView({
  pending,
  onClose,
}: {
  pending: Pending
  onClose: (result: boolean | string | null) => void
}) {
  const titleId = useId()
  const descriptionId = useId()
  const [value, setValue] = useState(pending.kind === 'prompt' ? (pending.defaultValue ?? '') : '')
  const cancelRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const previouslyFocused = useRef<Element | null>(null)

  // Focus the safe choice (Cancel) or the input, restore focus afterwards, close on Escape
  useEffect(() => {
    previouslyFocused.current = document.activeElement
    ;(pending.kind === 'prompt' ? inputRef.current : cancelRef.current)?.focus()
    const onKey = (e: KeyboardEvent) =>
      e.key === 'Escape' && onClose(pending.kind === 'confirm' ? false : null)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (previouslyFocused.current instanceof HTMLElement) previouslyFocused.current.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (pending.kind === 'confirm') onClose(true)
    else if (value.trim()) onClose(value.trim())
  }

  const danger = pending.danger
  const description = pending.description

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-600/75 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose(pending.kind === 'confirm' ? false : null)}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        onSubmit={submit}
        className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl"
      >
        <h2 id={titleId} className="text-lg font-semibold text-gray-900">
          {pending.title}
        </h2>
        {description && (
          <p id={descriptionId} className="mt-2 text-sm text-gray-600">
            {description}
          </p>
        )}
        {pending.kind === 'prompt' && (
          <div className="mt-4">
            <label htmlFor="dialog-input" className="mb-1 block text-sm font-medium text-gray-700">
              {pending.label}
            </label>
            <input
              id="dialog-input"
              ref={inputRef}
              className="input"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              maxLength={150}
            />
          </div>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            ref={cancelRef}
            className="btn-outline"
            onClick={() => onClose(pending.kind === 'confirm' ? false : null)}
          >
            Cancel
          </button>
          <button
            type="submit"
            className={danger ? 'btn-danger' : 'btn-primary'}
            disabled={pending.kind === 'prompt' && !value.trim()}
          >
            {pending.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </form>
    </div>
  )
}

function useDialogs(): Dialogs {
  const ctx = useContext(DialogContext)
  if (!ctx) throw new Error('useConfirm/usePrompt must be used inside <ConfirmProvider>')
  return ctx
}

export const useConfirm = () => useDialogs().confirm
export const usePrompt = () => useDialogs().prompt
