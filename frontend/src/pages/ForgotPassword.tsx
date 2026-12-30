import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import Logo from '../components/shared/Logo'
import ThemeToggle from '../components/shared/ThemeToggle'
import { Button } from '../components/ui/button'
import { Card, CardContent } from '../components/ui/card'
import { ArrowLeft, Mail, ShieldCheck } from 'lucide-react'

export default function ForgotPasswordPage() {
  const cardStyle: CSSProperties & { [key: `--${string}`]: string } = { '--card-spacing': '1.5rem' }
  const supportEmail = import.meta.env.VITE_SUPPORT_EMAIL?.trim() || ''

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground transition-colors duration-200">
      <header className="flex items-center justify-between px-4 sm:px-6 h-14 border-b border-border bg-card/60 backdrop-blur-sm">
        <Link to="/login" className="flex items-center gap-2">
          <Logo size="md" />
          <span className="font-bold text-lg text-foreground">GATEPrep</span>
        </Link>
        <ThemeToggle className="border border-border bg-card" />
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-md animate-slide-up">
          <h1 className="text-2xl font-bold mb-1 text-foreground">Account recovery</h1>
          <p className="text-sm mb-6 text-muted-foreground">How to regain access to your account</p>

          <Card className="border-border shadow-sm" style={cardStyle}>
            <CardContent className="space-y-5">
              <div className="flex items-start gap-4">
                <div className="size-10 rounded bg-primary/15 border border-primary/25 flex items-center justify-center shrink-0">
                  <ShieldCheck size={18} className="text-primary" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="font-semibold text-base text-card-foreground">Admin-assisted reset</h2>
                  <p className="text-sm mt-1 leading-relaxed text-muted-foreground">
                    Password resets are issued manually by your platform administrator to keep cohort accounts protected.
                  </p>
                </div>
              </div>

              <ol className="list-decimal list-inside space-y-2 text-sm text-muted-foreground rounded-md border border-border bg-muted/40 p-3.5">
                <li>Contact an administrator with your registered email address.</li>
                <li>Open the single-use reset link they send you within 30 minutes.</li>
                <li>Choose a new password and sign in again.</li>
              </ol>

              <div className="text-sm text-muted-foreground rounded-md border border-border p-3.5 flex items-start gap-2.5">
                <Mail size={16} className="text-primary shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-medium text-foreground">Need help?</p>
                  {supportEmail ? (
                    <a
                      href={`mailto:${supportEmail}?subject=GATEPrep%20Password%20Reset`}
                      className="text-primary hover:underline break-all"
                    >
                      {supportEmail}
                    </a>
                  ) : (
                    <p className="mt-0.5">
                      Reach out to your cohort administrator or instructor directly.
                    </p>
                  )}
                </div>
              </div>

              <Button
                asChild
                variant="outline"
                className="w-full gap-2 rounded-md border-border bg-[var(--bg-panel)] text-foreground shadow-sm hover:bg-[var(--bg-panel)]/90"
              >
                <Link to="/login">
                  <ArrowLeft size={15} aria-hidden="true" /> Back to sign in
                </Link>
              </Button>
            </CardContent>
          </Card>

          <p className="text-center mt-4 text-sm text-muted-foreground">
            New here?{' '}
            <Link to="/register" className="text-primary hover:underline font-medium">
              Create an account
            </Link>
          </p>
        </div>
      </main>
    </div>
  )
}
