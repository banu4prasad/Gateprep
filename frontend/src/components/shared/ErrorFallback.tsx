import type { ReactElement } from 'react'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

/**
 * Last-resort screen for a render crash, shown by the top-level error boundary.
 * It sits above the router, auth and API layers, so it must not use any of them:
 * plain markup and a hard reload only.
 */
export default function ErrorFallback(): ReactElement {
  return (
    <div
      role="alert"
      className="min-h-screen flex items-center justify-center px-4 bg-background text-foreground"
    >
      <Card className="w-full max-w-md border-border text-center">
        <CardContent className="p-8 flex flex-col items-center gap-4">
          <div className="size-14 rounded-2xl bg-destructive/10 border border-destructive/25 flex items-center justify-center text-destructive">
            <TriangleAlert size={26} aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold text-foreground">Something went wrong</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            An unexpected error stopped this page from loading. Reload to try again.
          </p>
          <Button className="mt-2 w-full sm:w-auto gap-2" onClick={() => window.location.reload()}>
            <RefreshCw size={16} aria-hidden="true" />
            Reload page
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
