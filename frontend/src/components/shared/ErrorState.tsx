import { AlertCircle, RefreshCw } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'

export interface ErrorStateProps {
  title?: string
  message?: string
  onRetry?: () => void
  compact?: boolean
}

export default function ErrorState({
  title = 'Something went wrong',
  message = 'Could not load data. Please try again.',
  onRetry,
  compact = false,
}: ErrorStateProps): React.ReactElement {
  if (compact) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
      >
        <div className="flex items-center gap-2 min-w-0">
          <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
          <span className="truncate">
            <span className="font-medium">{title}.</span> {message}
          </span>
        </div>
        {onRetry && (
          <Button type="button" variant="outline" size="sm" onClick={onRetry} className="gap-1.5 shrink-0">
            <RefreshCw size={13} aria-hidden="true" /> Retry
          </Button>
        )}
      </div>
    )
  }

  return (
    <Card className="border-destructive/30">
      <CardContent role="alert" className="p-10 text-center flex flex-col items-center gap-3">
        <AlertCircle size={32} className="text-destructive" aria-hidden="true" />
        <div className="space-y-1">
          <p className="font-semibold text-foreground">{title}</p>
          <p className="text-sm text-muted-foreground">{message}</p>
        </div>
        {onRetry && (
          <Button type="button" variant="outline" size="sm" onClick={onRetry} className="mt-1 gap-1.5">
            <RefreshCw size={14} aria-hidden="true" /> Retry
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
