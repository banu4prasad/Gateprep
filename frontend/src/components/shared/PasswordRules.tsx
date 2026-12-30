import { Check, Circle } from 'lucide-react'
import { evaluatePassword } from '@/utils/passwordStrength'
import clsx from 'clsx'

export interface PasswordRulesProps {
  id: string
  password: string
  email?: string
}

const STRENGTH_BAR_CLASS: Record<number, string> = {
  0: 'bg-destructive',
  1: 'bg-destructive',
  2: 'bg-[var(--warning-text)]',
  3: 'bg-primary',
  4: 'bg-[var(--success-text)]',
}

/** Accessible password strength indicator and requirement checklist aligned with backend validation. */
export default function PasswordRules({ id, password, email }: PasswordRulesProps): React.ReactElement {
  const evaluation = evaluatePassword(password, email)
  const hasInput = password.length > 0

  return (
    <div id={id} className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-xs">
      {hasInput && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Strength</span>
            <span
              aria-live="polite"
              className={clsx(
                'font-semibold',
                evaluation.score >= 4
                  ? 'text-success-text'
                  : evaluation.score === 3
                    ? 'text-primary'
                    : evaluation.score === 2
                      ? 'text-warning-text'
                      : 'text-destructive',
              )}
            >
              {evaluation.label}
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1" aria-hidden="true">
            {[1, 2, 3, 4].map(segment => (
              <div
                key={segment}
                className={clsx(
                  'h-1.5 rounded-full transition-colors',
                  segment <= evaluation.score
                    ? STRENGTH_BAR_CLASS[evaluation.score]
                    : 'bg-border',
                )}
              />
            ))}
          </div>
        </div>
      )}

      <ul className="space-y-1">
        {evaluation.rules.map(rule => (
          <li
            key={rule.id}
            className={clsx(
              'flex items-center gap-1.5',
              rule.passed ? 'text-success-text' : 'text-muted-foreground',
            )}
          >
            {rule.passed ? (
              <Check size={12} className="shrink-0" aria-hidden="true" />
            ) : (
              <Circle size={10} className="shrink-0" aria-hidden="true" />
            )}
            <span>
              {rule.label}
              <span className="sr-only">{rule.passed ? ' (met)' : ' (not met)'}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">Common passwords are also rejected on save.</p>
    </div>
  )
}
