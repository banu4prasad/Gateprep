import { Maximize } from 'lucide-react'
import Spinner from '../shared/Spinner'
import ThemeToggle from '../shared/ThemeToggle'
import { ALERT_STYLE } from '../shared/alertStyles'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { isFullscreenSupported } from '@/utils/fullscreen'
import type { TestDetail } from '@/types/api'

export interface InstructionScreenProps {
  accepted: boolean
  beginTest: () => Promise<void>
  navigate: (to: string) => void
  onBack?: () => void
  setAccepted: React.Dispatch<React.SetStateAction<boolean>>
  starting: boolean
  test: TestDetail | null
}

export default function InstructionScreen({
  accepted,
  beginTest,
  navigate,
  onBack,
  setAccepted,
  starting,
  test,
}: InstructionScreenProps): React.ReactElement {
  const fullscreenSupported = isFullscreenSupported()
  const handleBack = onBack ?? (() => navigate('/tests'))
  const maxAttempts = test?.max_attempts ?? 6
  const practiceReattempts = Math.max(0, maxAttempts - 1)

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background transition-colors duration-200">
      <Card className="w-full max-w-3xl animate-fade-in border-border">
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle as="h1" className="text-2xl font-bold mb-1">General Instructions</CardTitle>
            <p className="text-sm text-muted-foreground">{test?.title}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <ThemeToggle className="h-9 w-9 border border-border" />
            <Button variant="ghost" size="sm" onClick={handleBack}>
              Back
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-6">
          {[
            ['Duration', `${test?.duration_minutes || 0} min`],
            ['Questions', test?.question_count || 0],
            ['Marks', test?.total_marks || 0],
          ].map(([label, value]) => (
            <div key={label} className="bg-muted rounded border border-border p-3 text-center transition-colors duration-200">
              <p className="text-xs mb-1 text-muted-foreground">{label}</p>
              <p className="font-semibold text-foreground">{value}</p>
            </div>
          ))}
        </div>

        <div className="space-y-4 text-sm mb-6 text-muted-foreground">
          <section className="space-y-1.5">
            <h2 className="font-semibold text-foreground">Timing &amp; Scoring</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>The timer starts only after you click Begin Test and is enforced by the server.</li>
              <li>
                <strong>MCQ (single correct):</strong> may carry negative marking for wrong answers.
              </li>
              <li>
                <strong>MSQ (multiple select):</strong> all correct options must be selected; no partial credit or negative marking unless shown on the question.
              </li>
              <li>
                <strong>NAT (numerical answer):</strong> enter a numeric value directly; no negative marking unless shown on the question.
              </li>
              <li>Check the top bar of each question for its exact <code>+marks / -penalty</code> before answering.</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h2 className="font-semibold text-foreground">Attempts, Saving &amp; Leaderboard</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>Only your <strong>first attempt</strong> counts toward the leaderboard.</li>
              <li>
                You can take this test up to <strong>{maxAttempts} times</strong> (1 scored attempt and {practiceReattempts} practice reattempt{practiceReattempts !== 1 ? 's' : ''}).
              </li>
              <li>
                On your first (scored) attempt, answers autosave to the server so you can resume if disconnected before time expires.
              </li>
              <li>
                <strong>Practice reattempts</strong> are stored in this browser only until you submit; download the result report if you want to keep a copy.
              </li>
              <li>An on-screen virtual calculator is available from the exam header throughout the test.</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h2 className="font-semibold text-foreground">Exam Integrity &amp; Fullscreen</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>The test attempts to open in fullscreen mode after you click Begin Test.</li>
              <li>
                Leaving fullscreen or switching tabs is monitored on a best-effort basis and may be
                recorded for review. This browser-based integrity check is advisory and is not
                tamper-proof proctoring.
              </li>
              <li>
                On first (scored) attempts, reaching 3 recorded violations submits the test
                automatically. Practice reattempts display warnings only.
              </li>
            </ul>
          </section>

          {!fullscreenSupported && (
            <p role="status" className={ALERT_STYLE.info}>
              Fullscreen mode is unavailable in this browser. You can still start and complete the test without fullscreen.
            </p>
          )}
        </div>

        <label className="flex items-start gap-3 mb-6 cursor-pointer">
          <input
            type="checkbox"
            checked={accepted}
            onChange={event => setAccepted(event.target.checked)}
            className="mt-1 accent-[var(--primary)]"
          />
          <span className="text-sm text-foreground">
            I have read and understood the instructions.
          </span>
        </label>

        <Button
          onClick={beginTest}
          disabled={!accepted || starting}
          className="w-full h-11 text-base font-medium"
        >
          {starting ? <Spinner size={18} className="mr-2" /> : <Maximize size={18} className="mr-2" />}
          {starting ? 'Starting Test...' : 'Begin Test'}
        </Button>
        </CardContent>
      </Card>
    </div>
  )
}
